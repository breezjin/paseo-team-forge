import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type {
  EffectiveHandoff,
  EffectiveMember,
  EffectiveTeam,
  LoadedDomainFile,
  MemberSource,
} from "../shared/schema";
import { LOCALE_BY_CODE, type SupportedLocale } from "../shared/settings";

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

/**
 * Pure renderer: converts a merged EffectiveTeam into an orchestrator Markdown
 * system prompt containing orchestrator instructions, project domain context,
 * loaded workspace reference files, and the full team roster.
 */
export interface BuildOrchestratorPromptOptions {
  preferredLanguage?: SupportedLocale;
}

export function buildOrchestratorPrompt(
  team: EffectiveTeam,
  options?: BuildOrchestratorPromptOptions,
): string {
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
    const fileBlocks = team.domainContext.loadedFiles.map((file) => {
      const note = file.truncated ? " _(truncated)_" : "";
      return [`#### \`${file.path}\`${note}`, "", formatCodeFence(file.content)].join("\n");
    });
    domainSubsections.push(["### Reference Files", "", ...fileBlocks].join("\n"));
  }

  if (domainSubsections.length > 0) {
    sections.push(["## Project Domain Context", "", ...domainSubsections].join("\n\n"));
  }

  const rosterParts = ["## Team Roster", "", buildRosterTable(team.members)];
  if (team.members.length > 0) {
    rosterParts.push("", "### Member Specifications", "", buildMemberSpecs(team.members));
  }
  sections.push(rosterParts.join("\n"));

  if (team.handoff.enabled) {
    sections.push(buildHandoffProtocolMarkdown(team.handoff, team.orchestrator));
  }

  if (options?.preferredLanguage && options.preferredLanguage !== "en") {
    const langInfo = LOCALE_BY_CODE[options.preferredLanguage];
    if (langInfo) {
      sections.push(
        [
          "## Language Preference",
          "",
          `Communicate with the user in ${langInfo.nativeName} (${langInfo.englishName}, \`${langInfo.code}\`) unless the user explicitly writes in another language.`,
        ].join("\n"),
      );
    }
  }

  return sections.join("\n\n");
}
