import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  DashboardStreamMessageSchema,
  SessionDashboardSnapshotSchema,
} from "./dashboard";
import {
  EffectiveTeamSchema,
  GlobalTeamSchema,
  ProjectOverlaySchema,
  TeamIdSchema,
} from "./schema";
import { TOKEN_EFFICIENCY_MODES } from "./settings";

export const ProviderModelOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
});
export type ProviderModelOption = z.infer<typeof ProviderModelOptionSchema>;

export const ProviderCatalogEntrySchema = z.object({
  provider: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(["ready", "loading", "error", "unavailable"]),
  enabled: z.boolean(),
  models: z.array(ProviderModelOptionSchema),
});
export type ProviderCatalogEntry = z.infer<typeof ProviderCatalogEntrySchema>;

export const ProviderSelectionSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
});
export type ProviderSelection = z.infer<typeof ProviderSelectionSchema>;

export const WorkspaceAgentSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  updatedAt: z.string().optional(),
  handoffEnabled: z.boolean().nullable(),
  handoffGeneration: z.number().int().min(1),
  handoffFromAgentId: z.string().nullable(),
});
export type WorkspaceAgentSummary = z.infer<typeof WorkspaceAgentSummarySchema>;

export const PromptMetricsSchema = z.object({
  mode: z.enum(TOKEN_EFFICIENCY_MODES),
  chars: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  fullBaselineChars: z.number().int().nonnegative(),
  fullBaselineTokens: z.number().int().nonnegative(),
  savedTokens: z.number().int().nonnegative(),
  savedPercent: z.number().int().min(0).max(100),
});
export type PromptMetrics = z.infer<typeof PromptMetricsSchema>;

export const WorkspaceTeamStateSchema = z.object({
  workspaceId: z.string(),
  workspaceDir: z.string(),
  overlayPath: z.string(),
  overlay: ProjectOverlaySchema.nullable(),
  effectiveTeam: EffectiveTeamSchema.nullable(),
  promptMarkdown: z.string().nullable(),
  promptMetrics: PromptMetricsSchema.nullable().optional(),
  warnings: z.array(z.string()),
});
export type WorkspaceTeamState = z.infer<typeof WorkspaceTeamStateSchema>;

export const listProvidersRpc = defineRpc({
  name: "team-forge.providers.list",
  input: z.object({
    workspaceId: z.string().min(1).optional(),
  }),
  output: z.object({
    providers: z.array(ProviderCatalogEntrySchema),
    defaultSelection: ProviderSelectionSchema.nullable(),
  }),
});

export const listGlobalTeamsRpc = defineRpc({
  name: "team-forge.global-teams.list",
  input: z.object({}),
  output: z.object({
    teams: z.array(GlobalTeamSchema),
    warnings: z.array(z.string()),
    storageDir: z.string(),
  }),
});

export const getGlobalTeamRpc = defineRpc({
  name: "team-forge.global-teams.get",
  input: z.object({
    id: TeamIdSchema,
  }),
  output: z.object({
    team: GlobalTeamSchema.nullable(),
  }),
});

export const saveGlobalTeamRpc = defineRpc({
  name: "team-forge.global-teams.save",
  input: z.object({
    team: GlobalTeamSchema,
  }),
  output: z.object({
    team: GlobalTeamSchema,
  }),
});

export const deleteGlobalTeamRpc = defineRpc({
  name: "team-forge.global-teams.delete",
  input: z.object({
    id: TeamIdSchema,
  }),
  output: z.object({
    deleted: z.boolean(),
  }),
});

export const generateGlobalTeamRpc = defineRpc({
  name: "team-forge.global-teams.generate",
  input: z.object({
    prompt: z.string().trim().min(1),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    currentTeam: GlobalTeamSchema.optional(),
  }),
  output: z.object({
    team: GlobalTeamSchema,
    usedProvider: z.string(),
    usedModel: z.string(),
    summary: z.string(),
  }),
});

export const getWorkspaceTeamRpc = defineRpc({
  name: "team-forge.workspace.get",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: WorkspaceTeamStateSchema,
});

