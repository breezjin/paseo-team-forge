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
import {
  buildDefaultGlobalTeam,
  LEGACY_SHORT_DEFAULT_ORCHESTRATOR_PROMPT,
} from "./default-team";
import type {
  ResolvedTokenEfficiencySettings,
  SupportedLocale,
} from "../shared/settings";
import {
  buildOrchestratorPrompt,
  buildPromptTokenMetrics,
  readDomainContextFiles,
  type PromptTokenMetrics,
} from "./prompt-builder";

export const DEFAULT_GLOBAL_TEAM: GlobalTeam = buildDefaultGlobalTeam({
  orchestrator: { provider: "claude", model: "claude-sonnet-4-6" },
  architect: { provider: "claude", model: "claude-opus-4-6" },
  engineer: { provider: "codex", model: "gpt-6.2-sol" },
  reviewer: { provider: "claude", model: "claude-sonnet-4-6" },
});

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
  const isLegacyShortPromptSeed =
    team.orchestrator.basePrompt.trim() === LEGACY_SHORT_DEFAULT_ORCHESTRATOR_PROMPT;
  const isStaticFallbackSeed =
    JSON.stringify(team) === JSON.stringify(DEFAULT_GLOBAL_TEAM);
  return isOldAnthropicSeed || isLegacyShortPromptSeed || isStaticFallbackSeed;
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
  promptMetrics: PromptTokenMetrics | null;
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
  options?: {
    preferredLanguage?: SupportedLocale;
    tokenEfficiency?: ResolvedTokenEfficiencySettings;
  },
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
      promptMetrics: null,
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
      promptMetrics: null,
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
      promptMetrics: null,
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
      promptMetrics: null,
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
    tokenEfficiency: options?.tokenEfficiency,
  });
  const promptMetrics = buildPromptTokenMetrics(effectiveTeam, promptMarkdown, {
    preferredLanguage: options?.preferredLanguage,
    tokenEfficiency: options?.tokenEfficiency,
  });

  return {
    workspaceDir: resolvedDir,
    overlayPath,
    overlay,
    globalTeam: resolvedGlobal.team,
    effectiveTeam,
    promptMarkdown,
    promptMetrics,
    warnings: effectiveTeam.warnings,
  };
}
