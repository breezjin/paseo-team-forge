import type {
  GlobalTeam,
  HandoffConfig,
  MemberOverride,
  OrchestratorConfig,
  TeamMember,
} from "./schema";

export const MAX_INHERITANCE_DEPTH = 16;

export type TeamInheritanceErrorCode = "cycle" | "missing_parent" | "max_depth";

export class TeamInheritanceError extends Error {
  readonly code: TeamInheritanceErrorCode;
  readonly chain: string[];

  constructor(code: TeamInheritanceErrorCode, message: string, chain: string[]) {
    super(message);
    this.name = "TeamInheritanceError";
    this.code = code;
    this.chain = chain;
  }
}

export interface InheritedMemberOrigin {
  definedInTeamId: string;
  definedInTeamName: string;
  /** True when the member came from an ancestor team rather than the leaf team's own members[]. */
  inherited: boolean;
  /** Set if a descendant team applied overrideMembers to this inherited member. */
  overriddenInTeamId?: string;
}

export interface ResolvedGlobalTeam {
  /** Flattened GlobalTeam with inherited orchestrator defaults, handoff, and resolved members[]. */
  team: GlobalTeam;
  /** Ordered lineage from root ancestor to leaf team, e.g. ["core-engineering", "web-team"]. */
  inheritanceChain: string[];
  /** Member origin metadata keyed by member ID. */
  memberOrigins: Record<string, InheritedMemberOrigin>;
  /** Non-fatal warnings (e.g., excludeMembers/overrideMembers pointing at unknown parent member IDs). */
  warnings: string[];
}

export function mergeMemberPrompt(basePrompt: string, override: MemberOverride): string {
  let result = override.replacePrompt !== undefined ? override.replacePrompt : basePrompt;

  if (override.appendPrompt !== undefined && override.appendPrompt.trim().length > 0) {
    const trimmedBase = result.trimEnd();
    const trimmedAppend = override.appendPrompt.trimStart();
    result = trimmedBase.length > 0 ? `${trimmedBase}\n\n${trimmedAppend}` : trimmedAppend;
  }

  return result;
}

export function hasEffectiveMemberOverride(override: MemberOverride): boolean {
  return (
    override.role !== undefined ||
    override.provider !== undefined ||
    override.model !== undefined ||
    override.replacePrompt !== undefined ||
    (override.appendPrompt !== undefined && override.appendPrompt.trim().length > 0)
  );
}

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const item = raw.trim();
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function mergeHandoffConfig(
  parentHandoff: HandoffConfig | undefined,
  childHandoff: HandoffConfig | undefined,
): HandoffConfig | undefined {
  if (!parentHandoff && !childHandoff) return undefined;
  if (!parentHandoff) return childHandoff ? { ...childHandoff } : undefined;
  if (!childHandoff) return { ...parentHandoff };

  const instructions =
    childHandoff.instructions !== undefined
      ? childHandoff.instructions
      : parentHandoff.instructions;

  return {
    enabled: childHandoff.enabled,
    preserveTeamRoster:
      childHandoff.preserveTeamRoster ?? parentHandoff.preserveTeamRoster ?? true,
    ...(childHandoff.defaultTargetProvider ?? parentHandoff.defaultTargetProvider
      ? {
          defaultTargetProvider:
            childHandoff.defaultTargetProvider ?? parentHandoff.defaultTargetProvider,
        }
      : {}),
    ...(childHandoff.defaultTargetModel ?? parentHandoff.defaultTargetModel
      ? {
          defaultTargetModel:
            childHandoff.defaultTargetModel ?? parentHandoff.defaultTargetModel,
        }
      : {}),
    ...(instructions !== undefined && instructions.trim().length > 0 ? { instructions } : {}),
  };
}

function mergeOrchestratorConfig(
  parentOrch: OrchestratorConfig,
  childOrch: OrchestratorConfig,
): OrchestratorConfig {
  const basePrompt =
    childOrch.basePrompt.trim().length > 0 ? childOrch.basePrompt : parentOrch.basePrompt;
  const handoff = mergeHandoffConfig(parentOrch.handoff, childOrch.handoff);

  return {
    provider: childOrch.provider,
    model: childOrch.model,
    basePrompt,
    ...(handoff ? { handoff } : {}),
  };
}