export const saveWorkspaceOverlayRpc = defineRpc({
  name: "team-forge.workspace.save-overlay",
  input: z.object({
    workspaceId: z.string().min(1),
    overlay: ProjectOverlaySchema,
  }),
  output: WorkspaceTeamStateSchema,
});

export const deleteWorkspaceOverlayRpc = defineRpc({
  name: "team-forge.workspace.delete-overlay",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: z.object({
    deleted: z.boolean(),
  }),
});

export const generateWorkspaceOverlayRpc = defineRpc({
  name: "team-forge.workspace.generate-overlay",
  input: z.object({
    workspaceId: z.string().min(1),
    prompt: z.string().trim().min(1),
    baseTeamId: TeamIdSchema.optional(),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    currentOverlay: ProjectOverlaySchema.optional(),
  }),
  output: z.object({
    overlay: ProjectOverlaySchema,
    usedProvider: z.string(),
    usedModel: z.string(),
    summary: z.string(),
  }),
});

export const listWorkspaceAgentsRpc = defineRpc({
  name: "team-forge.workspace.agents",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: z.object({
    agents: z.array(WorkspaceAgentSummarySchema),
  }),
});

export const handoffOrchestratorRpc = defineRpc({
  name: "team-forge.workspace.handoff",
  input: z.object({
    workspaceId: z.string().min(1),
    sourceAgentId: z.string().min(1).optional(),
    task: z.string().optional(),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    briefingMode: z.enum(["auto", "manual", "reset"]).optional(),
    customBriefing: z.string().optional(),
    archiveSource: z.boolean().optional(),
    archiveSubsessions: z.boolean().optional(),
  }),
  output: z.object({
    newAgentId: z.string(),
    sourceAgentId: z.string().nullable(),
    title: z.string(),
    provider: z.string(),
    model: z.string(),
    briefing: z.string(),
    generation: z.number().int().min(1),
    usedFallbackSummary: z.boolean(),
    briefingMode: z.enum(["auto", "manual", "reset"]),
    archivedSource: z.boolean(),
    archivedSubsessionsCount: z.number().int().nonnegative(),
  }),
});

export const getSessionDashboardRpc = defineRpc({
  name: "team-forge.dashboard.snapshot",
  input: z.object({
    workspaceId: z.string().min(1).optional(),
    includeClosed: z.boolean().optional(),
    includeBackground: z.boolean().optional(),
  }),
  output: SessionDashboardSnapshotSchema,
});

export const dashboardEventsSubscription = defineSubscription({
  name: "team-forge.dashboard.stream",
  input: z.object({
    workspaceId: z.string().min(1).optional(),
  }),
  event: DashboardStreamMessageSchema,
});

export const CleanupSubsessionCandidateSchema = z.object({
  id: z.string(),
  title: z.string(),
  workspaceId: z.string().nullable(),
  parentAgentId: z.string(),
  status: z.enum(["idle", "closed"]),
  lastActivityAt: z.string(),
  ageMs: z.number().nonnegative(),
});
export type CleanupSubsessionCandidate = z.infer<typeof CleanupSubsessionCandidateSchema>;

export const CleanupSubsessionsResultSchema = z.object({
  dryRun: z.boolean(),
  scannedCount: z.number().int().nonnegative(),
  candidateCount: z.number().int().nonnegative(),
  archivedCount: z.number().int().nonnegative(),
  archivedIds: z.array(z.string()),
  failedIds: z.array(z.string()),
  candidates: z.array(CleanupSubsessionCandidateSchema),
  ranAt: z.string(),
  autoEnabled: z.boolean(),
  lastAutoRunAt: z.string().nullable(),
  lastAutoArchivedCount: z.number().int().nonnegative(),
  nextAutoRunAt: z.string().nullable(),
});
export type CleanupSubsessionsResult = z.infer<typeof CleanupSubsessionsResultSchema>;

export const cleanupSubsessionsRpc = defineRpc({
  name: "team-forge.subsessions.cleanup",
  input: z.object({
    dryRun: z.boolean().optional(),
    workspaceId: z.string().min(1).optional(),
  }),
  output: CleanupSubsessionsResultSchema,
});
