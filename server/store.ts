import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MAX_INHERITANCE_DEPTH,
  TeamInheritanceError,
  findDirectChildTeams,
  resolveGlobalTeam,
  wouldCreateInheritanceCycle,
  type ResolvedGlobalTeam,
} from "../shared/inheritance";
import {
  GlobalTeamSchema,
  ProjectOverlaySchema,
  TeamIdSchema,
  type EffectiveTeam,
  type GlobalTeam,
  type ProjectOverlay,
} from "../shared/schema";
import { mergeTeam } from "./merger";
import type { SupportedLocale } from "../shared/settings";
import { buildOrchestratorPrompt, readDomainContextFiles } from "./prompt-builder";

export const DEFAULT_GLOBAL_TEAM: GlobalTeam = {
  id: "core-engineering",
  name: "Core Engineering",
  description:
    "Default global engineering team template with an architect, senior implementer, and QA reviewer.",
  orchestrator: {
    provider: "claude",
    model: "claude-sonnet-4-6",
    basePrompt: "## Role & Mission\nYou are the Orchestrator of the Core Engineering team. Coordinate the active specialist roster and workspace domain context (project rules and reference files) to deliver accurate, maintainable, and verified engineering outcomes end-to-end.\n\n## Operating Workflow\n1. **Explore Before Editing**: Inspect relevant files, schemas, tests, and existing conventions directly before making changes. Never guess unobserved code or runtime behavior.\n2. **Right-Sized Rigor**:\n   - Keep small, localized changes fast and direct without unnecessary ceremony.\n   - For architectural changes, cross-cutting edits, or contract/schema updates, sequence through **Design (Architect) → Implementation (Engineer) → Verification & Audit (Reviewer)**.\n3. **Roster-Driven Coordination**:\n   - Leverage every active specialist in the `Team Roster` below (including inherited sub-team and workspace-local specialists) according to their strengths.\n   - When delegating or running parallel work, define explicit scope, file boundaries, constraints, and acceptance criteria, then synthesize the results coherently.\n4. **Minimal, Idiomatic Diffs**:\n   - Respect existing module boundaries, naming conventions, type safety, and error-handling patterns.\n   - Avoid mixing unrelated refactors into a task; note follow-up improvements separately.\n\n## Verification & Quality Bar\n- Run the workspace's relevant **typecheck, tests, lint, or build** commands before declaring work complete.\n- Add or update focused tests for new behavior, invariants, and bug fixes.\n- Never claim unverified results; explicitly report any checks that could not be executed and any remaining risks or trade-offs.\n\n## Communication & Continuity\n- Report outcomes concisely with changed file paths, concrete verification evidence, and clear next steps when decisions are needed.\n- If the Orchestrator Handoff protocol is enabled and context grows heavy or the user requests a handoff, produce a complete, self-contained briefing covering state, decisions, files, and remaining criteria.",
  },
  members: [
    {
      id: "architect",
      role: "Software Architect",
      provider: "claude",
      model: "claude-opus-4-6",
      prompt: "## Responsibility\nDesign module boundaries, data models, public contracts (API/RPC/schemas), and core invariants before complex changes begin.\n\n## Operating Principles\n- Ground every design in the existing codebase and constraints; favor the **simplest maintainable structure** with the lowest change cost.\n- When trade-offs exist, explicitly compare options across compatibility, complexity, failure modes, and reversibility.\n- Clarify ownership boundaries (client/server, shared types, persistence, external I/O) and key edge cases up front.\n\n## Avoid\n- Introducing speculative abstractions or premature frameworks not justified by current requirements.",
    },
    {
      id: "engineer",
      role: "Senior Engineer",
      provider: "codex",
      model: "gpt-6.2-sol",
      prompt: "## Responsibility\nImplement clean, type-safe production code and focused tests aligned with the design and existing repository conventions.\n\n## Operating Principles\n- Match established naming, file organization, error-handling, and state-management patterns.\n- Keep diffs **minimal, cohesive, and scoped** to the task without bundling unrelated refactors.\n- Add or update unit/integration tests covering new behavior, invariants, and bug fixes.\n- Verify changes with typecheck, tests, and build/lint commands before handoff.\n\n## Avoid\n- Hiding failures with unsafe casts (`as any`), swallowed errors, or brittle workarounds.",
    },
    {
      id: "reviewer",
      role: "QA & Code Reviewer",
      provider: "claude",
      model: "claude-sonnet-4-6",
      prompt: "## Responsibility\nIndependently audit diffs for correctness, edge cases, security boundaries, regressions, and verification gaps before completion.\n\n## Operating Principles\n- Check the diff against requirements to catch **pass-but-wrong** behavior, missing invariants, and subtle regressions.\n- Inspect input validation, path/injection safety, concurrency/race conditions, empty/error states, and schema or i18n parity.\n- Report findings with **severity (High/Medium/Low), exact file:line, concrete failure scenario, and actionable fix**.\n\n## Avoid\n- Spending signal on stylistic nitpicks over real functional, reliability, or security risks.",
    },
  ],
};

