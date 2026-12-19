import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { PaseoApi } from "./paseo-types";
import { resolveGlobalTeam, wouldCreateInheritanceCycle } from "../shared/inheritance";
import {
  GlobalTeamSchema,
  ProjectOverlaySchema,
  type GlobalTeam,
  type MemberOverride,
  type ProjectOverlay,
  type TeamMember,
} from "../shared/schema";
import { LOCALE_BY_CODE, type SupportedLocale } from "../shared/settings";
import {
  formatCatalogForPrompt,
  resolveValidSelection,
  type ProviderCatalog,
} from "./providers";

const GENERATION_TIMEOUT_MS = 150_000;
const WORKSPACE_SNIPPET_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle.kts",
  "build.gradle",
  "docker-compose.yml",
  "compose.yaml",
];
const IGNORED_TREE_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "vendor",
  "coverage",
  ".idea",
  ".vscode",
]);
const MAX_TREE_TOP_ENTRIES = 30;
const MAX_TREE_CHILD_ENTRIES = 10;
const MAX_SNIPPET_CHARS = 2_400;

export function slugifyId(input: string, fallback: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  if (cleaned.length > 0 && /^[a-z0-9]/.test(cleaned)) {
    return cleaned;
  }
  if (cleaned.length > 0) {
    return `t-${cleaned}`.slice(0, 64);
  }
  return fallback;
}