function toTeamMap(
  teamsOrMap: readonly GlobalTeam[] | ReadonlyMap<string, GlobalTeam>,
): ReadonlyMap<string, GlobalTeam> {
  if (teamsOrMap instanceof Map) return teamsOrMap;
  const map = new Map<string, GlobalTeam>();
  for (const team of teamsOrMap as readonly GlobalTeam[]) {
    map.set(team.id, team);
  }
  return map;
}

/**
 * Checks whether setting `teamId.extends = candidateParentId` would create a cycle
 * (including direct self-inheritance).
 */
export function wouldCreateInheritanceCycle(
  teamsOrMap: readonly GlobalTeam[] | ReadonlyMap<string, GlobalTeam>,
  teamId: string,
  candidateParentId: string,
): boolean {
  const trimmedTeamId = teamId.trim();
  const trimmedParentId = candidateParentId.trim();
  if (!trimmedParentId) return false;
  if (trimmedTeamId && trimmedTeamId === trimmedParentId) return true;

  const map = toTeamMap(teamsOrMap);
  const visited = new Set<string>(trimmedTeamId ? [trimmedTeamId] : []);
  let cursor: string | undefined = trimmedParentId;
  let steps = 0;

  while (cursor && steps <= MAX_INHERITANCE_DEPTH) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const parent = map.get(cursor);
    if (!parent) return false;
    cursor = parent.extends;
    steps += 1;
  }

  return steps > MAX_INHERITANCE_DEPTH;
}

/** Returns all teams that directly extend `teamId`. */
export function findDirectChildTeams(
  teams: readonly GlobalTeam[],
  teamId: string,
): GlobalTeam[] {
  return teams.filter((team) => team.extends === teamId);
}

/**
 * Resolves a GlobalTeam and its ancestor chain (root -> ... -> leaf) into a single
 * flattened GlobalTeam, tracking member origins and non-fatal warnings.
 */