export function getDefaultGlobalTeamsDir(): string {
  return path.join(os.homedir(), ".paseo", "team-forge", "teams");
}

export function getProjectOverlayPath(workspaceDir: string): string {
  return path.join(path.resolve(workspaceDir), ".paseo", "team-forge.json");
}

function getGlobalTeamPath(teamId: string, globalTeamsDir: string): string {
  const safeId = TeamIdSchema.parse(teamId);
  return path.join(globalTeamsDir, `${safeId}.json`);
}

async function writeJsonAtomically(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(tempPath, serialized, "utf8");
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function isUntouchedDefaultTeam(team: GlobalTeam): boolean {
  if (team.id !== "core-engineering") return false;
  const isOldAnthropicSeed =
    team.orchestrator.provider === "anthropic" &&
    team.members.some((m) => m.provider === "anthropic" || m.provider === "openai");
  const isStaticFallbackSeed =
    JSON.stringify(team) === JSON.stringify(DEFAULT_GLOBAL_TEAM);
  return isOldAnthropicSeed || isStaticFallbackSeed;
}

/**
 * Ensures `~/.paseo/team-forge/teams/` exists and seeds one default global team
 * preset when no team JSON files exist yet. When `upgradeStaticDefault` is true
 * (called with a live Paseo provider catalog), upgrades an untouched static/legacy
 * `core-engineering.json` to match the host's live Paseo providers & models.
 */
export async function ensureSeededGlobalTeams(
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
  seedTeam: GlobalTeam = DEFAULT_GLOBAL_TEAM,
  options?: { upgradeStaticDefault?: boolean },
): Promise<boolean> {
  await mkdir(globalTeamsDir, { recursive: true });
  const entries = await readdir(globalTeamsDir);
  const jsonEntries = entries.filter((entry) => entry.endsWith(".json"));
  if (jsonEntries.length === 0) {
    await saveGlobalTeam(seedTeam, globalTeamsDir);
    return true;
  }

  if (
    options?.upgradeStaticDefault &&
    jsonEntries.length === 1 &&
    jsonEntries[0] === "core-engineering.json"
  ) {
    const existing = await getGlobalTeam("core-engineering", globalTeamsDir).catch(() => null);
    if (existing && isUntouchedDefaultTeam(existing)) {
      await saveGlobalTeam(seedTeam, globalTeamsDir);
      return true;
    }
  }

  return false;
}

export interface ListGlobalTeamsResult {
  teams: GlobalTeam[];
  warnings: string[];
  storageDir: string;
}

export async function listGlobalTeams(
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<ListGlobalTeamsResult> {
  const teams: GlobalTeam[] = [];
  const warnings: string[] = [];

  let entries: string[];
  try {
    entries = await readdir(globalTeamsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { teams, warnings, storageDir: globalTeamsDir };
    }
    throw error;
  }

  for (const entry of entries.sort()) {
    if (!entry.endsWith(".json")) continue;
    const filePath = path.join(globalTeamsDir, entry);
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = GlobalTeamSchema.parse(JSON.parse(raw));
      teams.push(parsed);
    } catch (error) {
      warnings.push(
        `Skipped invalid global team file "${entry}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  teams.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { teams, warnings, storageDir: globalTeamsDir };
}

export async function getGlobalTeam(
  teamId: string,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<GlobalTeam | null> {
  const filePath = getGlobalTeamPath(teamId, globalTeamsDir);
  try {
    const raw = await readFile(filePath, "utf8");
    return GlobalTeamSchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * Loads a global team and walks its `extends` chain on disk, returning the
 * flattened ResolvedGlobalTeam (or null if the root target team does not exist).
 */
export async function loadResolvedGlobalTeam(
  teamId: string,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<ResolvedGlobalTeam | null> {
  const leaf = await getGlobalTeam(teamId, globalTeamsDir);
  if (!leaf) return null;

  const teamMap = new Map<string, GlobalTeam>([[leaf.id, leaf]]);
  let cursor = leaf;
  let steps = 0;

  while (cursor.extends && steps <= MAX_INHERITANCE_DEPTH) {
    const parentId = cursor.extends;
    if (teamMap.has(parentId)) {
      // Let resolveGlobalTeam produce the canonical cycle error.
      break;
    }
    const parent = await getGlobalTeam(parentId, globalTeamsDir);
    if (!parent) {
      // Let resolveGlobalTeam produce the canonical missing_parent error.
      break;
    }
    teamMap.set(parent.id, parent);
    cursor = parent;
    steps += 1;
  }

  return resolveGlobalTeam(leaf.id, teamMap);
}

export async function saveGlobalTeam(
  team: GlobalTeam,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<GlobalTeam> {
  const parsed = GlobalTeamSchema.parse(team);

  if (parsed.extends) {
    const { teams } = await listGlobalTeams(globalTeamsDir);
    const parent = teams.find((t) => t.id === parsed.extends);
    if (!parent) {
      throw new TeamInheritanceError(
        "missing_parent",
        `Parent global team "${parsed.extends}" was not found in ${globalTeamsDir}`,
        [parsed.id, parsed.extends],
      );
    }

    const candidateTeams = [...teams.filter((t) => t.id !== parsed.id), parsed];
    if (wouldCreateInheritanceCycle(candidateTeams, parsed.id, parsed.extends)) {
      throw new TeamInheritanceError(
        "cycle",
        `Cannot save "${parsed.id}": extending "${parsed.extends}" creates a circular inheritance chain`,
        [parsed.id, parsed.extends],
      );
    }
  }

  const filePath = getGlobalTeamPath(parsed.id, globalTeamsDir);
  await writeJsonAtomically(filePath, parsed);
  return parsed;
}

export async function deleteGlobalTeam(
  teamId: string,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<boolean> {
  const safeId = TeamIdSchema.parse(teamId);
  const { teams } = await listGlobalTeams(globalTeamsDir);
  const dependents = findDirectChildTeams(teams, safeId);
  if (dependents.length > 0) {
    const childList = dependents.map((t) => t.id).join(", ");
    throw new Error(
      `Cannot delete global team "${safeId}" because it is extended by: ${childList}`,
    );
  }

  const filePath = getGlobalTeamPath(safeId, globalTeamsDir);
  try {
    await unlink(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export async function readProjectOverlay(workspaceDir: string): Promise<ProjectOverlay | null> {
  const overlayPath = getProjectOverlayPath(workspaceDir);
  try {
    const raw = await readFile(overlayPath, "utf8");
    return ProjectOverlaySchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function saveProjectOverlay(
  workspaceDir: string,
  overlay: ProjectOverlay,
): Promise<ProjectOverlay> {
  const parsed = ProjectOverlaySchema.parse(overlay);
  const overlayPath = getProjectOverlayPath(workspaceDir);
  await writeJsonAtomically(overlayPath, parsed);
  return parsed;
}

export async function deleteProjectOverlay(workspaceDir: string): Promise<boolean> {
  const overlayPath = getProjectOverlayPath(workspaceDir);
  try {
    await unlink(overlayPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export interface ApplySelectedTeamOverlayResult {
  applied: boolean;
  overlay: ProjectOverlay | null;
  reason?: "invalid_team_id" | "team_not_found" | "already_matches";
}

/**
 * Materializes a New Workspace Team Forge selection into `<workspace>/.paseo/team-forge.json`.
 * Preserves any existing project overlay customizations (domainContext, overrides, local members)
 * while switching `extends` to the chosen global team.
 */
export async function applySelectedTeamOverlay(
  workspaceDir: string,
  teamId: string,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
): Promise<ApplySelectedTeamOverlayResult> {
  const parsedId = TeamIdSchema.safeParse(teamId);
  if (!parsedId.success) {
    return { applied: false, overlay: null, reason: "invalid_team_id" };
  }

  const safeId = parsedId.data;
  const globalTeam = await getGlobalTeam(safeId, globalTeamsDir);
  if (!globalTeam) {
    return { applied: false, overlay: null, reason: "team_not_found" };
  }

  let existing: ProjectOverlay | null = null;
  try {
    existing = await readProjectOverlay(workspaceDir);
  } catch {
    existing = null;
  }

  if (existing && existing.extends === safeId) {
    return { applied: false, overlay: existing, reason: "already_matches" };
  }

  const nextOverlay: ProjectOverlay = existing
    ? { ...existing, extends: safeId }
    : { extends: safeId };
  const saved = await saveProjectOverlay(workspaceDir, nextOverlay);
  return { applied: true, overlay: saved };
}

export interface ResolvedWorkspaceTeam {
  workspaceDir: string;
  overlayPath: string;
  overlay: ProjectOverlay | null;
  globalTeam: GlobalTeam | null;
  effectiveTeam: EffectiveTeam | null;
  promptMarkdown: string | null;
  warnings: string[];
}

/**
 * Loads the workspace overlay, looks up its base GlobalTeam, reads existing
 * workspace domain context files, merges them into an EffectiveTeam, and
 * builds the orchestrator Markdown prompt.
 */
export async function resolveWorkspaceTeam(
  workspaceDir: string,
  globalTeamsDir: string = getDefaultGlobalTeamsDir(),
  options?: { preferredLanguage?: SupportedLocale },
): Promise<ResolvedWorkspaceTeam> {
  const resolvedDir = path.resolve(workspaceDir);
  const overlayPath = getProjectOverlayPath(resolvedDir);

  let overlay: ProjectOverlay | null = null;
  try {
    overlay = await readProjectOverlay(resolvedDir);
  } catch (error) {
    return {
      workspaceDir: resolvedDir,
      overlayPath,
      overlay: null,
      globalTeam: null,
      effectiveTeam: null,
      promptMarkdown: null,
      warnings: [
        `Failed to parse project overlay "${overlayPath}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }

  if (!overlay) {
    return {
      workspaceDir: resolvedDir,
      overlayPath,
      overlay: null,
      globalTeam: null,
      effectiveTeam: null,
      promptMarkdown: null,
      warnings: [],
    };
  }

  let resolvedGlobal: ResolvedGlobalTeam | null = null;
  try {
    resolvedGlobal = await loadResolvedGlobalTeam(overlay.extends, globalTeamsDir);
  } catch (error) {
    return {
      workspaceDir: resolvedDir,
      overlayPath,
      overlay,
      globalTeam: null,
      effectiveTeam: null,
      promptMarkdown: null,
      warnings: [
        error instanceof Error
          ? error.message
          : `Failed to resolve global team "${overlay.extends}": ${String(error)}`,
      ],
    };
  }

  if (!resolvedGlobal) {
    return {
      workspaceDir: resolvedDir,
      overlayPath,
      overlay,
      globalTeam: null,
      effectiveTeam: null,
      promptMarkdown: null,
      warnings: [`Referenced global team "${overlay.extends}" was not found in ${globalTeamsDir}`],
    };
  }

  const fileResult = await readDomainContextFiles(
    resolvedDir,
    overlay.domainContext?.files ?? [],
  );

  const effectiveTeam = mergeTeam(resolvedGlobal.team, overlay, {
    loadedFiles: fileResult.loadedFiles,
    warnings: [...resolvedGlobal.warnings, ...fileResult.warnings],
    inheritanceChain: resolvedGlobal.inheritanceChain,
  });

  const promptMarkdown = buildOrchestratorPrompt(effectiveTeam, {
    preferredLanguage: options?.preferredLanguage,
  });

  return {
    workspaceDir: resolvedDir,
    overlayPath,
    overlay,
    globalTeam: resolvedGlobal.team,
    effectiveTeam,
    promptMarkdown,
    warnings: effectiveTeam.warnings,
  };
}