export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Model returned an empty response.");
  }

  // 1. Direct JSON parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // Continue to fenced / brace extraction
  }

  // 2. Fenced code block ```json ... ``` or ``` ... ```
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of trimmed.matchAll(fenceRegex)) {
    const candidate = match[1]?.trim();
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next block
    }
  }

  // 3. Balanced top-level JSON object scan
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    const candidate = trimmed.slice(start, end + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // Fall through
    }
  }

  throw new Error("Could not extract a valid JSON object from the model response.");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function makeUniqueMemberId(baseId: string, usedIds: Set<string>, index: number): string {
  let candidate = slugifyId(baseId, `member-${index + 1}`);
  if (!usedIds.has(candidate)) {
    usedIds.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (usedIds.has(`${candidate}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${candidate}-${suffix}`.slice(0, 64);
  usedIds.add(unique);
  return unique;
}

function sanitizeMemberList(
  rawMembers: unknown,
  catalog: ProviderCatalog,
  reservedIds: Set<string> = new Set(),
): TeamMember[] {
  if (!Array.isArray(rawMembers)) return [];
  const usedIds = new Set(reservedIds);
  const members: TeamMember[] = [];

  for (let i = 0; i < rawMembers.length; i += 1) {
    const rec = asRecord(rawMembers[i]);
    if (!rec) continue;

    const role = asNonEmptyString(rec.role) ?? asNonEmptyString(rec.name) ?? `Specialist ${i + 1}`;
    const idSeed = asNonEmptyString(rec.id) ?? role;
    const id = makeUniqueMemberId(idSeed, usedIds, i);

    const selection =
      resolveValidSelection(
        catalog,
        asNonEmptyString(rec.provider),
        asNonEmptyString(rec.model),
      ) ?? { provider: "claude", model: "claude-sonnet-4-6" };

    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";

    members.push({
      id,
      role,
      provider: selection.provider,
      model: selection.model,
      prompt,
    });
  }

  return members;
}

function resolveTeamsForGeneration(globalTeams: GlobalTeam[]): GlobalTeam[] {
  return globalTeams.map((team) => {
    try {
      return resolveGlobalTeam(team.id, globalTeams).team;
    } catch {
      return team;
    }
  });
}

function sanitizeOverridesForBase(
  rawOverrides: Record<string, unknown> | null,
  baseTeam: GlobalTeam | undefined,
  excludeSet: Set<string>,
  catalog: ProviderCatalog,
): Record<string, MemberOverride> {
  const overrideMembers: Record<string, MemberOverride> = {};
  if (!rawOverrides) return overrideMembers;
  const baseMemberIds = new Set((baseTeam?.members ?? []).map((m) => m.id));

  for (const [memberId, value] of Object.entries(rawOverrides)) {
    if (excludeSet.has(memberId)) continue;
    if (baseTeam && !baseMemberIds.has(memberId)) continue;
    const rec = asRecord(value);
    if (!rec) continue;

    const cleaned: MemberOverride = {};
    const role = asNonEmptyString(rec.role);
    if (role) cleaned.role = role;

    const reqProvider = asNonEmptyString(rec.provider);
    const reqModel = asNonEmptyString(rec.model);
    if (reqProvider || reqModel) {
      const baseMember = baseTeam?.members.find((m) => m.id === memberId);
      const sel = resolveValidSelection(
        catalog,
        reqProvider ?? baseMember?.provider,
        reqModel ?? baseMember?.model,
      );
      if (sel) {
        if (reqProvider || (baseMember && sel.provider !== baseMember.provider)) {
          cleaned.provider = sel.provider;
        }
        if (reqModel || (baseMember && sel.model !== baseMember.model)) {
          cleaned.model = sel.model;
        }
      }
    }

    const replacePrompt = asNonEmptyString(rec.replacePrompt);
    const appendPrompt = asNonEmptyString(rec.appendPrompt);
    if (replacePrompt) cleaned.replacePrompt = replacePrompt;
    if (appendPrompt) cleaned.appendPrompt = appendPrompt;

    if (Object.keys(cleaned).length > 0) {
      overrideMembers[memberId] = cleaned;
    }
  }

  return overrideMembers;
}

export function sanitizeGeneratedGlobalTeam(
  raw: unknown,
  catalog: ProviderCatalog,
  options?: {
    fallbackId?: string;
    keepExistingId?: string;
    existingTeams?: GlobalTeam[];
  },
): { team: GlobalTeam; summary: string } {
  const root = asRecord(raw);
  if (!root) {
    throw new Error("Generated payload is not a JSON object.");
  }

  const teamPayload = asRecord(root.team) ?? root;
  const summary =
    asNonEmptyString(root.summary) ?? "Generated global team configuration from prompt.";

  const name = asNonEmptyString(teamPayload.name) ?? "Custom Team";
  const id =
    options?.keepExistingId ??
    slugifyId(
      asNonEmptyString(teamPayload.id) ?? name,
      options?.fallbackId ?? "custom-team",
    );
  const description = asNonEmptyString(teamPayload.description);

  const existingTeams = options?.existingTeams ?? [];
  const requestedExtends = asNonEmptyString(teamPayload.extends);
  const parentExists =
    requestedExtends !== undefined &&
    existingTeams.some((t) => t.id === requestedExtends) &&
    !wouldCreateInheritanceCycle(existingTeams, id, requestedExtends);
  const resolvedExtends = parentExists ? requestedExtends : undefined;

  let resolvedParent: GlobalTeam | undefined;
  if (resolvedExtends) {
    try {
      resolvedParent = resolveGlobalTeam(resolvedExtends, existingTeams).team;
    } catch {
      resolvedParent = existingTeams.find((t) => t.id === resolvedExtends);
    }
  }

  const rawOrch = asRecord(teamPayload.orchestrator) ?? {};
  const orchSel =
    resolveValidSelection(
      catalog,
      asNonEmptyString(rawOrch.provider) ?? resolvedParent?.orchestrator.provider,
      asNonEmptyString(rawOrch.model) ?? resolvedParent?.orchestrator.model,
    ) ?? { provider: "claude", model: "claude-sonnet-4-6" };

  const basePrompt =
    typeof rawOrch.basePrompt === "string" && rawOrch.basePrompt.trim().length > 0
      ? rawOrch.basePrompt.trim()
      : resolvedParent?.orchestrator.basePrompt ??
        "Coordinate the specialist roster below, delegate clearly by role, and verify changes before completion.";

  let excludeMembers: string[] = [];
  let overrideMembers: Record<string, MemberOverride> = {};

  if (resolvedParent) {
    const parentMemberIds = new Set(resolvedParent.members.map((m) => m.id));
    excludeMembers = Array.from(
      new Set(
        asStringArray(teamPayload.excludeMembers).filter((memberId) =>
          parentMemberIds.has(memberId),
        ),
      ),
    );
    const excludeSet = new Set(excludeMembers);
    overrideMembers = sanitizeOverridesForBase(
      asRecord(teamPayload.overrideMembers),
      resolvedParent,
      excludeSet,
      catalog,
    );
  }

  const members = sanitizeMemberList(teamPayload.members, catalog);

  const candidate: GlobalTeam = {
    id,
    name,
    ...(description ? { description } : {}),
    ...(resolvedExtends ? { extends: resolvedExtends } : {}),
    orchestrator: {
      provider: orchSel.provider,
      model: orchSel.model,
      basePrompt,
    },
    members,
    ...(excludeMembers.length > 0 ? { excludeMembers } : {}),
    ...(Object.keys(overrideMembers).length > 0 ? { overrideMembers } : {}),
  };

  return {
    team: GlobalTeamSchema.parse(candidate),
    summary,
  };
}

export function sanitizeGeneratedOverlay(
  raw: unknown,
  catalog: ProviderCatalog,
  options: {
    globalTeams: GlobalTeam[];
    fallbackExtends: string;
  },
): { overlay: ProjectOverlay; summary: string } {
  const root = asRecord(raw);
  if (!root) {
    throw new Error("Generated overlay payload is not a JSON object.");
  }

  const overlayPayload = asRecord(root.overlay) ?? root;
  const summary =
    asNonEmptyString(root.summary) ?? "Generated workspace overlay from prompt.";

  const resolvedTeams = resolveTeamsForGeneration(options.globalTeams);
  const requestedExtends = asNonEmptyString(overlayPayload.extends);
  const validTeamIds = new Set(resolvedTeams.map((t) => t.id));
  const resolvedExtends =
    requestedExtends && validTeamIds.has(requestedExtends)
      ? requestedExtends
      : options.fallbackExtends;

  const baseTeam = resolvedTeams.find((t) => t.id === resolvedExtends);
  const baseMemberIds = new Set((baseTeam?.members ?? []).map((m) => m.id));

  // Domain context
  const rawDomain = asRecord(overlayPayload.domainContext);
  const domainSummary = rawDomain ? asNonEmptyString(rawDomain.summary) : undefined;
  const domainFiles = rawDomain ? asStringArray(rawDomain.files) : [];
  const domainRules = rawDomain ? asStringArray(rawDomain.rules) : [];
  const domainContext =
    domainSummary || domainFiles.length > 0 || domainRules.length > 0
      ? {
          ...(domainSummary ? { summary: domainSummary } : {}),
          ...(domainFiles.length > 0 ? { files: domainFiles } : {}),
          ...(domainRules.length > 0 ? { rules: domainRules } : {}),
        }
      : undefined;

  // Exclude members (only keep IDs that exist in baseTeam when baseTeam is known)
  const rawExcludes = asStringArray(overlayPayload.excludeMembers);
  const excludeMembers = Array.from(
    new Set(
      baseTeam ? rawExcludes.filter((id) => baseMemberIds.has(id)) : rawExcludes,
    ),
  );
  const excludeSet = new Set(excludeMembers);

  // Override members
  const rawOverrides = asRecord(overlayPayload.overrideMembers);
  const overrideMembers: Record<string, MemberOverride> = {};
  if (rawOverrides) {
    for (const [memberId, value] of Object.entries(rawOverrides)) {
      if (excludeSet.has(memberId)) continue;
      if (baseTeam && !baseMemberIds.has(memberId)) continue;
      const rec = asRecord(value);
      if (!rec) continue;

      const cleaned: MemberOverride = {};
      const role = asNonEmptyString(rec.role);
      if (role) cleaned.role = role;

      const reqProvider = asNonEmptyString(rec.provider);
      const reqModel = asNonEmptyString(rec.model);
      if (reqProvider || reqModel) {
        const baseMember = baseTeam?.members.find((m) => m.id === memberId);
        const sel = resolveValidSelection(
          catalog,
          reqProvider ?? baseMember?.provider,
          reqModel ?? baseMember?.model,
        );
        if (sel) {
          if (reqProvider || (baseMember && sel.provider !== baseMember.provider)) {
            cleaned.provider = sel.provider;
          }
          if (reqModel || (baseMember && sel.model !== baseMember.model)) {
            cleaned.model = sel.model;
          }
        }
      }

      const replacePrompt = asNonEmptyString(rec.replacePrompt);
      const appendPrompt = asNonEmptyString(rec.appendPrompt);
      if (replacePrompt) cleaned.replacePrompt = replacePrompt;
      if (appendPrompt) cleaned.appendPrompt = appendPrompt;

      if (Object.keys(cleaned).length > 0) {
        overrideMembers[memberId] = cleaned;
      }
    }
  }

  // Local members (avoid colliding with remaining non-excluded base members)
  const activeBaseIds = new Set(
    [...baseMemberIds].filter((id) => !excludeSet.has(id)),
  );
  const addMembers = sanitizeMemberList(
    overlayPayload.addMembers,
    catalog,
    activeBaseIds,
  );

  const candidate: ProjectOverlay = {
    extends: resolvedExtends,
    ...(domainContext ? { domainContext } : {}),
    ...(excludeMembers.length > 0 ? { excludeMembers } : {}),
    ...(Object.keys(overrideMembers).length > 0 ? { overrideMembers } : {}),
    ...(addMembers.length > 0 ? { addMembers } : {}),
  };

  return {
    overlay: ProjectOverlaySchema.parse(candidate),
    summary,
  };
}

async function listWorkspaceTreeSummary(workspaceDir: string): Promise<string | null> {
  try {
    const entries = await readdir(workspaceDir, { withFileTypes: true });
    const filtered = entries
      .filter((entry) => !IGNORED_TREE_DIRS.has(entry.name) && entry.name !== ".DS_Store")
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    if (filtered.length === 0) return null;

    const shown = filtered.slice(0, MAX_TREE_TOP_ENTRIES);
    const lines: string[] = [];

    for (const entry of shown) {
      if (entry.isDirectory()) {
        try {
          const childEntries = await readdir(path.join(workspaceDir, entry.name), {
            withFileTypes: true,
          });
          const childNames = childEntries
            .filter((child) => !IGNORED_TREE_DIRS.has(child.name) && child.name !== ".DS_Store")
            .sort((a, b) => {
              if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
              return a.name.localeCompare(b.name);
            })
            .slice(0, MAX_TREE_CHILD_ENTRIES)
            .map((child) => (child.isDirectory() ? `${child.name}/` : child.name));

          lines.push(
            childNames.length > 0
              ? `- ${entry.name}/ (${childNames.join(", ")}${childEntries.length > MAX_TREE_CHILD_ENTRIES ? ", ..." : ""})`
              : `- ${entry.name}/`,
          );
        } catch {
          lines.push(`- ${entry.name}/`);
        }
      } else {
        lines.push(`- ${entry.name}`);
      }
    }

    if (filtered.length > MAX_TREE_TOP_ENTRIES) {
      lines.push(`- ... (+${filtered.length - MAX_TREE_TOP_ENTRIES} more entries)`);
    }

    return `### Workspace Directory Layout\n${lines.join("\n")}`;
  } catch {
    return null;
  }
}

export async function readWorkspaceHints(workspaceDir: string): Promise<string> {
  const sections: string[] = [];

  const treeSummary = await listWorkspaceTreeSummary(workspaceDir);
  if (treeSummary) {
    sections.push(treeSummary);
  }

  for (const relPath of WORKSPACE_SNIPPET_FILES) {
    try {
      const fullPath = path.join(workspaceDir, relPath);
      const text = await readFile(fullPath, "utf8");
      const trimmed = text.trim();
      if (!trimmed) continue;
      const snippet =
        trimmed.length > MAX_SNIPPET_CHARS
          ? `${trimmed.slice(0, MAX_SNIPPET_CHARS)}\n... [truncated]`
          : trimmed;
      sections.push(`### ${relPath}\n${snippet}`);
    } catch {
      // File not present; skip
    }
  }

  return sections.length > 0
    ? sections.join("\n\n")
    : "(No directory layout, AGENTS.md, README.md, or manifest files found in workspace root.)";
}

export function buildGlobalTeamSystemPrompt(
  catalog: ProviderCatalog,
  existingTeams: GlobalTeam[] = [],
): string {
  const resolvedExisting = resolveTeamsForGeneration(existingTeams);
  const existingOverview =
    resolvedExisting.length > 0
      ? [
          "",
          'Existing Global Teams (optional: set "extends" to inherit from one as a sub-team):',
          ...resolvedExisting.map((team) => {
            const desc = team.description ? ` — ${team.description}` : "";
            const orch = `${team.orchestrator.provider}/${team.orchestrator.model}`;
            const members = team.members
              .map((m) => `${m.id} (${m.role}, ${m.provider}/${m.model})`)
              .join(", ");
            return `- ${team.id} (${team.name}${desc}) | orchestrator=${orch} | members=[${members}]`;
          }),
        ]
      : [];

  return [
    "You are Team Forge's AI team architect inside Paseo.",
    "Your ONLY task is to output a single valid JSON object defining a GlobalTeam.",
    "IMPORTANT: Do NOT use any tools, shell commands, or file operations. Reply immediately with raw JSON only (no markdown prose outside JSON).",
    "",
    "Available Paseo providers and models on this host (you MUST choose provider and model ONLY from this list):",
    formatCatalogForPrompt(catalog),
    ...existingOverview,
    "",
    "Output JSON format:",
    "{",
    '  "summary": "1-sentence summary of the team you designed (match the user\'s language)",',
    '  "team": {',
    '    "id": "kebab-case-slug",',
    '    "name": "Human Readable Team Name",',
    '    "description": "Short description of the team purpose",',
    '    "extends": "<optional existing parent global team id if building a sub-team>",',
    '    "orchestrator": {',
    '      "provider": "<exact provider id from list>",',
    '      "model": "<exact model id from that provider>",',
    '      "basePrompt": "Structured orchestration workflow, delegation rules, shared team conventions, and verification gate"',
    "    },",
    '    "excludeMembers": ["<optional parent member id to exclude when extends is set>"],',
    '    "overrideMembers": {',
    '      "<optional parent member id>": {',
    '        "role": "optional overridden role",',
    '        "provider": "<optional exact provider id>",',
    '        "model": "<optional exact model id>",',
    '        "appendPrompt": "optional extra instructions appended to inherited member prompt",',
    '        "replacePrompt": "optional full replacement prompt (use instead of appendPrompt when redefining the role)"',
    "      }",
    "    },",
    '    "members": [',
    "      {",
    '        "id": "kebab-case-member-id",',
    '        "role": "Concise Role Title",',
    '        "provider": "<exact provider id from list>",',
    '        "model": "<exact model id from that provider>",',
    '        "prompt": "Structured specialist prompt: ## Responsibility, ## Owned Scope, ## Operating Principles, ## Boundaries / Avoid, ## Verification & Output"',
    "      }",
    "    ]",
    "  }",
    "}",
    "",
    "Team Design Guidelines:",
    "1. **Team Sizing & MECE Boundaries**: Default to 3–6 mutually exclusive, non-overlapping specialist roles unless the user explicitly asks for a smaller or larger organization. Every member must have a distinct, concrete responsibility with zero overlap.",
    "2. **Actionable Specialist Prompts**: Structure each member's `prompt` with concise, concrete sections (`## Responsibility`, `## Owned Scope`, `## Operating Principles`, `## Boundaries / Avoid`, `## Verification & Output`). Avoid vague platitudes like 'write good code'.",
    "3. **Keep Shared Rules DRY (No Duplication)**: Place team-wide conventions (shared return format, communication rules, global safety/tool policies) ONCE inside `orchestrator.basePrompt` instead of copying identical boilerplate blocks into every member's `prompt`. Keep each member's `prompt` focused solely on role-specific duties and boundaries so prompts stay lean and high-signal.",
    "4. **Orchestrator Prompt Quality**: Make `orchestrator.basePrompt` specify explore-first habits, right-sized rigor (handle tiny tasks directly; delegate specialist/cross-cutting work), parallel vs. sequential coordination, Paseo subagent `[Role]` title prefixing for dashboard tracking, and mandatory verification before reporting completion.",
    "5. **Model Selection by Role Tier**: Respect any provider/model preferences in the user's request or existing team. Do NOT force random cross-provider mixing if a primary provider fits best; instead match model capability tiers from the catalog (higher-reasoning models for orchestrator/architect/security review, balanced coding models for implementation, fast/lightweight models for docs or simple triage).",
    "6. **Sub-team Inheritance & Safe Refinement**:",
    '   - When building a sub-team (`"extends"`), include only sub-team-specific additions in `"members"` and use `excludeMembers` / `overrideMembers` (`appendPrompt` to extend, or `replacePrompt` when replacing conflicting parent instructions).',
    "   - When refining an existing `currentTeam`, apply only the user's requested changes. Preserve existing well-crafted member prompts, roles, and settings without silently shortening or dropping untouched members.",
    "7. **Language & Identifiers**: Match the user's language (or explicit language requirement) for `name`, `description`, `role`, `basePrompt`, `prompt`, and `summary`, while keeping JSON keys and `id` slugs in concise ASCII kebab-case (e.g., `architect`, `backend`, `frontend`, `security`, `qa`).",
  ].join("\n");
}

export function buildWorkspaceOverlaySystemPrompt(
  catalog: ProviderCatalog,
  globalTeams: GlobalTeam[],
  preferredBaseTeamId: string,
): string {
  const resolvedTeams = resolveTeamsForGeneration(globalTeams);
  const teamsOverview = resolvedTeams
    .map((team) => {
      const desc = team.description ? ` — ${team.description}` : "";
      const members = team.members
        .map((m) => `${m.id} (${m.role}, ${m.provider}/${m.model})`)
        .join(", ");
      return `- ${team.id} (${team.name}${team.extends ? `, extends ${team.extends}` : ""}${desc}): members = [${members}]`;
    })
    .join("\n");

  return [
    "You are Team Forge's project overlay architect inside Paseo.",
    "Your ONLY task is to output a single valid JSON object defining a ProjectOverlay that extends a GlobalTeam for this workspace.",
    "IMPORTANT: Do NOT use any tools, shell commands, or file operations. Reply immediately with raw JSON only.",
    "",
    "Available Paseo providers and models on this host (you MUST choose provider and model ONLY from this list):",
    formatCatalogForPrompt(catalog),
    "",
    "Available Global Teams to extend:",
    teamsOverview,
    `Preferred base team ID: "${preferredBaseTeamId}"`,
    "",
    "Output JSON format:",
    "{",
    '  "summary": "1-sentence summary of the overlay changes (match the user\'s language)",',
    '  "overlay": {',
    '    "extends": "<existing global team id>",',
    '    "domainContext": {',
    '      "summary": "Concrete project domain, tech stack, and architecture summary grounded in detected workspace files",',
    '      "files": ["AGENTS.md"],',
    '      "rules": ["Concrete workspace-wide rule 1", "Concrete workspace-wide rule 2"]',
    "    },",
    '    "excludeMembers": ["<optional base member id to exclude>"],',
    '    "overrideMembers": {',
    '      "<existing base member id>": {',
    '        "role": "optional overridden role",',
    '        "provider": "<optional exact Paseo provider id>",',
    '        "model": "<optional exact model id>",',
    '        "appendPrompt": "optional workspace-specific instructions appended to global prompt",',
    '        "replacePrompt": "optional full replacement prompt when global prompt conflicts with this workspace"',
    "      }",
    "    },",
    '    "addMembers": [',
    "      {",
    '        "id": "kebab-case-local-member-id",',
    '        "role": "Workspace Specialist Role",',
    '        "provider": "<exact Paseo provider id>",',
    '        "model": "<exact model id>",',
    '        "prompt": "Structured workspace specialist prompt: ## Responsibility, ## Owned Scope (real repo paths), ## Operating Principles, ## Boundaries / Avoid, ## Verification"',
    "      }",
    "    ]",
    "  }",
    "}",
    "",
    "Overlay Design Guidelines:",
    "1. **Ground in Detected Workspace Structure**: Use ONLY real directories, tech stacks, and workspace-relative files visible in the detected workspace layout/snippets (do not invent non-existent paths or manifests).",
    "2. **Centralize Workspace Rules**: Put shared project-wide constraints (build/test commands, coding standards, deployment/safety rules) ONCE in `domainContext.rules` rather than repeating them across every member override or `addMembers` prompt.",
    "3. **Strict ID & Inheritance Hygiene**:",
    "   - Only put IDs in `excludeMembers` and `overrideMembers` that actually exist on the extended Global Team.",
    "   - Ensure `addMembers` IDs are concise ASCII kebab-case and do not collide with non-excluded Global Team member IDs.",
    "   - Prefer `appendPrompt` to layer workspace context onto inherited members; use `replacePrompt` only when the inherited prompt conflicts with this project.",
    "4. **Safe Refinement**: When refining an existing `currentOverlay`, modify only what the user asked for and preserve existing valid rules, files, overrides, and local members unless explicitly asked to remove them.",
    "5. **Model Selection & Language**: Match model tiers from the catalog while respecting existing/preferred providers, and match the user's language (or explicit language requirement) for all natural-language fields.",
  ].join("\n");
}

async function runBackgroundPromptGeneration(options: {
  paseo: PaseoApi;
  selection: { provider: string; model: string };
  systemPrompt: string;
  userPrompt: string;
  workspaceId?: string;
  cwd: string;
}): Promise<string> {
  const providerModel = `${options.selection.provider}/${options.selection.model}`;

  const createOptions = {
    background: true,
    autoArchive: true,
    title: "Team Forge Prompt Generator",
    config: {
      provider: providerModel,
      systemPrompt: options.systemPrompt,
    },
    prompt: options.userPrompt,
    metadata: {
      "teamForge.internalGenerator": true,
    },
  };

  const agent = options.workspaceId
    ? await options.paseo.workspaces.ref(options.workspaceId).agents.create(createOptions)
    : await options.paseo.agents.create({
        ...createOptions,
        cwd: options.cwd,
      });

  try {
    const result = await agent.waitForFinish(GENERATION_TIMEOUT_MS);

    if (result.status === "error") {
      throw new Error(result.error ?? "Background generator agent failed.");
    }
    if (result.status === "timeout") {
      throw new Error(
        `Team generation timed out after ${Math.round(GENERATION_TIMEOUT_MS / 1000)} seconds. Try a faster model.`,
      );
    }

    if (result.lastMessage && result.lastMessage.trim().length > 0) {
      return result.lastMessage;
    }

    // Fallback: inspect tail of timeline for assistant_message
    const timeline = await agent.timeline.refetch({ direction: "tail", limit: 12 });
    const entries = timeline?.entries ?? [];
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const item = entries[i]?.item;
      if (item && item.type === "assistant_message" && item.text.trim().length > 0) {
        return item.text;
      }
    }

    if (result.status === "permission") {
      throw new Error(
        "The selected model requested tool permission instead of replying with JSON. Try another Paseo provider or model.",
      );
    }

    throw new Error("The generator agent completed without producing a text response.");
  } finally {
    await agent.archive().catch(() => {});
  }
}

function buildLanguageGuidance(preferredLanguage?: SupportedLocale): string | null {
  if (!preferredLanguage || preferredLanguage === "en") return null;
  const info = LOCALE_BY_CODE[preferredLanguage];
  if (!info) return null;
  return `Language requirement: Write all natural-language strings (team name, description, role names, prompts, domain summary, rules, and summary) in ${info.nativeName} (${info.englishName}, ${info.code}), while keeping JSON keys and kebab-case IDs in ASCII.`;
}

export async function generateGlobalTeamFromPrompt(options: {
  paseo: PaseoApi;
  catalog: ProviderCatalog;
  existingTeams?: GlobalTeam[];
  prompt: string;
  provider?: string;
  model?: string;
  currentTeam?: GlobalTeam;
  cwd: string;
  preferredLanguage?: SupportedLocale;
}): Promise<{
  team: GlobalTeam;
  usedProvider: string;
  usedModel: string;
  summary: string;
}> {
  const selection = resolveValidSelection(options.catalog, options.provider, options.model);
  if (!selection) {
    throw new Error(
      "No available Paseo provider/model found. Enable at least one provider in Paseo first.",
    );
  }

  const systemPrompt = buildGlobalTeamSystemPrompt(options.catalog, options.existingTeams);
  const langGuidance = buildLanguageGuidance(options.preferredLanguage);
  const userPromptParts = [
    options.currentTeam
      ? `Current GlobalTeam JSON to modify/refine:\n\`\`\`json\n${JSON.stringify(options.currentTeam, null, 2)}\n\`\`\``
      : "Create a brand-new GlobalTeam from scratch.",
    ...(langGuidance ? ["", langGuidance] : []),
    "",
    `User request:\n${options.prompt}`,
    "",
    "Respond with ONLY the valid JSON object.",
  ];

  const rawText = await runBackgroundPromptGeneration({
    paseo: options.paseo,
    selection,
    systemPrompt,
    userPrompt: userPromptParts.join("\n"),
    cwd: options.cwd,
  });

  const parsedJson = extractJsonFromText(rawText);
  const { team: generatedTeam, summary } = sanitizeGeneratedGlobalTeam(
    parsedJson,
    options.catalog,
    {
      keepExistingId: options.currentTeam?.id,
      existingTeams: options.existingTeams,
    },
  );

  const team: GlobalTeam =
    options.currentTeam?.orchestrator.handoff && !generatedTeam.orchestrator.handoff
      ? {
          ...generatedTeam,
          orchestrator: {
            ...generatedTeam.orchestrator,
            handoff: options.currentTeam.orchestrator.handoff,
          },
        }
      : generatedTeam;

  return {
    team,
    usedProvider: selection.provider,
    usedModel: selection.model,
    summary,
  };
}

export async function generateWorkspaceOverlayFromPrompt(options: {
  paseo: PaseoApi;
  catalog: ProviderCatalog;
  workspaceId: string;
  workspaceDir: string;
  globalTeams: GlobalTeam[];
  prompt: string;
  baseTeamId?: string;
  provider?: string;
  model?: string;
  currentOverlay?: ProjectOverlay;
  preferredLanguage?: SupportedLocale;
}): Promise<{
  overlay: ProjectOverlay;
  usedProvider: string;
  usedModel: string;
  summary: string;
}> {
  if (options.globalTeams.length === 0) {
    throw new Error("Create at least one Global Team before generating a workspace overlay.");
  }

  const selection = resolveValidSelection(options.catalog, options.provider, options.model);
  if (!selection) {
    throw new Error(
      "No available Paseo provider/model found. Enable at least one provider in Paseo first.",
    );
  }

  const preferredBaseTeamId =
    options.baseTeamId ??
    options.currentOverlay?.extends ??
    options.globalTeams[0].id;

  const workspaceHints = await readWorkspaceHints(options.workspaceDir);
  const systemPrompt = buildWorkspaceOverlaySystemPrompt(
    options.catalog,
    options.globalTeams,
    preferredBaseTeamId,
  );

  const langGuidance = buildLanguageGuidance(options.preferredLanguage);
  const userPromptParts = [
    `Workspace directory: ${options.workspaceDir}`,
    "",
    "Workspace context files detected:",
    workspaceHints,
    "",
    options.currentOverlay
      ? `Current ProjectOverlay JSON to refine:\n\`\`\`json\n${JSON.stringify(options.currentOverlay, null, 2)}\n\`\`\``
      : `Create a new ProjectOverlay extending "${preferredBaseTeamId}".`,
    ...(langGuidance ? ["", langGuidance] : []),
    "",
    `User request:\n${options.prompt}`,
    "",
    "Respond with ONLY the valid JSON object.",
  ];

  const rawText = await runBackgroundPromptGeneration({
    paseo: options.paseo,
    selection,
    systemPrompt,
    userPrompt: userPromptParts.join("\n"),
    workspaceId: options.workspaceId,
    cwd: options.workspaceDir,
  });

  const parsedJson = extractJsonFromText(rawText);
  const { overlay: generatedOverlay, summary } = sanitizeGeneratedOverlay(
    parsedJson,
    options.catalog,
    {
      globalTeams: options.globalTeams,
      fallbackExtends: preferredBaseTeamId,
    },
  );

  const overlay: ProjectOverlay =
    options.currentOverlay?.handoff && !generatedOverlay.handoff
      ? {
          ...generatedOverlay,
          handoff: options.currentOverlay.handoff,
        }
      : generatedOverlay;

  return {
    overlay,
    usedProvider: selection.provider,
    usedModel: selection.model,
    summary,
  };
}