export function resolveGlobalTeam(
  teamId: string,
  teamsOrMap: readonly GlobalTeam[] | ReadonlyMap<string, GlobalTeam>,
): ResolvedGlobalTeam {
  const map = toTeamMap(teamsOrMap);
  const leaf = map.get(teamId);
  if (!leaf) {
    throw new TeamInheritanceError(
      "missing_parent",
      `Global team "${teamId}" was not found`,
      [teamId],
    );
  }

  // Walk upward from leaf to root to collect lineage and detect cycles / missing parents.
  const reverseChain: GlobalTeam[] = [];
  const visited = new Set<string>();
  let current: GlobalTeam | undefined = leaf;

  while (current) {
    if (visited.has(current.id)) {
      const cycleChain = [...reverseChain.map((t) => t.id), current.id];
      throw new TeamInheritanceError(
        "cycle",
        `Circular global team inheritance detected: ${cycleChain.join(" -> ")}`,
        cycleChain,
      );
    }
    if (reverseChain.length >= MAX_INHERITANCE_DEPTH) {
      const depthChain = [...reverseChain.map((t) => t.id), current.id];
      throw new TeamInheritanceError(
        "max_depth",
        `Global team inheritance exceeds maximum depth of ${MAX_INHERITANCE_DEPTH}: ${depthChain.join(" -> ")}`,
        depthChain,
      );
    }

    visited.add(current.id);
    reverseChain.push(current);

    if (!current.extends) break;
    const parent = map.get(current.extends);
    if (!parent) {
      const missingChain = [...reverseChain.map((t) => t.id), current.extends];
      throw new TeamInheritanceError(
        "missing_parent",
        `Parent global team "${current.extends}" referenced by "${current.id}" was not found`,
        missingChain,
      );
    }
    current = parent;
  }

  // Order from root ancestor -> ... -> leaf
  const lineage = reverseChain.reverse();
  const inheritanceChain = lineage.map((t) => t.id);
  const warnings: string[] = [];

  const root = lineage[0];
  let resolvedOrchestrator: OrchestratorConfig = {
    ...root.orchestrator,
    ...(root.orchestrator.handoff ? { handoff: { ...root.orchestrator.handoff } } : {}),
  };

  let members: TeamMember[] = root.members.map((m) => ({ ...m }));
  const memberOrigins: Record<string, InheritedMemberOrigin> = {};
  for (const m of members) {
    memberOrigins[m.id] = {
      definedInTeamId: root.id,
      definedInTeamName: root.name,
      inherited: lineage.length > 1,
    };
  }

  // Warn if a root team specifies excludeMembers or overrideMembers without extending anything
  if (lineage.length === 1) {
    for (const excludedId of dedupeStrings(root.excludeMembers)) {
      warnings.push(
        `Team "${root.id}" specifies excludeMembers "${excludedId}" without extending a parent team`,
      );
    }
    for (const overrideId of Object.keys(root.overrideMembers ?? {})) {
      warnings.push(
        `Team "${root.id}" specifies overrideMembers "${overrideId}" without extending a parent team`,
      );
    }
  }

  // Fold each descendant layer onto the accumulated parent state
  for (let i = 1; i < lineage.length; i += 1) {
    const child = lineage[i];
    const isLeaf = i === lineage.length - 1;

    resolvedOrchestrator = mergeOrchestratorConfig(resolvedOrchestrator, child.orchestrator);

    const parentIds = new Set(members.map((m) => m.id));
    const excludeSet = new Set(dedupeStrings(child.excludeMembers));

    for (const excludedId of excludeSet) {
      if (!parentIds.has(excludedId)) {
        warnings.push(
          `Team "${child.id}" excludeMembers references unknown inherited member "${excludedId}"`,
        );
      }
    }

    const overrides = child.overrideMembers ?? {};
    for (const overrideId of Object.keys(overrides)) {
      if (!parentIds.has(overrideId)) {
        warnings.push(
          `Team "${child.id}" overrideMembers references unknown inherited member "${overrideId}"`,
        );
      } else if (excludeSet.has(overrideId)) {
        warnings.push(
          `Team "${child.id}" overrideMembers entry "${overrideId}" was ignored because the member is excluded`,
        );
      }
    }

    const nextMembers: TeamMember[] = [];
    const indexById = new Map<string, number>();

    for (const parentMember of members) {
      if (excludeSet.has(parentMember.id)) {
        delete memberOrigins[parentMember.id];
        continue;
      }

      const override = overrides[parentMember.id];
      if (override && hasEffectiveMemberOverride(override)) {
        const merged: TeamMember = {
          id: parentMember.id,
          role: override.role ?? parentMember.role,
          provider: override.provider ?? parentMember.provider,
          model: override.model ?? parentMember.model,
          prompt: mergeMemberPrompt(parentMember.prompt, override),
        };
        indexById.set(merged.id, nextMembers.length);
        nextMembers.push(merged);
        memberOrigins[merged.id] = {
          ...(memberOrigins[merged.id] ?? {
            definedInTeamId: root.id,
            definedInTeamName: root.name,
            inherited: true,
          }),
          inherited: true,
          overriddenInTeamId: child.id,
        };
      } else {
        indexById.set(parentMember.id, nextMembers.length);
        nextMembers.push(parentMember);
        if (memberOrigins[parentMember.id]) {
          memberOrigins[parentMember.id] = {
            ...memberOrigins[parentMember.id],
            inherited: true,
          };
        }
      }
    }

    for (const ownMember of child.members) {
      const existingIdx = indexById.get(ownMember.id);
      if (existingIdx !== undefined) {
        nextMembers[existingIdx] = { ...ownMember };
      } else {
        indexById.set(ownMember.id, nextMembers.length);
        nextMembers.push({ ...ownMember });
      }
      memberOrigins[ownMember.id] = {
        definedInTeamId: child.id,
        definedInTeamName: child.name,
        inherited: !isLeaf,
      };
    }

    members = nextMembers;
  }

  const flattenedTeam: GlobalTeam = {
    id: leaf.id,
    name: leaf.name,
    ...(leaf.description ? { description: leaf.description } : {}),
    ...(leaf.extends ? { extends: leaf.extends } : {}),
    orchestrator: resolvedOrchestrator,
    members,
  };

  return {
    team: flattenedTeam,
    inheritanceChain,
    memberOrigins,
    warnings,
  };
}
