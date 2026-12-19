import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type {
  EffectiveHandoff,
  EffectiveMember,
  EffectiveTeam,
  LoadedDomainFile,
  MemberSource,
} from "../shared/schema";
import {
  LOCALE_BY_CODE,
  resolveTokenEfficiencySettings,
  type ResolvedTokenEfficiencySettings,
  type SupportedLocale,
  type TokenEfficiencyMode,
} from "../shared/settings";

const DEFAULT_MAX_FILE_BYTES = 64 * 1024;

export interface ReadDomainFilesOptions {
  maxBytesPerFile?: number;
}

export interface ReadDomainFilesResult {
  loadedFiles: LoadedDomainFile[];
  warnings: string[];
}

function isWithinWorkspace(workspaceDir: string, targetPath: string): boolean {
  const relative = path.relative(workspaceDir, targetPath);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Safely reads workspace-relative domain context files (e.g. `AGENTS.md`).
 * Missing files or unsafe traversal paths are skipped with non-fatal warnings.
 */
export async function readDomainContextFiles(
  workspaceDir: string,
  relativePaths: readonly string[],
  options?: ReadDomainFilesOptions,
): Promise<ReadDomainFilesResult> {
  const maxBytes = options?.maxBytesPerFile ?? DEFAULT_MAX_FILE_BYTES;
  const rootDir = path.resolve(workspaceDir);
  const loadedFiles: LoadedDomainFile[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (const rawPath of relativePaths) {
    const trimmed = rawPath.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);

    if (path.isAbsolute(trimmed)) {
      warnings.push(`Skipped domain context file "${trimmed}": path must be workspace-relative`);
      continue;
    }

    const resolved = path.resolve(rootDir, trimmed);
    if (!isWithinWorkspace(rootDir, resolved)) {
      warnings.push(`Skipped domain context file "${trimmed}": path escapes workspace root`);
      continue;
    }

    try {
      const info = await stat(resolved);
      if (!info.isFile()) {
        warnings.push(`Skipped domain context file "${trimmed}": not a regular file`);
        continue;
      }

      const buffer = await readFile(resolved);
      const truncated = buffer.byteLength > maxBytes;
      const content = (truncated ? buffer.subarray(0, maxBytes) : buffer).toString("utf8").trimEnd();

      loadedFiles.push({
        path: trimmed,
        content,
        ...(truncated ? { truncated: true } : {}),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        warnings.push(`Domain context file "${trimmed}" not found in workspace`);
      } else {
        warnings.push(
          `Failed to read domain context file "${trimmed}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  return { loadedFiles, warnings };
}

function formatSourceLabel(source: MemberSource): string {
  switch (source) {
    case "global":
      return "Global";
    case "override":
      return "Override";
    case "local":
      return "Local";
  }
}

function escapeTableCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateAtBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, Math.max(1, maxChars - 1));
  const lastBreak = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf(","), slice.lastIndexOf(";"));
  const cut = lastBreak >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastBreak) : slice;
  return `${cut.trimEnd()}…`;
}

/**
 * Extracts a compact, deterministic routing summary (primary mission + owned file/domain scope)
 * from a specialist's full prompt so the orchestrator can route accurately without duplicating
 * thousands of tokens of detailed specialist instructions that Team Forge already auto-injects
 * into each subagent on open.
 */
export function extractMemberRoutingSummary(prompt: string, maxChars = 220): string {
  const trimmed = prompt.trim();
  if (!trimmed) return "";

  const singleLine = cleanInlineMarkdown(trimmed);
  if (singleLine.length <= maxChars) {
    return singleLine;
  }

  const lines = trimmed.split(/\r?\n/);
  const sectionBuckets = new Map<string, string[]>();
  let currentHeading = "__intro__";

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      currentHeading = headingMatch[1].trim().toLowerCase();
      continue;
    }
    const bucket = sectionBuckets.get(currentHeading) ?? [];
    bucket.push(line);
    sectionBuckets.set(currentHeading, bucket);
  }

  const pickSection = (pattern: RegExp): string | null => {
    for (const [heading, items] of sectionBuckets.entries()) {
      if (!pattern.test(heading)) continue;
      const joined = cleanInlineMarkdown(items.slice(0, 3).join("; "));
      if (joined) return joined;
    }
    return null;
  };

  const mission =
    pickSection(/^(role|mission|purpose|responsibility|responsibilities|summary|역할|미션|핵심)/i) ??
    cleanInlineMarkdown((sectionBuckets.get("__intro__") ?? []).slice(0, 2).join(" ")) ??
    "";
  const scope = pickSection(
    /(owned\s*scope|scope|ownership|boundaries|files|paths|담당\s*범위|소유\s*범위|범위)/i,
  );

  let combined = "";
  if (mission && scope) {
    const missionBudget = Math.max(60, Math.floor(maxChars * 0.56));
    const scopeBudget = Math.max(40, maxChars - missionBudget - 10);
    combined = `${truncateAtBoundary(mission, missionBudget)} | Scope: ${truncateAtBoundary(scope, scopeBudget)}`;
  } else if (mission) {
    combined = mission;
  } else if (scope) {
    combined = `Scope: ${scope}`;
  } else {
    combined = singleLine;
  }

  return truncateAtBoundary(combined, maxChars);
}

/**
 * Estimates prompt token count without external tokenizer dependencies.
 * Weights ASCII/code (~4 chars/token) separately from CJK/Hangul/non-ASCII (~1.8 chars/token)
 * so multilingual Korean/Japanese/Chinese prompts get realistic estimates.
 */
export function estimatePromptTokens(text: string): number {
  if (!text) return 0;
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) {
      asciiCount += 1;
    } else {
      nonAsciiCount += 1;
    }
  }
  return Math.max(1, Math.ceil(asciiCount / 4 + nonAsciiCount / 1.8));
}

export interface PromptTokenMetrics {
  mode: TokenEfficiencyMode;
  chars: number;
  estimatedTokens: number;
  fullBaselineChars: number;
  fullBaselineTokens: number;
  savedTokens: number;
  savedPercent: number;
}

function formatCodeFence(content: string): string {
  // Choose a fence longer than any backtick run inside the file content.
  const matches = content.match(/`+/g);
  const longest = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${content}\n${fence}`;
}

function buildRosterTable(members: readonly EffectiveMember[]): string {
  if (members.length === 0) {
    return "_No team members configured._";
  }

  const header = [
    "| ID | Role | Source | Provider / Model |",
    "| --- | --- | --- | --- |",
  ];
  const rows = members.map(
    (member) =>
      `| \`${escapeTableCell(member.id)}\` | ${escapeTableCell(member.role)} | ${formatSourceLabel(member.source)} | \`${escapeTableCell(member.provider)}/${escapeTableCell(member.model)}\` |`,
  );

  return [...header, ...rows].join("\n");
}

function buildCompactRosterTable(members: readonly EffectiveMember[]): string {
  if (members.length === 0) {
    return "_No team members configured._";
  }

  const header = [
    "| ID | Role | Source | Provider / Model | Focus / Scope |",
    "| --- | --- | --- | --- | --- |",
  ];
  const rows = members.map((member) => {
    const summary = extractMemberRoutingSummary(member.prompt, 130) || "—";
    return `| \`${escapeTableCell(member.id)}\` | ${escapeTableCell(member.role)} | ${formatSourceLabel(member.source)} | \`${escapeTableCell(member.provider)}/${escapeTableCell(member.model)}\` | ${escapeTableCell(summary)} |`;
  });

  return [...header, ...rows].join("\n");
}

function buildMemberRoutingSummaries(members: readonly EffectiveMember[]): string {
  return members
    .map((member) => {
      const summary = extractMemberRoutingSummary(member.prompt, 220);
      const body = summary.length > 0 ? `: ${summary}` : "";
      return `- **${member.role}** (\`${member.id}\`, \`${member.provider}/${member.model}\`)${body}`;
    })
    .join("\n");
}

function buildMemberSpecs(members: readonly EffectiveMember[]): string {
  return members
    .map((member, index) => {
      const lines = [
        `#### ${index + 1}. ${member.role} (\`${member.id}\`) [${formatSourceLabel(member.source)}]`,
        `- **Provider:** \`${member.provider}\``,
        `- **Model:** \`${member.model}\``,
      ];

      const trimmedPrompt = member.prompt.trim();
      if (trimmedPrompt.length > 0) {
        lines.push(`- **Instructions:**`, "", trimmedPrompt);
      }

      return lines.join("\n");
    })
    .join("\n\n");
}

function buildOrchestratorEfficiencyMarkdown(): string {
  return [
    "## Token-Efficient Execution Protocol (Zero-Loss)",
    "",
    "- **Direct small tasks:** Handle 1–2 file reads, quick lookups, or trivial edits yourself instead of spawning a subagent.",
    "- **Lean delegation briefs:** Never paste full specialist prompts or entire files into `create_agent` prompts—Team Forge auto-injects each specialist's full prompt on open. Pass only objective, target `file:line`/paths, constraints, and acceptance criteria.",
    "- **Batch & avoid redundant reads:** Run independent read-only checks or independent specialist delegations in parallel, and do not re-read files already verified in this turn.",
    "- **Compact synthesis:** Keep progress updates and final summaries concise and evidence-backed (changed paths, commands run, pass/fail counts) without repeating unchanged context.",
  ].join("\n");
}

function buildSubagentEfficiencyMarkdown(): string {
  return [
    "## Token-Efficient Execution Protocol (Zero-Loss)",
    "",
    "- **Selective reads:** Locate symbols with search/grep first and read only relevant line ranges rather than dumping entire large files.",
    "- **Scoped execution:** Stay strictly inside your delegated objective and owned boundaries; skip narrating routine tool steps or re-explaining unchanged code.",
    "- **Targeted verification & compact report:** Run only verification commands relevant to your changes, then return a dense report: conclusion, changed `file:line` list, key findings/diffs, pass/fail verification results, and blockers.",
  ].join("\n");
}

function formatFileSizeKb(content: string): string {
  const bytes = Buffer.byteLength(content, "utf8");
  return `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`;
}

/**
 * Renders the optional Orchestrator Handoff protocol block injected into
 * interactive orchestrator sessions when handoff is enabled.
 */
export function buildHandoffProtocolMarkdown(
  handoff: Pick<
    EffectiveHandoff,
    "preserveTeamRoster" | "defaultTargetProvider" | "defaultTargetModel" | "instructions"
  >,
  fallbackOrchestrator?: { provider: string; model: string },
): string {
  const targetProvider = handoff.defaultTargetProvider ?? fallbackOrchestrator?.provider;
  const targetModel = handoff.defaultTargetModel ?? fallbackOrchestrator?.model;
  const targetLabel =
    targetProvider && targetModel
      ? `${targetProvider}/${targetModel}`
      : targetProvider ?? "current workspace orchestrator model";

  const lines = [
    "## Orchestrator Handoff Protocol (Optional — Enabled)",
    "",
    "You have access to the `team_forge_handoff` tool to hand off this running orchestrator session to a fresh Paseo agent when requested by the user or when context gets heavy.",
    `- **Default Target Model:** \`${targetLabel}\``,
    `- **Preserve Team Forge Roster:** ${handoff.preserveTeamRoster ? "Yes (receiving orchestrator inherits the same team & domain context)" : "No (fresh standalone orchestrator)"}`,
    "- **Self-Contained Briefing Required:** The receiving agent starts with zero prior conversation history. Include clear sections: `## Task`, `## Context`, `## Relevant files`, `## Current state`, `## What was tried`, `## Decisions`, `## Acceptance criteria`, and `## Constraints`.",
    "- **Non-blocking:** After invoking `team_forge_handoff`, report the newly spawned agent ID and title to the user without polling or waiting for it to finish.",
  ];

  if (handoff.instructions && handoff.instructions.trim().length > 0) {
    lines.push("", "### Custom Handoff Instructions", "", handoff.instructions.trim());
  }

  return lines.join("\n");
}

function buildDelegationProtocolMarkdown(
  preferredLanguage: SupportedLocale | undefined,
): string {
  const langInfo = preferredLanguage ? LOCALE_BY_CODE[preferredLanguage] : undefined;
  const lines = [
    "## Delegation Protocol (Paseo Subagents)",
    "",
    "- **Right-sized delegation:** Handle small, single-file, or trivial changes directly. Delegate complex, cross-cutting, or specialist tasks to the matching roster member(s) below.",
    "- **Subagent launch format (`create_agent`):**",
    "  - **Title prefix:** Start every subagent title with the exact bracketed role tag `[Role]` (e.g., `[Software Architect] Design auth schema`) so Team Forge's Session Dashboard and Flow Graph attribute the session accurately.",
    "  - **Provider / Model:** Pass the member's configured `<provider>/<model>` as `provider` (unless the user explicitly requests a different model).",
    "  - **Atomic, self-contained brief:** Give each subagent one clear objective, explicit file/folder scope boundaries, relevant constraints, and concrete acceptance criteria (do not force subagents to rediscover context you already know).",
  ];

  if (langInfo) {
    lines.push(
      `  - **Reporting language:** Instruct every subagent to write its reports, status updates, findings, and final handback summary in **${langInfo.nativeName} (${langInfo.englishName}, \`${langInfo.code}\`)** (keep code identifiers, file paths, commands, and verbatim error logs unchanged).`,
    );
  }

  lines.push(
    "- **Execution & Synthesis:** Run independent specialist tasks in parallel; sequence dependent stages (e.g., Design -> Implementation -> Review/QA). Verify final results and synthesize one coherent response for the user.",
  );

  return lines.join("\n");
}

function buildLanguagePreferenceMarkdown(
  preferredLanguage: SupportedLocale | undefined,
): string | null {
  if (!preferredLanguage || preferredLanguage === "en") return null;
  const langInfo = LOCALE_BY_CODE[preferredLanguage];
  if (!langInfo) return null;
  return [
    "## Language Preference",
    "",
    `Communicate with the user in ${langInfo.nativeName} (${langInfo.englishName}, \`${langInfo.code}\`) unless the user explicitly writes in another language.`,
  ].join("\n");
}

function buildSubagentReportingLanguageMarkdown(
  preferredLanguage: SupportedLocale | undefined,
): string | null {
  if (!preferredLanguage) return null;
  const langInfo = LOCALE_BY_CODE[preferredLanguage];
  if (!langInfo) return null;
  return [
    "## Reporting Language",
    "",
    `Write all reports, progress updates, findings, verification summaries, and final handback responses to the orchestrator in **${langInfo.nativeName} (${langInfo.englishName}, \`${langInfo.code}\`)** (configured in Team Forge), even if the delegated task brief, source code, or logs are written in another language.`,
    "Keep code snippets, file paths, symbol names, CLI commands, and exact error/log lines verbatim.",
  ].join("\n");
}

/**
 * Pure renderer for specialist subagents spawned by an orchestrator.
 * Deliberately excludes orchestrator instructions, the full team roster,
 * heavy reference file dumps, and the handoff protocol to prevent role
 * confusion and prompt bloat in child sessions.
 */
export function buildSubagentPrompt(
  team: EffectiveTeam,
  matchedMember: EffectiveMember | null,
  options?: BuildOrchestratorPromptOptions,
): string | null {
  const sections: string[] = [];

  if (matchedMember) {
    sections.push(
      [
        "# Team Forge — Specialist Context",
        "",
        `- **Team:** ${team.globalTeamName} (\`${team.globalTeamId}\`)`,
        `- **Assigned Role:** ${matchedMember.role} (\`${matchedMember.id}\`)`,
        "- **Operating Mode:** You are a delegated specialist subagent, not the team orchestrator. Stay strictly within your assigned scope and acceptance criteria, avoid spawning unnecessary sub-orchestrations, and return a concise, verification-backed summary to the orchestrator.",
      ].join("\n"),
    );

    const memberPrompt = matchedMember.prompt.trim();
    if (memberPrompt.length > 0) {
      sections.push(["## Specialist Instructions", "", memberPrompt].join("\n"));
    }
  }

  const domainSubsections: string[] = [];
  if (team.domainContext.summary && team.domainContext.summary.trim().length > 0) {
    domainSubsections.push(["### Summary", "", team.domainContext.summary.trim()].join("\n"));
  }
  if (team.domainContext.rules.length > 0) {
    domainSubsections.push(
      ["### Project Rules", "", ...team.domainContext.rules.map((rule) => `- ${rule}`)].join("\n"),
    );
  }
  if (domainSubsections.length > 0) {
    sections.push(["## Project Domain Context", "", ...domainSubsections].join("\n\n"));
  }

  const reportingLanguageSection = buildSubagentReportingLanguageMarkdown(
    options?.preferredLanguage,
  );
  if (reportingLanguageSection) {
    sections.push(reportingLanguageSection);
  }

  if (sections.length === 0) return null;

  const efficiency = options?.tokenEfficiency ?? resolveTokenEfficiencySettings(null);
  if (efficiency.injectExecutionProtocol) {
    sections.push(buildSubagentEfficiencyMarkdown());
  }

  return sections.join("\n\n");
}

/**
 * Pure renderer: converts a merged EffectiveTeam into an orchestrator Markdown
 * system prompt containing orchestrator instructions, project domain context,
 * workspace reference files (inlined or on-demand pointers), and the team roster
 * formatted according to the configured token-efficiency preset.
 */
export interface BuildOrchestratorPromptOptions {
  preferredLanguage?: SupportedLocale;
  tokenEfficiency?: ResolvedTokenEfficiencySettings;
}

export function buildOrchestratorPrompt(
  team: EffectiveTeam,
  options?: BuildOrchestratorPromptOptions,
): string {
  const efficiency = options?.tokenEfficiency ?? resolveTokenEfficiencySettings(null);
  const sections: string[] = [];

  sections.push(
    [
      "# Team Forge — Active Agent Team",
      "",
      `- **Team:** ${team.globalTeamName} (\`${team.globalTeamId}\`)`,
      ...(team.inheritanceChain && team.inheritanceChain.length > 1
        ? [
            `- **Inheritance Chain:** ${team.inheritanceChain.map((id) => `\`${id}\``).join(" -> ")}`,
          ]
        : []),
      `- **Orchestrator:** \`${team.orchestrator.provider}/${team.orchestrator.model}\``,
      `- **Active Members:** ${team.members.length}`,
    ].join("\n"),
  );

  const basePrompt = team.orchestrator.basePrompt.trim();
  if (basePrompt.length > 0) {
    sections.push(["## Orchestrator Instructions", "", basePrompt].join("\n"));
  }

  const domainSubsections: string[] = [];
  if (team.domainContext.summary && team.domainContext.summary.trim().length > 0) {
    domainSubsections.push(["### Summary", "", team.domainContext.summary.trim()].join("\n"));
  }

  if (team.domainContext.rules.length > 0) {
    const ruleLines = team.domainContext.rules.map((rule) => `- ${rule}`);
    domainSubsections.push(["### Project Rules", "", ...ruleLines].join("\n"));
  }

  if (team.domainContext.loadedFiles.length > 0) {
    if (efficiency.referenceFilesMode === "pointer") {
      const pointerLines = team.domainContext.loadedFiles.map((file) => {
        const sizeLabel = formatFileSizeKb(file.content);
        const note = file.truncated ? ", truncated" : "";
        return `- \`${file.path}\` (~${sizeLabel}${note})`;
      });
      domainSubsections.push(
        [
          "### Reference Files (On-Demand — Read When Needed)",
          "",
          "Read these workspace files directly only when relevant to the current task to avoid unnecessary token load:",
          ...pointerLines,
        ].join("\n"),
      );
    } else {
      const fileBlocks = team.domainContext.loadedFiles.map((file) => {
        const note = file.truncated ? " _(truncated)_" : "";
        return [`#### \`${file.path}\`${note}`, "", formatCodeFence(file.content)].join("\n");
      });
      domainSubsections.push(["### Reference Files", "", ...fileBlocks].join("\n"));
    }
  }

  if (domainSubsections.length > 0) {
    sections.push(["## Project Domain Context", "", ...domainSubsections].join("\n\n"));
  }

  if (efficiency.rosterDetail === "compact-table") {
    const rosterParts = ["## Team Roster", "", buildCompactRosterTable(team.members)];
    if (team.members.length > 0) {
      rosterParts.push(
        "",
        "> _Full specialist instructions are auto-injected by Team Forge when each subagent opens via `create_agent`. Do not paste full role prompts into delegation briefs._",
      );
    }
    sections.push(rosterParts.join("\n"));
  } else if (efficiency.rosterDetail === "summary") {
    const rosterParts = ["## Team Roster", "", buildRosterTable(team.members)];
    if (team.members.length > 0) {
      rosterParts.push(
        "",
        "### Specialist Routing Summaries",
        "",
        "> _Full specialist instructions are auto-injected by Team Forge when each subagent opens via `create_agent`. Do not duplicate role prompts in task briefs._",
        "",
        buildMemberRoutingSummaries(team.members),
      );
    }
    sections.push(rosterParts.join("\n"));
  } else {
    const rosterParts = ["## Team Roster", "", buildRosterTable(team.members)];
    if (team.members.length > 0) {
      rosterParts.push("", "### Member Specifications", "", buildMemberSpecs(team.members));
    }
    sections.push(rosterParts.join("\n"));
  }

  if (team.members.length > 0) {
    sections.push(buildDelegationProtocolMarkdown(options?.preferredLanguage));
  }

  if (efficiency.injectExecutionProtocol) {
    sections.push(buildOrchestratorEfficiencyMarkdown());
  }

  if (team.handoff.enabled) {
    sections.push(buildHandoffProtocolMarkdown(team.handoff, team.orchestrator));
  }

  const languageSection = buildLanguagePreferenceMarkdown(options?.preferredLanguage);
  if (languageSection) {
    sections.push(languageSection);
  }

  return sections.join("\n\n");
}

/**
 * Computes estimated token usage and savings compared to the legacy "full"
 * baseline (full member specs + inline reference files + no efficiency preset).
 */
export function buildPromptTokenMetrics(
  team: EffectiveTeam,
  renderedPrompt: string,
  options?: BuildOrchestratorPromptOptions,
): PromptTokenMetrics {
  const efficiency = options?.tokenEfficiency ?? resolveTokenEfficiencySettings(null);
  const fullBaselinePrompt =
    efficiency.mode === "full" &&
    efficiency.referenceFilesMode === "inline" &&
    !efficiency.injectExecutionProtocol
      ? renderedPrompt
      : buildOrchestratorPrompt(team, {
          preferredLanguage: options?.preferredLanguage,
          tokenEfficiency: {
            mode: "full",
            rosterDetail: "full",
            referenceFilesMode: "inline",
            referenceFilesPreference: "inline",
            injectExecutionProtocol: false,
          },
        });

  const chars = renderedPrompt.length;
  const estimatedTokens = estimatePromptTokens(renderedPrompt);
  const fullBaselineChars = fullBaselinePrompt.length;
  const fullBaselineTokens = estimatePromptTokens(fullBaselinePrompt);
  const savedTokens = Math.max(0, fullBaselineTokens - estimatedTokens);
  const savedPercent =
    fullBaselineTokens > 0 ? Math.max(0, Math.round((savedTokens / fullBaselineTokens) * 100)) : 0;

  return {
    mode: efficiency.mode,
    chars,
    estimatedTokens,
    fullBaselineChars,
    fullBaselineTokens,
    savedTokens,
    savedPercent,
  };
}
