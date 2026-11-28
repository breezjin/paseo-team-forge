import { z } from "zod";

export const TEAM_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const WORKSPACE_METADATA_KEYS = {
  selectedTeamId: "teamForge.selectedTeamId",
  initialTeamApplied: "teamForge.initialTeamApplied",
} as const;

export const TeamIdSchema = z
  .string()
  .trim()
  .min(1, "ID must not be empty")
  .regex(TEAM_ID_PATTERN, "ID may only contain letters, numbers, '.', '_', and '-'");

export const HandoffConfigSchema = z.object({
  enabled: z.boolean(),
  preserveTeamRoster: z.boolean().optional(),
  defaultTargetProvider: z.string().trim().min(1).optional(),
  defaultTargetModel: z.string().trim().min(1).optional(),
  instructions: z.string().optional(),
});

export const HandoffOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  preserveTeamRoster: z.boolean().optional(),
  defaultTargetProvider: z.string().trim().min(1).optional(),
  defaultTargetModel: z.string().trim().min(1).optional(),
  instructions: z.string().optional(),
});

export const EffectiveHandoffSchema = z.object({
  enabled: z.boolean(),
  preserveTeamRoster: z.boolean(),
  defaultTargetProvider: z.string().trim().min(1).optional(),
  defaultTargetModel: z.string().trim().min(1).optional(),
  instructions: z.string().optional(),
  source: z.enum(["default", "global", "override"]),
});

export const OrchestratorConfigSchema = z.object({
  provider: z.string().trim().min(1, "Orchestrator provider is required"),
  model: z.string().trim().min(1, "Orchestrator model is required"),
  basePrompt: z.string(),
  handoff: HandoffConfigSchema.optional(),
});

export const TeamMemberSchema = z.object({
  id: TeamIdSchema,
  role: z.string().trim().min(1, "Member role is required"),
  provider: z.string().trim().min(1, "Member provider is required"),
  model: z.string().trim().min(1, "Member model is required"),
  prompt: z.string(),
});

export const MemberOverrideSchema = z.object({
  role: z.string().trim().min(1).optional(),
  provider: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  appendPrompt: z.string().optional(),
  replacePrompt: z.string().optional(),
});

export const GlobalTeamSchema = z
  .object({
    id: TeamIdSchema,
    name: z.string().trim().min(1, "Team name is required"),
    description: z.string().optional(),
    extends: TeamIdSchema.optional(),
    orchestrator: OrchestratorConfigSchema,
    members: z.array(TeamMemberSchema),
    excludeMembers: z.array(TeamIdSchema).optional(),
    overrideMembers: z.record(z.string(), MemberOverrideSchema).optional(),
  })
  .superRefine((team, ctx) => {
    if (team.extends && team.extends === team.id) {
      ctx.addIssue({
        code: "custom",
        path: ["extends"],
        message: `Team "${team.id}" cannot extend itself`,
      });
    }

    const seen = new Set<string>();
    for (let i = 0; i < team.members.length; i += 1) {
      const id = team.members[i].id;
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["members", i, "id"],
          message: `Duplicate member ID "${id}"`,
        });
      }
      seen.add(id);
    }
  });

export const DomainContextSchema = z.object({
  summary: z.string().optional(),
  files: z.array(z.string().trim().min(1)).optional(),
  rules: z.array(z.string().trim().min(1)).optional(),
});

export const ProjectOverlaySchema = z.object({
  extends: TeamIdSchema,
  domainContext: DomainContextSchema.optional(),
  handoff: HandoffOverrideSchema.optional(),
  addMembers: z.array(TeamMemberSchema).optional(),
  overrideMembers: z.record(z.string(), MemberOverrideSchema).optional(),
  excludeMembers: z.array(TeamIdSchema).optional(),
});

export const MemberSourceSchema = z.enum(["global", "override", "local"]);

export const EffectiveMemberSchema = TeamMemberSchema.extend({
  source: MemberSourceSchema,
});

export const LoadedDomainFileSchema = z.object({
  path: z.string(),
  content: z.string(),
  truncated: z.boolean().optional(),
});

export const EffectiveDomainContextSchema = z.object({
  summary: z.string().optional(),
  files: z.array(z.string()),
  rules: z.array(z.string()),
  loadedFiles: z.array(LoadedDomainFileSchema),
});

export const EffectiveTeamSchema = z.object({
  globalTeamId: TeamIdSchema,
  globalTeamName: z.string().min(1),
  inheritanceChain: z.array(TeamIdSchema).optional(),
  orchestrator: OrchestratorConfigSchema,
  handoff: EffectiveHandoffSchema,
  members: z.array(EffectiveMemberSchema),
  excludedMemberIds: z.array(z.string()),
  domainContext: EffectiveDomainContextSchema,
  warnings: z.array(z.string()),
});

export type HandoffConfig = z.infer<typeof HandoffConfigSchema>;
export type HandoffOverride = z.infer<typeof HandoffOverrideSchema>;
export type EffectiveHandoff = z.infer<typeof EffectiveHandoffSchema>;
export type OrchestratorConfig = z.infer<typeof OrchestratorConfigSchema>;
export type TeamMember = z.infer<typeof TeamMemberSchema>;
export type GlobalTeam = z.infer<typeof GlobalTeamSchema>;
export type DomainContext = z.infer<typeof DomainContextSchema>;
export type MemberOverride = z.infer<typeof MemberOverrideSchema>;
export type ProjectOverlay = z.infer<typeof ProjectOverlaySchema>;
export type MemberSource = z.infer<typeof MemberSourceSchema>;
export type EffectiveMember = z.infer<typeof EffectiveMemberSchema>;
export type LoadedDomainFile = z.infer<typeof LoadedDomainFileSchema>;
export type EffectiveDomainContext = z.infer<typeof EffectiveDomainContextSchema>;
export type EffectiveTeam = z.infer<typeof EffectiveTeamSchema>;
