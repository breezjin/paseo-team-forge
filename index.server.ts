import path from "node:path";
import type { PaseoApi } from "./server/paseo-types";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  cleanupSubsessionsRpc,
  dashboardEventsSubscription,
  deleteGlobalTeamRpc,
  deleteWorkspaceOverlayRpc,
  generateGlobalTeamRpc,
  generateWorkspaceOverlayRpc,
  getGlobalTeamRpc,
  getSessionDashboardRpc,
  getWorkspaceTeamRpc,
  handoffOrchestratorRpc,
  listGlobalTeamsRpc,
  listProvidersRpc,
  listWorkspaceAgentsRpc,
  saveGlobalTeamRpc,
  saveWorkspaceOverlayRpc,
} from "./shared/rpc";
import {
  createHandoffAgentTool,
  executeOrchestratorHandoff,
  HANDOFF_METADATA_KEYS,
  listWorkspaceOrchestratorAgents,
  resolveHandoffEnabledForAgent,
} from "./server/handoff";
import {
  buildHandoffProtocolMarkdown,
  buildSubagentPrompt,
} from "./server/prompt-builder";
import { matchAgentToRosterMember } from "./shared/dashboard";
import {
  buildDefaultGlobalTeamFromCatalog,
  fetchProviderCatalog,
} from "./server/providers";
import { TeamForgeSessionTracker } from "./server/session-tracker";
import { SubsessionAutoCleaner } from "./server/subsession-cleanup";
import {
  applySelectedTeamOverlay,
  deleteGlobalTeam,
  deleteProjectOverlay,
  ensureSeededGlobalTeams,
  getDefaultGlobalTeamsDir,
  getGlobalTeam,
  listGlobalTeams,
  resolveWorkspaceTeam,
  saveGlobalTeam,
  saveProjectOverlay,
} from "./server/store";
import { WORKSPACE_METADATA_KEYS } from "./shared/schema";
import {
  generateGlobalTeamFromPrompt,
  generateWorkspaceOverlayFromPrompt,
} from "./server/team-generator";
import {
  resolveAutoCleanupSettings,
  resolvePromptLocale,
  resolveSubsessionFinishedTtlMs,
  resolveTokenEfficiencySettings,
  teamForgeSettings,
  type ResolvedAutoCleanupSettings,
  type ResolvedTokenEfficiencySettings,
  type SupportedLocale,
} from "./shared/settings";

async function resolveWorkspaceDirectory(
  workspaceId: string,
  { paseo }: PluginHandlerContext,
): Promise<string> {
  const handle = paseo.workspaces.ref(workspaceId);
  const current = handle.current() ?? (await handle.refresh());
  const directory = current?.workspaceDirectory ?? handle.directory;

  if (!directory) {
    throw new Error(`Workspace "${workspaceId}" not found or has no directory`);
  }

  return directory;
}

