import {
  hasEffectiveMemberOverride,
  mergeMemberPrompt,
} from "../shared/inheritance";
import type {
  EffectiveHandoff,
  EffectiveMember,
  EffectiveTeam,
  GlobalTeam,
  HandoffConfig,
  HandoffOverride,
  LoadedDomainFile,
  MemberOverride,
  ProjectOverlay,
  TeamMember,
} from "../shared/schema";

export interface MergeTeamOptions {
  /** Pre-read workspace files matching `overlay.domainContext.files`. */
  loadedFiles?: readonly LoadedDomainFile[];
  /** Extra warnings collected before merging (e.g., missing domain files). */
  warnings?: readonly string[];
  /** Ordered global team inheritance lineage (root -> ... -> leaf). */
  inheritanceChain?: readonly string[];
}

function applyMemberOverride(member: TeamMember, override: MemberOverride): EffectiveMember {
  return {
    id: member.id,
    role: override.role ?? member.role,
    provider: override.provider ?? member.provider,
    model: override.model ?? member.model,
    prompt: mergeMemberPrompt(member.prompt, override),
    source: hasEffectiveMemberOverride(override) ? "override" : "global",
  };
}

function hasHandoffOverride(override: HandoffOverride | undefined): boolean {
  if (!override) return false;
  return (
    override.enabled !== undefined ||
    override.preserveTeamRoster !== undefined ||
    override.defaultTargetProvider !== undefined ||
    override.defaultTargetModel !== undefined ||
    (override.instructions !== undefined && override.instructions.trim().length > 0)
  );
}

function resolveEffectiveHandoff(
  globalHandoff: HandoffConfig | undefined,
  overlayHandoff: HandoffOverride | undefined,
): EffectiveHandoff {
  const hasOverlay = hasHandoffOverride(overlayHandoff);
  const source: EffectiveHandoff["source"] = hasOverlay
    ? "override"
    : globalHandoff
      ? "global"
      : "default";

  const enabled = overlayHandoff?.enabled ?? globalHandoff?.enabled ?? false;
  const preserveTeamRoster =
    overlayHandoff?.preserveTeamRoster ?? globalHandoff?.preserveTeamRoster ?? true;
  const defaultTargetProvider =
    overlayHandoff?.defaultTargetProvider ?? globalHandoff?.defaultTargetProvider;
  const defaultTargetModel =
    overlayHandoff?.defaultTargetModel ?? globalHandoff?.defaultTargetModel;
  const rawInstructions = overlayHandoff?.instructions ?? globalHandoff?.instructions;
  const instructions =
    rawInstructions && rawInstructions.trim().length > 0 ? rawInstructions.trim() : undefined;

  return {
    enabled,
    preserveTeamRoster,
    ...(defaultTargetProvider ? { defaultTargetProvider } : {}),
    ...(defaultTargetModel ? { defaultTargetModel } : {}),
    ...(instructions ? { instructions } : {}),
    source,
  };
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

/**
 * Pure merge engine: combines a GlobalTeam base template with an optional ProjectOverlay
 * and pre-loaded domain context files into an EffectiveTeam.
 */
export function mergeTeam(
  globalTeam: GlobalTeam,
  overlay?: ProjectOverlay | null,
  options?: MergeTeamOptions,
): EffectiveTeam {
  const warnings: string[] = [...(options?.warnings ?? [])];

  const inheritanceChain =
    options?.inheritanceChain && options.inheritanceChain.length > 0
      ? [...options.inheritanceChain]
      : [globalTeam.id];

  if (!overlay) {
    return {
      globalTeamId: globalTeam.id,
      globalTeamName: globalTeam.name,
      inheritanceChain,
      orchestrator: { ...globalTeam.orchestrator },
      handoff: resolveEffectiveHandoff(globalTeam.orchestrator.handoff, undefined),
      members: globalTeam.members.map((member) => ({
        ...member,
        source: "global",
      })),
      excludedMemberIds: [],
      domainContext: {
        files: [],
        rules: [],
        loadedFiles: (options?.loadedFiles ?? []).map((f) => ({ ...f })),
      },
      warnings,
    };
  }

  if (overlay.extends !== globalTeam.id) {
    throw new Error(
      `ProjectOverlay extends "${overlay.extends}", which does not match GlobalTeam "${globalTeam.id}"`,
    );
  }

  const globalMemberIds = new Set(globalTeam.members.map((m) => m.id));
  const excludeSet = new Set(dedupeStrings(overlay.excludeMembers));
  const excludedMemberIds: string[] = [];

  for (const excludedId of excludeSet) {
    if (globalMemberIds.has(excludedId)) {
      excludedMemberIds.push(excludedId);
    } else {
      warnings.push(`excludeMembers references unknown global member "${excludedId}"`);
    }
  }

  const overrides = overlay.overrideMembers ?? {};
  for (const overrideId of Object.keys(overrides)) {
    if (!globalMemberIds.has(overrideId)) {
      warnings.push(`overrideMembers references unknown global member "${overrideId}"`);
    } else if (excludeSet.has(overrideId)) {
      warnings.push(`overrideMembers entry "${overrideId}" was ignored because the member is excluded`);
    }
  }

  const effectiveMembers: EffectiveMember[] = [];
  const memberIndexById = new Map<string, number>();

  for (const member of globalTeam.members) {
    if (excludeSet.has(member.id)) continue;

    const override = overrides[member.id];
    const effective = override
      ? applyMemberOverride(member, override)
      : { ...member, source: "global" as const };

    memberIndexById.set(effective.id, effectiveMembers.length);
    effectiveMembers.push(effective);
  }

  for (const localMember of overlay.addMembers ?? []) {
    const effectiveLocal: EffectiveMember = {
      ...localMember,
      source: "local",
    };

    const existingIndex = memberIndexById.get(localMember.id);
    if (existingIndex !== undefined) {
      warnings.push(
        `addMembers entry "${localMember.id}" replaced an existing member with the same ID`,
      );
      effectiveMembers[existingIndex] = effectiveLocal;
    } else {
      memberIndexById.set(localMember.id, effectiveMembers.length);
      effectiveMembers.push(effectiveLocal);
    }
  }

  const rawSummary = overlay.domainContext?.summary?.trim();
  const files = dedupeStrings(overlay.domainContext?.files);
  const rules = dedupeStrings(overlay.domainContext?.rules);

  const loadedFiles = (options?.loadedFiles ?? []).map((f) => ({ ...f }));

  return {
    globalTeamId: globalTeam.id,
    globalTeamName: globalTeam.name,
    inheritanceChain,
    orchestrator: { ...globalTeam.orchestrator },
    handoff: resolveEffectiveHandoff(globalTeam.orchestrator.handoff, overlay.handoff),
    members: effectiveMembers,
    excludedMemberIds,
    domainContext: {
      ...(rawSummary ? { summary: rawSummary } : {}),
      files,
      rules,
      loadedFiles,
    },
    warnings,
  };
}