export default function contribute(server: PluginServerContext) {
  let catalogSeedPromise: Promise<boolean> | null = null;
  const appliedWorkspaceIds = new Set<string>();
  const inFlightWorkspaceTeamApplications = new Map<string, Promise<void>>();
  const preferences = server.registerSettings(teamForgeSettings);
  const sessionTracker = new TeamForgeSessionTracker();

  const markWorkspaceInitialTeamApplied = (
    workspaceId: string | null | undefined,
    paseo?: PaseoApi,
  ) => {
    if (!workspaceId) return;
    appliedWorkspaceIds.add(workspaceId);
    if (paseo) {
      void paseo.workspaces
        .ref(workspaceId)
        .setMetadata({ [WORKSPACE_METADATA_KEYS.initialTeamApplied]: true })
        .catch(() => {});
    }
  };

  const readSelectedTeamIdFromMetadata = (
    metadata: Record<string, unknown> | null | undefined,
  ): string | null => {
    if (!metadata) return null;
    if (metadata[WORKSPACE_METADATA_KEYS.initialTeamApplied] === true) {
      return null;
    }
    const raw = metadata[WORKSPACE_METADATA_KEYS.selectedTeamId];
    return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  };

  const resolveHostFallbackLocale = (): string | undefined => {
    const envCandidates = [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG];
    for (const raw of envCandidates) {
      if (!raw || typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed || /^(c|posix)(\.|$)/i.test(trimmed)) continue;
      return trimmed.split(".")[0];
    }
    try {
      const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
      if (intlLocale && intlLocale.trim().length > 0) {
        return intlLocale.trim();
      }
    } catch {
      // Ignore Intl errors on stripped runtimes
    }
    return undefined;
  };

  const readPreferredPromptLocale = async (): Promise<SupportedLocale> => {
    const fallbackLocale = resolveHostFallbackLocale();
    try {
      const state = await preferences.read();
      if (state.status === "ready") {
        return resolvePromptLocale(state.values, fallbackLocale);
      }
    } catch {
      // Fallback to host locale or English if settings are not yet ready
    }
    return resolvePromptLocale(undefined, fallbackLocale);
  };

  const readSubsessionFinishedTtlMs = async (): Promise<number> => {
    try {
      const state = await preferences.read();
      if (state.status === "ready") {
        return resolveSubsessionFinishedTtlMs(state.values);
      }
    } catch {
      // Fallback to default TTL if settings are not yet ready
    }
    return resolveSubsessionFinishedTtlMs(null);
  };

  const readAutoCleanupSettings = async (): Promise<ResolvedAutoCleanupSettings> => {
    try {
      const state = await preferences.read();
      if (state.status === "ready") {
        return resolveAutoCleanupSettings(state.values);
      }
    } catch {
      // Fallback to safe disabled defaults if settings are unreadable
    }
    return resolveAutoCleanupSettings(null);
  };

  const readTokenEfficiencySettings = async (): Promise<ResolvedTokenEfficiencySettings> => {
    try {
      const state = await preferences.read();
      if (state.status === "ready") {
        return resolveTokenEfficiencySettings(state.values);
      }
    } catch {
      // Fallback to balanced zero-loss defaults if settings are unreadable
    }
    return resolveTokenEfficiencySettings(null);
  };

  const subsessionCleaner = new SubsessionAutoCleaner({
    readConfig: readAutoCleanupSettings,
    getKnownParentId: (agentId) => sessionTracker.getKnownParentAgentId(agentId),
    onArchived: () => {
      sessionTracker.notifyRefresh(null);
    },
  });

  const reportAutoCleanupError = (error: unknown) => {
    console.warn(
      "[team-forge] Periodic subsession auto-cleanup tick failed:",
      error instanceof Error ? error.message : String(error),
    );
  };

  let lastKnownAutoCleanupEnabled = false;
  const stopPreferencesSubscription = preferences.subscribe((state) => {
    const enabled = state.status === "ready" && state.values.autoCleanupSubsessions === true;
    const turnedOn = enabled && !lastKnownAutoCleanupEnabled;
    lastKnownAutoCleanupEnabled = enabled;
    if (turnedOn) {
      void subsessionCleaner.tick().catch(reportAutoCleanupError);
    }
  });

  // Ensure storage dir exists immediately on startup (fallback seed if empty).
  const initialSeedReady = ensureSeededGlobalTeams().catch((error) => {
    console.error("[team-forge] Failed to initialize global teams storage:", error);
    return false;
  });

  // When a live Paseo client is available, seed/upgrade the default template using live Paseo providers.
  const ensureCatalogSeeded = (paseo: PaseoApi): Promise<boolean> => {
    if (!catalogSeedPromise) {
      catalogSeedPromise = (async () => {
        await initialSeedReady;
        try {
          const catalog = await fetchProviderCatalog(paseo);
          if (catalog.providers.length > 0) {
            const dynamicDefault = buildDefaultGlobalTeamFromCatalog(catalog);
            return await ensureSeededGlobalTeams(undefined, dynamicDefault, {
              upgradeStaticDefault: true,
            });
          }
        } catch (error) {
          console.warn("[team-forge] Could not seed default team from live providers:", error);
        }
        return false;
      })();
    }
    return catalogSeedPromise;
  };

  // Applies a team selected on the New workspace screen once per workspace, deduplicated across
  // workspace.create.after, agent.create.before, agent.open.before, and getWorkspaceTeamRpc.
  const ensureInitialWorkspaceTeamApplied = async (options: {
    workspaceId: string | null | undefined;
    workspaceDir: string;
    metadata?: Record<string, unknown> | null;
    paseo: PaseoApi;
  }): Promise<void> => {
    const { workspaceId, workspaceDir, paseo } = options;
    if (workspaceId && appliedWorkspaceIds.has(workspaceId)) {
      return;
    }

    const dedupeKey = workspaceId ?? path.resolve(workspaceDir);
    const existingTask = inFlightWorkspaceTeamApplications.get(dedupeKey);
    if (existingTask) {
      await existingTask;
      return;
    }

    const task = (async () => {
      await ensureCatalogSeeded(paseo);

      let metadata = options.metadata;
      let metadataReadable = options.metadata !== undefined;
      if (metadata === undefined && workspaceId) {
        try {
          const handle = paseo.workspaces.ref(workspaceId);
          const ws = handle.current() ?? (await handle.refresh());
          if (ws) {
            metadata = ws.metadata ?? null;
            metadataReadable = true;
          } else if (handle.metadata) {
            metadata = handle.metadata;
            metadataReadable = true;
          }
        } catch {
          metadataReadable = false;
        }
      }

      const selectedTeamId = readSelectedTeamIdFromMetadata(metadata);
      if (!selectedTeamId) {
        if (workspaceId && metadataReadable) {
          appliedWorkspaceIds.add(workspaceId);
        }
        return;
      }

      try {
        const result = await applySelectedTeamOverlay(workspaceDir, selectedTeamId);
        if (result.reason === "team_not_found" || result.reason === "invalid_team_id") {
          console.warn(
            `[team-forge] Selected New Workspace team "${selectedTeamId}" could not be applied to "${workspaceDir}" (${result.reason})`,
          );
        }
        markWorkspaceInitialTeamApplied(workspaceId, paseo);
      } catch (error) {
        console.error(
          `[team-forge] Failed to apply selected team "${selectedTeamId}" to "${workspaceDir}":`,
          error,
        );
      }
    })();

    inFlightWorkspaceTeamApplications.set(dedupeKey, task);
    try {
      await task;
    } finally {
      inFlightWorkspaceTeamApplications.delete(dedupeKey);
    }
  };

  server.handle(listProvidersRpc, async ({ workspaceId }, context) => {
    await ensureCatalogSeeded(context.paseo);
    let cwd: string | undefined;
    if (workspaceId) {
      try {
        cwd = await resolveWorkspaceDirectory(workspaceId, context);
      } catch {
        cwd = undefined;
      }
    }
    return fetchProviderCatalog(context.paseo, cwd);
  });

  server.handle(listGlobalTeamsRpc, async (_input, context) => {
    await ensureCatalogSeeded(context.paseo);
    return listGlobalTeams();
  });

  server.handle(getGlobalTeamRpc, async ({ id }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const team = await getGlobalTeam(id);
    return { team };
  });

  server.handle(saveGlobalTeamRpc, async ({ team }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const saved = await saveGlobalTeam(team);
    return { team: saved };
  });

  server.handle(deleteGlobalTeamRpc, async ({ id }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const deleted = await deleteGlobalTeam(id);
    return { deleted };
  });

  server.handle(generateGlobalTeamRpc, async ({ prompt, provider, model, currentTeam }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const [catalog, { teams: existingTeams }, preferredLanguage] = await Promise.all([
      fetchProviderCatalog(context.paseo),
      listGlobalTeams(),
      readPreferredPromptLocale(),
    ]);
    return generateGlobalTeamFromPrompt({
      paseo: context.paseo,
      catalog,
      existingTeams,
      prompt,
      provider,
      model,
      currentTeam,
      cwd: getDefaultGlobalTeamsDir(),
      preferredLanguage,
    });
  });

  server.handle(getWorkspaceTeamRpc, async ({ workspaceId }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const [workspaceDir, preferredLanguage, tokenEfficiency] = await Promise.all([
      resolveWorkspaceDirectory(workspaceId, context),
      readPreferredPromptLocale(),
      readTokenEfficiencySettings(),
    ]);
    await ensureInitialWorkspaceTeamApplied({
      workspaceId,
      workspaceDir,
      paseo: context.paseo,
    });
    const resolved = await resolveWorkspaceTeam(workspaceDir, undefined, {
      preferredLanguage,
      tokenEfficiency,
    });
    return {
      workspaceId,
      workspaceDir: resolved.workspaceDir,
      overlayPath: resolved.overlayPath,
      overlay: resolved.overlay,
      effectiveTeam: resolved.effectiveTeam,
      promptMarkdown: resolved.promptMarkdown,
      promptMetrics: resolved.promptMetrics,
      warnings: resolved.warnings,
    };
  });

  server.handle(saveWorkspaceOverlayRpc, async ({ workspaceId, overlay }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const [workspaceDir, preferredLanguage, tokenEfficiency] = await Promise.all([
      resolveWorkspaceDirectory(workspaceId, context),
      readPreferredPromptLocale(),
      readTokenEfficiencySettings(),
    ]);
    markWorkspaceInitialTeamApplied(workspaceId, context.paseo);
    await saveProjectOverlay(workspaceDir, overlay);
    sessionTracker.notifyRefresh(workspaceId);
    const resolved = await resolveWorkspaceTeam(workspaceDir, undefined, {
      preferredLanguage,
      tokenEfficiency,
    });
    return {
      workspaceId,
      workspaceDir: resolved.workspaceDir,
      overlayPath: resolved.overlayPath,
      overlay: resolved.overlay,
      effectiveTeam: resolved.effectiveTeam,
      promptMarkdown: resolved.promptMarkdown,
      promptMetrics: resolved.promptMetrics,
      warnings: resolved.warnings,
    };
  });

  server.handle(deleteWorkspaceOverlayRpc, async ({ workspaceId }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const workspaceDir = await resolveWorkspaceDirectory(workspaceId, context);
    markWorkspaceInitialTeamApplied(workspaceId, context.paseo);
    const deleted = await deleteProjectOverlay(workspaceDir);
    sessionTracker.notifyRefresh(workspaceId);
    return { deleted };
  });

  server.handle(
    generateWorkspaceOverlayRpc,
    async ({ workspaceId, prompt, baseTeamId, provider, model, currentOverlay }, context) => {
      await ensureCatalogSeeded(context.paseo);
      const workspaceDir = await resolveWorkspaceDirectory(workspaceId, context);
      const [catalog, { teams: globalTeams }, preferredLanguage] = await Promise.all([
        fetchProviderCatalog(context.paseo, workspaceDir),
        listGlobalTeams(),
        readPreferredPromptLocale(),
      ]);

      return generateWorkspaceOverlayFromPrompt({
        paseo: context.paseo,
        catalog,
        workspaceId,
        workspaceDir,
        globalTeams,
        prompt,
        baseTeamId,
        provider,
        model,
        currentOverlay,
        preferredLanguage,
      });
    },
  );

  server.handle(listWorkspaceAgentsRpc, async ({ workspaceId }, context) => {
    await ensureCatalogSeeded(context.paseo);
    const workspaceDir = await resolveWorkspaceDirectory(workspaceId, context);
    const agents = await listWorkspaceOrchestratorAgents(context.paseo, workspaceId, workspaceDir);
    return { agents };
  });

  server.handle(
    handoffOrchestratorRpc,
    async (
      {
        workspaceId,
        sourceAgentId,
        task,
        provider,
        model,
        briefingMode,
        customBriefing,
        archiveSource,
        archiveSubsessions,
      },
      context,
    ) => {
      subsessionCleaner.attach(context.paseo);
      await ensureCatalogSeeded(context.paseo);
      const [workspaceDir, preferredLanguage, tokenEfficiency] = await Promise.all([
        resolveWorkspaceDirectory(workspaceId, context),
        readPreferredPromptLocale(),
        readTokenEfficiencySettings(),
      ]);
      const resolved = await resolveWorkspaceTeam(workspaceDir, undefined, {
        preferredLanguage,
        tokenEfficiency,
      });

      const result = await executeOrchestratorHandoff({
        paseo: context.paseo,
        workspaceId,
        workspaceDir,
        sourceAgentId,
        effectiveTeam: resolved.effectiveTeam,
        task,
        provider,
        model,
        briefingMode,
        customBriefing,
        archiveSource,
        archiveSubsessions,
        preferredLanguage,
        getKnownParentId: (id) => sessionTracker.getKnownParentAgentId(id),
      });

      if (result.sourceAgentId) {
        sessionTracker.onHandoffExecuted({
          workspaceId,
          sourceAgentId: result.sourceAgentId,
          newAgentId: result.newAgentId,
          title: result.title,
          provider: result.provider,
          model: result.model,
          generation: result.generation,
          teamId: resolved.effectiveTeam?.globalTeamId ?? null,
          teamName: resolved.effectiveTeam?.globalTeamName ?? null,
        });
      }

      if (result.archivedSource || result.archivedSubsessionsCount > 0 || !result.sourceAgentId) {
        sessionTracker.notifyRefresh(workspaceId);
      }

      return result;
    },
  );

  server.handle(
    getSessionDashboardRpc,
    async ({ workspaceId, includeClosed, includeBackground }, context) => {
      subsessionCleaner.attach(context.paseo);
      await ensureCatalogSeeded(context.paseo);
      const subsessionFinishedTtlMs = await readSubsessionFinishedTtlMs();
      return sessionTracker.buildSnapshot({
        paseo: context.paseo,
        workspaceId,
        includeClosed,
        includeBackground,
        subsessionFinishedTtlMs,
      });
    },
  );

  server.handle(
    cleanupSubsessionsRpc,
    async ({ dryRun, workspaceId }, context) => {
      return subsessionCleaner.run({
        paseo: context.paseo,
        dryRun: dryRun === true,
        workspaceId,
        trigger: "manual",
      });
    },
  );

  // Live event stream for the visual Team Forge Session Dashboard.
  // Must stay synchronous (returning void) so Paseo keeps the subscription open until signal aborts.
  server.handle(dashboardEventsSubscription, ({ workspaceId }, { paseo, push, signal }) => {
    subsessionCleaner.attach(paseo);
    if (signal.aborted) return;
    const unsubscribe = sessionTracker.subscribe(workspaceId, (message) => {
      if (signal.aborted) return;
      void push(message).catch(() => {});
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
  });

  // Materialize a Team Forge template chosen on Paseo's New workspace screen into .paseo/team-forge.json.
  server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
    await ensureInitialWorkspaceTeamApplied({
      workspaceId: workspace.id,
      workspaceDir: workspace.cwd,
      metadata: workspace.metadata,
      paseo,
    });
  });

  // Attach Team Forge metadata when a new agent is created in a configured workspace.
  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    if (request.metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) {
      return;
    }

    try {
      await initialSeedReady;
      const cwd = request.config.cwd;
      if (!cwd) return;

      await ensureInitialWorkspaceTeamApplied({
        workspaceId: request.workspaceId,
        workspaceDir: cwd,
        paseo,
      });

      const resolved = await resolveWorkspaceTeam(cwd);
      if (!resolved.effectiveTeam) return;

      const shouldEnableHandoff =
        typeof request.metadata?.[HANDOFF_METADATA_KEYS.enabled] !== "boolean" &&
        resolved.effectiveTeam.handoff.enabled;

      return {
        ...request,
        metadata: {
          ...(request.metadata ?? {}),
          "teamForge.teamId": resolved.effectiveTeam.globalTeamId,
          "teamForge.teamName": resolved.effectiveTeam.globalTeamName,
          "teamForge.memberCount": resolved.effectiveTeam.members.length,
          ...(shouldEnableHandoff ? { [HANDOFF_METADATA_KEYS.enabled]: true } : {}),
        },
      };
    } catch (error) {
      console.error("[team-forge] agent.create.before failed:", error);
      return;
    }
  });

  // Inject the merged orchestrator prompt (for root orchestrators) or scoped specialist context (for subagents).
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background || request.purpose !== "interactive") {
      return;
    }
    if (request.metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) {
      return;
    }

    try {
      await initialSeedReady;
      await ensureInitialWorkspaceTeamApplied({
        workspaceId: request.workspaceId,
        workspaceDir: request.cwd,
        paseo,
      });
      const [preferredLanguage, tokenEfficiency] = await Promise.all([
        readPreferredPromptLocale(),
        readTokenEfficiencySettings(),
      ]);
      const resolved = await resolveWorkspaceTeam(request.cwd, undefined, {
        preferredLanguage,
        tokenEfficiency,
      });
      const disablePromptInjection =
        request.metadata?.[HANDOFF_METADATA_KEYS.disablePromptInjection] === true;

      const rawParentId =
        request.labels?.["paseo.parent-agent-id"] ??
        request.labels?.["parentAgentId"] ??
        (typeof request.metadata?.["paseo.parent-agent-id"] === "string"
          ? request.metadata["paseo.parent-agent-id"]
          : undefined) ??
        sessionTracker.getKnownParentAgentId(request.agentId) ??
        undefined;
      const handoffFrom = request.metadata?.[HANDOFF_METADATA_KEYS.fromAgentId];
      const isLegacyHandoffContinuation =
        typeof handoffFrom === "string" && handoffFrom.trim().length > 0;
      const isSubagentSession =
        typeof rawParentId === "string" &&
        rawParentId.trim().length > 0 &&
        !isLegacyHandoffContinuation;

      if (isSubagentSession) {
        if (disablePromptInjection || !resolved.effectiveTeam) {
          return;
        }
        const slashIdx = request.provider.indexOf("/");
        const providerPart = slashIdx === -1 ? request.provider : request.provider.slice(0, slashIdx);
        const rawSnapshotModel = (
          paseo.agents.ref(request.agentId).current() as { model?: unknown } | null
        )?.model;
        const snapshotModel =
          typeof rawSnapshotModel === "string" && rawSnapshotModel.trim().length > 0
            ? rawSnapshotModel.trim()
            : undefined;
        const modelPart =
          (slashIdx === -1 ? undefined : request.provider.slice(slashIdx + 1)) ??
          snapshotModel ??
          sessionTracker.getKnownModel(request.agentId) ??
          undefined;
        const explicitMemberId =
          typeof request.metadata?.["teamForge.memberId"] === "string"
            ? request.metadata["teamForge.memberId"]
            : undefined;
        const matched = matchAgentToRosterMember({
          title: request.title ?? "",
          provider: providerPart,
          model: modelPart,
          explicitMemberId,
          members: resolved.effectiveTeam.members,
        });
        const matchedMember = matched
          ? (resolved.effectiveTeam.members.find((m) => m.id === matched.id) ?? null)
          : null;
        const subagentPrompt = buildSubagentPrompt(resolved.effectiveTeam, matchedMember, {
          preferredLanguage,
          tokenEfficiency,
        });
        if (!subagentPrompt) {
          return;
        }
        return {
          ...request,
          appendSystemPrompt: [...(request.appendSystemPrompt ?? []), subagentPrompt],
        };
      }

      const handoffEnabled = resolveHandoffEnabledForAgent(
        request.metadata,
        resolved.effectiveTeam,
      );

      const promptAdditions: string[] = [];
      let teamPromptIncludedHandoff = false;

      if (!disablePromptInjection && resolved.promptMarkdown) {
        promptAdditions.push(resolved.promptMarkdown);
        teamPromptIncludedHandoff = resolved.effectiveTeam?.handoff.enabled === true;
      } else if (!disablePromptInjection && resolved.warnings.length > 0) {
        console.warn(
          `[team-forge] Skipped prompt injection for "${request.cwd}": ${resolved.warnings.join("; ")}`,
        );
      }

      if (handoffEnabled && !teamPromptIncludedHandoff) {
        const handoffConfig = resolved.effectiveTeam?.handoff ?? {
          preserveTeamRoster: true,
        };
        promptAdditions.push(
          buildHandoffProtocolMarkdown(handoffConfig, resolved.effectiveTeam?.orchestrator),
        );
      }

      const nextTools = [...(request.tools ?? [])];
      if (handoffEnabled) {
        nextTools.push(
          createHandoffAgentTool({
            effectiveTeam: resolved.effectiveTeam,
            sourceMetadata: request.metadata,
            onHandoffComplete: (handoffResult) => {
              sessionTracker.onHandoffExecuted(handoffResult);
            },
          }),
        );
      }

      if (promptAdditions.length === 0 && !handoffEnabled) {
        return;
      }

      return {
        ...request,
        ...(promptAdditions.length > 0
          ? {
              appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...promptAdditions],
            }
          : {}),
        ...(handoffEnabled ? { tools: nextTools } : {}),
      };
    } catch (error) {
      console.error("[team-forge] agent.open.before failed:", error);
      return;
    }
  });

  // Live session telemetry hooks for the Team Forge Session Dashboard
  server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onAgentCreated(agent);
  });

  server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onTurnBefore(agent);
  });

  server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onTurnAfter(agent, outcome);
  });

  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onPermissionBefore(agent, request);
  });

  server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onPermissionAfter(agent, requestId, resolution);
  });

  server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onAgentClosed(agent);
  });

  server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    subsessionCleaner.attach(paseo);
    sessionTracker.onAgentArchived(agent);
  });

  // Lightweight 60s check for opt-in periodic archiving of stale inactive subsessions.
  // Performs zero daemon calls when disabled or before the configured interval has elapsed.
  const autoCleanupTimer = setInterval(() => {
    void subsessionCleaner.tick().catch(reportAutoCleanupError);
  }, 60_000);

  return () => {
    clearInterval(autoCleanupTimer);
    stopPreferencesSubscription();
  };
}
