import {
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Loading, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  deleteWorkspaceOverlayRpc,
  generateWorkspaceOverlayRpc,
  getWorkspaceTeamRpc,
  handoffOrchestratorRpc,
  listGlobalTeamsRpc,
  listProvidersRpc,
  saveWorkspaceOverlayRpc,
  type ProviderSelection,
} from "../shared/rpc";
import { resolveGlobalTeam } from "../shared/inheritance";
import {
  ProjectOverlaySchema,
  type GlobalTeam,
  type MemberOverride,
  type ProjectOverlay,
  type TeamMember,
} from "../shared/schema";
import { LanguagePickerBar } from "./LanguagePickerBar";
import { OrchestratorHandoffCard } from "./OrchestratorHandoffCard";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { SessionDashboardView } from "./SessionDashboardView";
import { useTeamForgeI18n } from "./i18n";
import {
  ActionButton,
  ErrorBanner,
  SectionCard,
  SourceBadge,
  TextField,
  ToggleRow,
  ToggleSwitch,
  WarningBanner,
} from "./ui-parts";

interface OverlayFormState {
  extends: string;
  summary: string;
  filesText: string;
  rulesText: string;
  handoffMode: "inherit" | "enabled" | "disabled";
  handoffPreserveRoster: "inherit" | "yes" | "no";
  handoffTargetProvider: string;
  handoffTargetModel: string;
  handoffInstructions: string;
  excludeMembers: string[];
  overrideMembers: Record<string, MemberOverride>;
  addMembers: TeamMember[];
}

function overlayToFormState(overlay: ProjectOverlay): OverlayFormState {
  const h = overlay.handoff;
  return {
    extends: overlay.extends,
    summary: overlay.domainContext?.summary ?? "",
    filesText: (overlay.domainContext?.files ?? []).join("\n"),
    rulesText: (overlay.domainContext?.rules ?? []).join("\n"),
    handoffMode:
      h?.enabled === true ? "enabled" : h?.enabled === false ? "disabled" : "inherit",
    handoffPreserveRoster:
      h?.preserveTeamRoster === true
        ? "yes"
        : h?.preserveTeamRoster === false
          ? "no"
          : "inherit",
    handoffTargetProvider: h?.defaultTargetProvider ?? "",
    handoffTargetModel: h?.defaultTargetModel ?? "",
    handoffInstructions: h?.instructions ?? "",
    excludeMembers: [...(overlay.excludeMembers ?? [])],
    overrideMembers: Object.fromEntries(
      Object.entries(overlay.overrideMembers ?? {}).map(([key, value]) => [key, { ...value }]),
    ),
    addMembers: (overlay.addMembers ?? []).map((member) => ({ ...member })),
  };
}

function createDefaultFormState(globalTeamId: string): OverlayFormState {
  return {
    extends: globalTeamId,
    summary: "",
    filesText: "AGENTS.md",
    rulesText: "",
    handoffMode: "inherit",
    handoffPreserveRoster: "inherit",
    handoffTargetProvider: "",
    handoffTargetModel: "",
    handoffInstructions: "",
    excludeMembers: [],
    overrideMembers: {},
    addMembers: [],
  };
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function cleanOverride(override: MemberOverride): MemberOverride | null {
  const cleaned: MemberOverride = {};
  if (override.role?.trim()) cleaned.role = override.role.trim();
  if (override.provider?.trim()) cleaned.provider = override.provider.trim();
  if (override.model?.trim()) cleaned.model = override.model.trim();
  if (override.replacePrompt !== undefined && override.replacePrompt.trim().length > 0) {
    cleaned.replacePrompt = override.replacePrompt;
  }
  if (override.appendPrompt !== undefined && override.appendPrompt.trim().length > 0) {
    cleaned.appendPrompt = override.appendPrompt;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function formStateToOverlay(form: OverlayFormState): ProjectOverlay {
  const summary = form.summary.trim();
  const files = splitNonEmptyLines(form.filesText);
  const rules = splitNonEmptyLines(form.rulesText);

  const domainContext =
    summary || files.length > 0 || rules.length > 0
      ? {
          ...(summary ? { summary } : {}),
          ...(files.length > 0 ? { files } : {}),
          ...(rules.length > 0 ? { rules } : {}),
        }
      : undefined;

  const overrideMembers: Record<string, MemberOverride> = {};
  for (const [id, override] of Object.entries(form.overrideMembers)) {
    if (form.excludeMembers.includes(id)) continue;
    const cleaned = cleanOverride(override);
    if (cleaned) overrideMembers[id] = cleaned;
  }

  const addMembers = form.addMembers.map((member) => ({
    id: member.id.trim(),
    role: member.role.trim(),
    provider: member.provider.trim(),
    model: member.model.trim(),
    prompt: member.prompt,
  }));

  const handoffOverride: NonNullable<ProjectOverlay["handoff"]> = {};
  if (form.handoffMode === "enabled") handoffOverride.enabled = true;
  if (form.handoffMode === "disabled") handoffOverride.enabled = false;
  if (form.handoffPreserveRoster === "yes") handoffOverride.preserveTeamRoster = true;
  if (form.handoffPreserveRoster === "no") handoffOverride.preserveTeamRoster = false;
  if (form.handoffTargetProvider.trim()) {
    handoffOverride.defaultTargetProvider = form.handoffTargetProvider.trim();
  }
  if (form.handoffTargetModel.trim()) {
    handoffOverride.defaultTargetModel = form.handoffTargetModel.trim();
  }
  if (form.handoffInstructions.trim()) {
    handoffOverride.instructions = form.handoffInstructions.trim();
  }
  const hasHandoff = Object.keys(handoffOverride).length > 0;

  return {
    extends: form.extends.trim(),
    ...(domainContext ? { domainContext } : {}),
    ...(hasHandoff ? { handoff: handoffOverride } : {}),
    ...(form.excludeMembers.length > 0 ? { excludeMembers: form.excludeMembers } : {}),
    ...(Object.keys(overrideMembers).length > 0 ? { overrideMembers } : {}),
    ...(addMembers.length > 0 ? { addMembers } : {}),
  };
}

export function WorkspaceTeamPanel({
  theme,
  layout,
  workspaceId,
  navigation,
}: PluginWorkspacePanelProps) {
  const i18n = useTeamForgeI18n();
  const { t } = i18n;
  const queryClient = useQueryClient();
  const toast = useToast();

  const sourceBadgeText = (source: "global" | "override" | "local"): string => {
    switch (source) {
      case "global":
        return `[${t("workspace.badgeGlobal")}]`;
      case "override":
        return `[${t("workspace.badgeOverride")}]`;
      case "local":
        return `[${t("workspace.badgeLocal")}]`;
    }
  };

  const workspaceName = useWorkspace(workspaceId, (ws) => ws.name);
  const workspaceDir = useWorkspace(workspaceId, (ws) => ws.directory);

  const listGlobalTeams = useRpc(listGlobalTeamsRpc);
  const listProviders = useRpc(listProvidersRpc);
  const getWorkspaceTeam = useRpc(getWorkspaceTeamRpc);
  const saveWorkspaceOverlay = useRpc(saveWorkspaceOverlayRpc);
  const deleteWorkspaceOverlay = useRpc(deleteWorkspaceOverlayRpc);
  const generateWorkspaceOverlay = useRpc(generateWorkspaceOverlayRpc);
  const handoffOrchestrator = useRpc(handoffOrchestratorRpc);

  const quickHandoffMutation = useMutation({
    mutationFn: (agentId: string) =>
      handoffOrchestrator({ workspaceId, sourceAgentId: agentId }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "workspaceAgents", workspaceId] });
      toast.show(
        t("handoff.toastSuccess", {
          title: res.title,
          provider: res.provider,
          model: res.model,
        }),
        { variant: "success" },
      );
      if (res.newAgentId && navigation?.openAgent) {
        navigation.openAgent({ agentId: res.newAgentId });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const forceResetHandoffMutation = useMutation({
    mutationFn: (agentId: string | null) =>
      handoffOrchestrator({
        workspaceId,
        ...(agentId ? { sourceAgentId: agentId } : {}),
        briefingMode: "reset",
        archiveSource: true,
        archiveSubsessions: true,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "workspaceAgents", workspaceId] });
      toast.show(
        t("handoff.forceResetToast", {
          title: res.title,
          count: res.archivedSubsessionsCount,
        }),
        { variant: "success" },
      );
      if (res.newAgentId && navigation?.openAgent) {
        navigation.openAgent({ agentId: res.newAgentId });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const quickToggleHandoffMutation = useMutation({
    mutationFn: async (nextEnabled: boolean) => {
      const currentOverlay = workspaceTeamQuery.data?.overlay;
      if (!currentOverlay) {
        throw new Error(t("handoff.disabledSummary"));
      }
      const nextOverlay: ProjectOverlay = {
        ...currentOverlay,
        handoff: {
          ...(currentOverlay.handoff ?? {}),
          enabled: nextEnabled,
        },
      };
      await saveWorkspaceOverlay({ workspaceId, overlay: nextOverlay });
      return nextEnabled;
    },
    onSuccess: (nextEnabled) => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "sessionDashboard"] });
      toast.show(
        nextEnabled ? t("handoff.toggleSavedOn") : t("handoff.toggleSavedOff"),
        { variant: "success" },
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const workspaceQueryKey = useMemo(
    () =>
      [
        "teamForge",
        "workspace",
        workspaceId,
        i18n.effectivePromptLocale,
        i18n.tokenEfficiency.mode,
        i18n.tokenEfficiency.referenceFilesMode,
        i18n.tokenEfficiency.injectExecutionProtocol,
      ] as const,
    [
      workspaceId,
      i18n.effectivePromptLocale,
      i18n.tokenEfficiency.mode,
      i18n.tokenEfficiency.referenceFilesMode,
      i18n.tokenEfficiency.injectExecutionProtocol,
    ],
  );

  const globalTeamsQuery = useQuery({
    queryKey: ["teamForge", "globalTeams"],
    queryFn: () => listGlobalTeams({}),
  });

  const providersQuery = useQuery({
    queryKey: ["teamForge", "providers", workspaceId],
    queryFn: () => listProviders({ workspaceId }),
  });

  const workspaceTeamQuery = useQuery({
    queryKey: workspaceQueryKey,
    queryFn: () => getWorkspaceTeam({ workspaceId }),
  });

  const [tab, setTab] = useState<"dashboard" | "roster" | "edit">("dashboard");
  const [form, setForm] = useState<OverlayFormState | null>(null);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Prompt Overlay Builder state
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState("");
  const [generatorSelection, setGeneratorSelection] = useState<ProviderSelection | null>(null);
  const [showGeneratorModel, setShowGeneratorModel] = useState(false);
  const [generationSummary, setGenerationSummary] = useState<string | null>(null);

  const globalTeams = globalTeamsQuery.data?.teams ?? [];
  const providers = providersQuery.data?.providers ?? [];
  const defaultSelection = providersQuery.data?.defaultSelection ?? null;
  const wsData = workspaceTeamQuery.data;

  useEffect(() => {
    if (!generatorSelection && defaultSelection) {
      setGeneratorSelection(defaultSelection);
    }
  }, [generatorSelection, defaultSelection]);

  useEffect(() => {
    setForm(null);
    setValidationError(null);
    setConfirmRemove(false);
    setExpandedOverrides({});
    setGenerationSummary(null);
  }, [workspaceId]);

  useEffect(() => {
    if (wsData?.overlay && form === null) {
      setForm(overlayToFormState(wsData.overlay));
    }
  }, [wsData?.overlay, form]);

  const saveMutation = useMutation({
    mutationFn: (overlay: ProjectOverlay) => saveWorkspaceOverlay({ workspaceId, overlay }),
    onSuccess: (updated) => {
      queryClient.setQueryData(workspaceQueryKey, updated);
      if (updated.overlay) {
        setForm(overlayToFormState(updated.overlay));
      }
      setValidationError(null);
      setConfirmRemove(false);
      setTab("roster");
      toast.show(t("workspace.savedToast"), { variant: "success" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteWorkspaceOverlay({ workspaceId }),
    onSuccess: () => {
      setForm(null);
      setConfirmRemove(false);
      setValidationError(null);
      setGenerationSummary(null);
      setTab("roster");
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKey });
      toast.show(t("workspace.removedToast"), { variant: "info" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const generateOverlayMutation = useMutation({
    mutationFn: (mode: "new" | "refine") => {
      const trimmed = promptText.trim();
      if (!trimmed) {
        throw new Error(t("workspace.promptRequiredError"));
      }

      const currentForRefine =
        mode === "refine" && form
          ? ProjectOverlaySchema.safeParse(formStateToOverlay(form)).success
            ? ProjectOverlaySchema.parse(formStateToOverlay(form))
            : undefined
          : undefined;

      return generateWorkspaceOverlay({
        workspaceId,
        prompt: trimmed,
        ...(form?.extends ? { baseTeamId: form.extends } : {}),
        ...(generatorSelection?.provider ? { provider: generatorSelection.provider } : {}),
        ...(generatorSelection?.model ? { model: generatorSelection.model } : {}),
        ...(currentForRefine ? { currentOverlay: currentForRefine } : {}),
      });
    },
    onSuccess: (res) => {
      setForm(overlayToFormState(res.overlay));
      setValidationError(null);
      setConfirmRemove(false);
      setGenerationSummary(
        t("workspace.generatedSummaryLine", {
          summary: res.summary,
          provider: res.usedProvider,
          model: res.usedModel,
        }),
      );
      toast.show(t("workspace.generatedToast"), { variant: "success" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const resolvedGlobalTeamsById = useMemo(() => {
    const map = new Map<string, GlobalTeam>();
    for (const team of globalTeams) {
      try {
        map.set(team.id, resolveGlobalTeam(team.id, globalTeams).team);
      } catch {
        map.set(team.id, team);
      }
    }
    return map;
  }, [globalTeams]);

  const selectedBaseTeam: GlobalTeam | undefined = useMemo(() => {
    const id = form?.extends ?? wsData?.overlay?.extends;
    if (!id) return undefined;
    return resolvedGlobalTeamsById.get(id) ?? globalTeams.find((t) => t.id === id);
  }, [form?.extends, wsData?.overlay?.extends, resolvedGlobalTeamsById, globalTeams]);

  const openEditor = (baseTeamId?: string, openPromptBuilder = false) => {
    if (wsData?.overlay) {
      setForm(overlayToFormState(wsData.overlay));
    } else {
      const fallbackId = baseTeamId ?? globalTeams[0]?.id ?? "";
      setForm(createDefaultFormState(fallbackId));
    }
    setValidationError(null);
    setConfirmRemove(false);
    setTab("edit");
    if (openPromptBuilder) setPromptOpen(true);
  };

  const handleSaveOverlay = () => {
    if (!form) return;
    const candidate = formStateToOverlay(form);
    const parsed = ProjectOverlaySchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const pathStr = issue?.path.length ? `${issue.path.join(".")}: ` : "";
      setValidationError(`${pathStr}${issue?.message ?? t("workspace.invalidOverlay")}`);
      return;
    }

    setValidationError(null);
    saveMutation.mutate(parsed.data);
  };

  const handleCopyPrompt = async () => {
    if (!wsData?.promptMarkdown) return;
    try {
      await copyText(wsData.promptMarkdown);
      toast.show(t("workspace.copiedToast"), { variant: "success" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("workspace.copyFailedToast"));
    }
  };

  const toggleExcludeMember = (memberId: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      const isExcluded = prev.excludeMembers.includes(memberId);
      const excludeMembers = isExcluded
        ? prev.excludeMembers.filter((id) => id !== memberId)
        : [...prev.excludeMembers, memberId];
      return { ...prev, excludeMembers };
    });
  };

  const updateOverride = (memberId: string, patch: Partial<MemberOverride>) => {
    setForm((prev) => {
      if (!prev) return prev;
      const current = prev.overrideMembers[memberId] ?? {};
      return {
        ...prev,
        overrideMembers: {
          ...prev.overrideMembers,
          [memberId]: { ...current, ...patch },
        },
      };
    });
  };

  const resetOverride = (memberId: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      const next = { ...prev.overrideMembers };
      delete next[memberId];
      return { ...prev, overrideMembers: next };
    });
  };

  const addLocalMember = () => {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        addMembers: [
          ...prev.addMembers,
          {
            id: `specialist-${prev.addMembers.length + 1}`,
            role: "",
            provider: defaultSelection?.provider ?? "claude",
            model: defaultSelection?.model ?? "claude-sonnet-4-6",
            prompt: "",
          },
        ],
      };
    });
  };

  const updateLocalMember = (index: number, patch: Partial<TeamMember>) => {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        addMembers: prev.addMembers.map((m, idx) => (idx === index ? { ...m, ...patch } : m)),
      };
    });
  };

  const removeLocalMember = (index: number) => {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        addMembers: prev.addMembers.filter((_, idx) => idx !== index),
      };
    });
  };

  if (workspaceTeamQuery.isLoading || globalTeamsQuery.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Loading />
      </View>
    );
  }

  const padding = layout.compact ? 14 : 20;
  const effective = wsData?.effectiveTeam ?? null;
  const loadedPathSet = new Set(
    (effective?.domainContext.loadedFiles ?? []).map((file) => file.path),
  );

  const sourceCounts = effective
    ? effective.members.reduce(
        (acc, m) => {
          acc[m.source] += 1;
          return acc;
        },
        { global: 0, override: 0, local: 0 },
      )
    : null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: padding,
          paddingVertical: 14,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexShrink: 1, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: layout.compact ? 17 : 19,
                  fontWeight: "700",
                }}
              >
                {t("nav.pluginName")}
              </Text>
              <SourceBadge
                label={
                  effective
                    ? t("workspace.statusActive")
                    : wsData?.overlay
                      ? t("workspace.statusNeedsFix")
                      : t("workspace.statusNotConfigured")
                }
                variant={effective ? "good" : wsData?.overlay ? "warn" : "neutral"}
                theme={theme}
              />
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {workspaceName ?? t("workspace.fallbackWorkspaceName")} •{" "}
              {wsData?.overlayPath ?? `${workspaceDir ?? ""}/.paseo/team-forge.json`}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <LanguagePickerBar i18n={i18n} theme={theme} compact={layout.compact} />
            <ActionButton
              label={t("common.refresh")}
              compact
              theme={theme}
              onPress={() => {
                void workspaceTeamQuery.refetch();
                void globalTeamsQuery.refetch();
                void providersQuery.refetch();
              }}
            />
            <ActionButton
              label={t("globalTeams.promptBuilder")}
              compact
              theme={theme}
              onPress={() => {
                if (tab !== "edit") {
                  openEditor(undefined, true);
                } else {
                  setPromptOpen((open) => !open);
                }
              }}
            />
          </View>
        </View>

        {/* Workspace Panel Tabs: Live Dashboard / Team Roster / Edit Overlay */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {(
            [
              { id: "dashboard", label: t("workspace.tabDashboard") },
              { id: "roster", label: t("workspace.tabRoster") },
              { id: "edit", label: t("workspace.tabEdit") },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  if (item.id === "edit") {
                    openEditor();
                  } else {
                    setTab(item.id);
                  }
                }}
                style={{
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  borderRadius: 7,
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                }}
              >
                <Text
                  style={{
                    color: active ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding, gap: 14, paddingBottom: 32 }}>
        {workspaceTeamQuery.error ? (
          <ErrorBanner
            message={
              workspaceTeamQuery.error instanceof Error
                ? workspaceTeamQuery.error.message
                : String(workspaceTeamQuery.error)
            }
            theme={theme}
          />
        ) : null}

        <WarningBanner warnings={wsData?.warnings ?? []} title={t("common.warnings")} theme={theme} />

        {tab === "dashboard" ? (
          <SessionDashboardView
            workspaceId={workspaceId}
            theme={theme}
            compact={layout.compact}
            onOpenAgent={
              navigation?.openAgent
                ? (agentId) => navigation.openAgent({ agentId })
                : undefined
            }
            onRequestHandoff={(agentId) => quickHandoffMutation.mutate(agentId)}
            onRequestForceResetHandoff={(agentId) => forceResetHandoffMutation.mutate(agentId)}
            forceResetting={forceResetHandoffMutation.isPending}
          />
        ) : tab === "roster" ? (
          !wsData?.overlay ? (
            <>
              <OrchestratorHandoffCard
                workspaceId={workspaceId}
                effectiveTeam={null}
                providers={providers}
                theme={theme}
                compact={layout.compact}
                onOpenAgent={
                  navigation?.openAgent
                    ? (agentId) => navigation.openAgent({ agentId })
                    : undefined
                }
              />

              <SectionCard
                title={t("workspace.enableTitle")}
                subtitle={t("workspace.enableSubtitle")}
                theme={theme}
              >
              {globalTeams.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                  {t("workspace.noGlobalTeams")}
                </Text>
              ) : (
                <View style={{ gap: 10 }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                    {t("workspace.chooseGlobalTeamPrompt")}
                  </Text>
                  {globalTeams.map((team) => {
                    const resolvedTeam = resolvedGlobalTeamsById.get(team.id) ?? team;
                    return (
                    <View
                      key={team.id}
                      style={{
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 8,
                        padding: 12,
                        flexDirection: layout.compact ? "column" : "row",
                        alignItems: layout.compact ? "flex-start" : "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <View style={{ flexShrink: 1, gap: 3 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <Text
                            style={{
                              color: theme.colors.foreground,
                              fontSize: 14,
                              fontWeight: "700",
                            }}
                          >
                            {team.name} ({team.id})
                          </Text>
                          {team.extends ? (
                            <SourceBadge
                              label={t("globalTeams.extendsBadge", { parent: team.extends })}
                              variant="override"
                              theme={theme}
                            />
                          ) : null}
                        </View>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                          {t("workspace.globalMembersMeta", {
                            provider: resolvedTeam.orchestrator.provider,
                            model: resolvedTeam.orchestrator.model,
                            count: resolvedTeam.members.length,
                          })}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                        <ActionButton
                          label={t("workspace.generateWithPrompt")}
                          compact
                          theme={theme}
                          onPress={() => openEditor(team.id, true)}
                        />
                        <ActionButton
                          label={t("workspace.extendTeam")}
                          variant="primary"
                          compact
                          theme={theme}
                          onPress={() => openEditor(team.id)}
                        />
                      </View>
                    </View>
                    );
                  })}
                </View>
              )}
              </SectionCard>
            </>
          ) : !effective ? (
            <SectionCard
              title={t("workspace.mergeFailedTitle")}
              subtitle={t("workspace.mergeFailedSubtitle", { teamId: wsData.overlay.extends })}
              theme={theme}
            >
              <ActionButton
                label={t("workspace.fixOverlayButton")}
                variant="primary"
                theme={theme}
                onPress={() => openEditor()}
              />
            </SectionCard>
          ) : (
            <>
              <SectionCard
                title={`${effective.globalTeamName} (${effective.globalTeamId})`}
                subtitle={t("workspace.orchestratorMeta", {
                  provider: effective.orchestrator.provider,
                  model: effective.orchestrator.model,
                })}
                trailing={
                  sourceCounts ? (
                    <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                      <SourceBadge
                        label={`${t("workspace.badgeGlobal")} ${sourceCounts.global}`}
                        variant="global"
                        theme={theme}
                      />
                      <SourceBadge
                        label={`${t("workspace.badgeOverride")} ${sourceCounts.override}`}
                        variant="override"
                        theme={theme}
                      />
                      <SourceBadge
                        label={`${t("workspace.badgeLocal")} ${sourceCounts.local}`}
                        variant="local"
                        theme={theme}
                      />
                      {effective.excludedMemberIds.length > 0 ? (
                        <SourceBadge
                          label={`${t("workspace.badgeExcluded")} ${effective.excludedMemberIds.length}`}
                          variant="excluded"
                          theme={theme}
                        />
                      ) : null}
                    </View>
                  ) : null
                }
                theme={theme}
              >
                {effective.inheritanceChain && effective.inheritanceChain.length > 1 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <SourceBadge
                      label={t("workspace.inheritanceChainLabel", {
                        chain: effective.inheritanceChain.join(" → "),
                      })}
                      variant="override"
                      theme={theme}
                    />
                  </View>
                ) : null}
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                  {effective.orchestrator.basePrompt || t("workspace.noBasePrompt")}
                </Text>
              </SectionCard>

              <OrchestratorHandoffCard
                workspaceId={workspaceId}
                effectiveTeam={effective}
                providers={providers}
                theme={theme}
                compact={layout.compact}
                onOpenAgent={
                  navigation?.openAgent
                    ? (agentId) => navigation.openAgent({ agentId })
                    : undefined
                }
                onEditHandoffConfig={() => openEditor()}
                onToggleHandoff={(nextEnabled) => quickToggleHandoffMutation.mutate(nextEnabled)}
                togglingHandoff={quickToggleHandoffMutation.isPending}
              />

              <SectionCard
                title={t("workspace.rosterCard", { count: effective.members.length })}
                subtitle={t("workspace.rosterSubtitle")}
                theme={theme}
              >
                {effective.members.length === 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                    {t("workspace.noActiveMembers")}
                  </Text>
                ) : (
                  effective.members.map((member) => (
                    <View
                      key={member.id}
                      style={{
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 8,
                        padding: 12,
                        gap: 6,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                            flexShrink: 1,
                          }}
                        >
                          <Text
                            style={{
                              color: theme.colors.foreground,
                              fontSize: 14,
                              fontWeight: "700",
                            }}
                          >
                            {member.role}
                          </Text>
                          <SourceBadge
                            label={sourceBadgeText(member.source)}
                            variant={member.source}
                            theme={theme}
                          />
                        </View>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                          {member.provider}/{member.model}
                        </Text>
                      </View>

                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        ID: {member.id}
                      </Text>

                      {member.prompt.trim().length > 0 ? (
                        <Text
                          style={{
                            color: theme.colors.foreground,
                            fontSize: 12,
                            lineHeight: 18,
                          }}
                        >
                          {member.prompt}
                        </Text>
                      ) : null}
                    </View>
                  ))
                )}

                {effective.excludedMemberIds.length > 0 ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {t("workspace.excludedFromGlobal")}
                    </Text>
                    {effective.excludedMemberIds.map((id) => (
                      <SourceBadge key={id} label={id} variant="excluded" theme={theme} />
                    ))}
                  </View>
                ) : null}
              </SectionCard>

              <SectionCard
                title={t("workspace.domainContextCard")}
                subtitle={t("workspace.domainContextSubtitle")}
                theme={theme}
              >
                {!effective.domainContext.summary &&
                effective.domainContext.rules.length === 0 &&
                effective.domainContext.files.length === 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                    {t("workspace.noDomainContext")}
                  </Text>
                ) : (
                  <View style={{ gap: 10 }}>
                    {effective.domainContext.summary ? (
                      <View style={{ gap: 4 }}>
                        <Text
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("workspace.domainSummary")}
                        </Text>
                        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
                          {effective.domainContext.summary}
                        </Text>
                      </View>
                    ) : null}

                    {effective.domainContext.rules.length > 0 ? (
                      <View style={{ gap: 4 }}>
                        <Text
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("workspace.rulesCount", { count: effective.domainContext.rules.length })}
                        </Text>
                        {effective.domainContext.rules.map((rule, idx) => (
                          <Text
                            key={`${idx}-${rule}`}
                            style={{ color: theme.colors.foreground, fontSize: 13 }}
                          >
                            • {rule}
                          </Text>
                        ))}
                      </View>
                    ) : null}

                    {effective.domainContext.files.length > 0 ? (
                      <View style={{ gap: 6 }}>
                        <Text
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("workspace.filesLoadedCount", {
                            loaded: effective.domainContext.loadedFiles.length,
                            total: effective.domainContext.files.length,
                          })}
                        </Text>
                        {effective.domainContext.files.map((filePath) => {
                          const loaded = loadedPathSet.has(filePath);
                          const fileEntry = effective.domainContext.loadedFiles.find(
                            (f) => f.path === filePath,
                          );
                          return (
                            <View
                              key={filePath}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                backgroundColor: theme.colors.surface0,
                                borderWidth: 1,
                                borderColor: theme.colors.border,
                                borderRadius: 6,
                                paddingHorizontal: 10,
                                paddingVertical: 6,
                              }}
                            >
                              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                                {filePath}
                              </Text>
                              <SourceBadge
                                label={
                                  loaded
                                    ? fileEntry?.truncated
                                      ? t("workspace.fileTruncated")
                                      : t("workspace.fileLoaded")
                                    : t("workspace.fileMissing")
                                }
                                variant={loaded ? "good" : "warn"}
                                theme={theme}
                              />
                            </View>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                )}
              </SectionCard>

              {wsData.promptMarkdown ? (
                <SectionCard
                  title={t("workspace.promptPreviewTitle")}
                  subtitle={t("workspace.promptPreviewSubtitle")}
                  trailing={
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <ActionButton
                        label={
                          showPromptPreview
                            ? t("workspace.hidePrompt")
                            : t("workspace.showPrompt")
                        }
                        compact
                        theme={theme}
                        onPress={() => setShowPromptPreview((v) => !v)}
                      />
                      <ActionButton
                        label={t("common.copy")}
                        compact
                        theme={theme}
                        onPress={() => {
                          void handleCopyPrompt();
                        }}
                      />
                    </View>
                  }
                  theme={theme}
                >
                  {wsData.promptMetrics ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <SourceBadge
                        label={
                          wsData.promptMetrics.mode === "compact"
                            ? t("settings.tokenModeCompact")
                            : wsData.promptMetrics.mode === "full"
                              ? t("settings.tokenModeFull")
                              : t("settings.tokenModeBalanced")
                        }
                        variant={wsData.promptMetrics.mode === "full" ? "neutral" : "accent"}
                        theme={theme}
                      />
                      <SourceBadge
                        label={t("workspace.promptTokensBadge", {
                          tokens: wsData.promptMetrics.estimatedTokens.toLocaleString(),
                        })}
                        variant="neutral"
                        theme={theme}
                      />
                      {wsData.promptMetrics.savedPercent > 0 ? (
                        <SourceBadge
                          label={t("workspace.promptSavedBadge", {
                            percent: wsData.promptMetrics.savedPercent,
                          })}
                          variant="good"
                          theme={theme}
                        />
                      ) : null}
                    </View>
                  ) : null}
                  {showPromptPreview ? (
                    <View
                      style={{
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 8,
                        padding: 12,
                      }}
                    >
                      <Text
                        selectable
                        style={{
                          color: theme.colors.foreground,
                          fontSize: 12,
                          lineHeight: 18,
                        }}
                      >
                        {wsData.promptMarkdown}
                      </Text>
                    </View>
                  ) : (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {t("workspace.promptReadyChars", {
                        count: wsData.promptMarkdown.length.toLocaleString(),
                      })}
                    </Text>
                  )}
                </SectionCard>
              ) : null}
            </>
          )
        ) : form ? (
          <>
            <ErrorBanner message={validationError} theme={theme} />

            {generationSummary ? (
              <View
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.accent,
                  borderRadius: 10,
                  padding: 12,
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accent,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {t("workspace.generatedFromPromptTitle")}
                </Text>
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                  {generationSummary}
                </Text>
              </View>
            ) : null}

            {promptOpen ? (
              <SectionCard
                title={t("workspace.overlayPromptBuilderTitle")}
                subtitle={t("workspace.overlayPromptBuilderSubtitle")}
                trailing={
                  <ActionButton
                    label={
                      showGeneratorModel
                        ? t("globalTeams.hideModel")
                        : t("globalTeams.generatorModel")
                    }
                    compact
                    theme={theme}
                    onPress={() => setShowGeneratorModel((v) => !v)}
                  />
                }
                theme={theme}
              >
                <TextField
                  label={t("globalTeams.promptBuilder")}
                  value={promptText}
                  placeholder={t("workspace.overlayPromptPlaceholder")}
                  multiline
                  minHeight={72}
                  onChangeText={setPromptText}
                  theme={theme}
                />

                {showGeneratorModel ? (
                  <ProviderModelPicker
                    label={t("globalTeams.generatorModel")}
                    providers={providers}
                    provider={generatorSelection?.provider ?? defaultSelection?.provider ?? ""}
                    model={generatorSelection?.model ?? defaultSelection?.model ?? ""}
                    onChange={setGeneratorSelection}
                    theme={theme}
                    compact={layout.compact}
                  />
                ) : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {t("globalTeams.generatorLabel", {
                      target: generatorSelection
                        ? `${generatorSelection.provider}/${generatorSelection.model}`
                        : defaultSelection
                          ? `${defaultSelection.provider}/${defaultSelection.model}`
                          : t("globalTeams.defaultPaseoProvider"),
                    })}
                  </Text>
                )}

                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <ActionButton
                    label={
                      generateOverlayMutation.isPending
                        ? t("globalTeams.generating")
                        : t("workspace.generateOverlayDraft")
                    }
                    variant="primary"
                    disabled={generateOverlayMutation.isPending || promptText.trim().length === 0}
                    theme={theme}
                    onPress={() => generateOverlayMutation.mutate("new")}
                  />
                  {wsData?.overlay ? (
                    <ActionButton
                      label={
                        generateOverlayMutation.isPending
                          ? t("globalTeams.refining")
                          : t("workspace.refineCurrentOverlay")
                      }
                      disabled={generateOverlayMutation.isPending || promptText.trim().length === 0}
                      theme={theme}
                      onPress={() => generateOverlayMutation.mutate("refine")}
                    />
                  ) : null}
                </View>
              </SectionCard>
            ) : null}

            <SectionCard
              title={t("workspace.baseTeamSection")}
              subtitle={t("workspace.baseTeamSubtitle")}
              theme={theme}
            >
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {globalTeams.map((team) => {
                  const selected = form.extends === team.id;
                  return (
                    <Pressable
                      key={team.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${t("workspace.extendTeam")} ${team.name}`}
                      onPress={() =>
                        setForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                extends: team.id,
                              }
                            : prev,
                        )
                      }
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: selected ? theme.colors.accent : theme.colors.border,
                        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                      }}
                    >
                      <Text
                        style={{
                          color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                          fontSize: 13,
                          fontWeight: selected ? "700" : "500",
                        }}
                      >
                        {team.name} ({team.id}){team.extends ? ` ↳ ${team.extends}` : ""}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextField
                label={t("workspace.globalTeamIdLabel")}
                value={form.extends}
                placeholder="core-engineering"
                onChangeText={(ext) => setForm((prev) => (prev ? { ...prev, extends: ext } : prev))}
                theme={theme}
              />
            </SectionCard>

            <SectionCard
              title={t("workspace.domainEditorSection")}
              subtitle={t("workspace.domainContextSubtitle")}
              theme={theme}
            >
              <TextField
                label={t("workspace.summaryLabel")}
                value={form.summary}
                placeholder={t("workspace.domainSummaryPlaceholder")}
                multiline
                minHeight={72}
                onChangeText={(summary) => setForm((prev) => (prev ? { ...prev, summary } : prev))}
                theme={theme}
              />
              <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                <TextField
                  label={t("workspace.filesLabel")}
                  value={form.filesText}
                  placeholder={"AGENTS.md\ndocs/architecture.md"}
                  multiline
                  minHeight={72}
                  onChangeText={(filesText) =>
                    setForm((prev) => (prev ? { ...prev, filesText } : prev))
                  }
                  theme={theme}
                />
                <TextField
                  label={t("workspace.rulesLabel")}
                  value={form.rulesText}
                  placeholder={"Keep client/ free of Node APIs\nAdd unit tests for merge logic"}
                  multiline
                  minHeight={72}
                  onChangeText={(rulesText) =>
                    setForm((prev) => (prev ? { ...prev, rulesText } : prev))
                  }
                  theme={theme}
                />
              </View>
            </SectionCard>

            {(() => {
              const baseHandoffEnabled = selectedBaseTeam?.orchestrator.handoff?.enabled ?? false;
              const effectiveHandoffEnabled =
                form.handoffMode === "enabled"
                  ? true
                  : form.handoffMode === "disabled"
                    ? false
                    : baseHandoffEnabled;
              const basePreserveRoster =
                selectedBaseTeam?.orchestrator.handoff?.preserveTeamRoster ?? true;
              const effectivePreserveRoster =
                form.handoffPreserveRoster === "yes"
                  ? true
                  : form.handoffPreserveRoster === "no"
                    ? false
                    : basePreserveRoster;

              return (
                <SectionCard
                  title={t("workspace.handoffOverrideSection")}
                  subtitle={t("workspace.handoffOverrideSubtitle")}
                  trailing={
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <SourceBadge
                        label={
                          form.handoffMode === "inherit"
                            ? t("handoff.sourceInherited")
                            : t("handoff.sourceOverridden")
                        }
                        variant={form.handoffMode === "inherit" ? "global" : "override"}
                        theme={theme}
                      />
                      {form.handoffMode !== "inherit" ? (
                        <ActionButton
                          label={t("handoff.resetToInherit", {
                            state: baseHandoffEnabled
                              ? t("handoff.stateOn")
                              : t("handoff.stateOff"),
                          })}
                          compact
                          theme={theme}
                          onPress={() =>
                            setForm((prev) =>
                              prev ? { ...prev, handoffMode: "inherit" } : prev,
                            )
                          }
                        />
                      ) : null}
                      <ToggleSwitch
                        value={effectiveHandoffEnabled}
                        onLabel={t("handoff.stateOn")}
                        offLabel={t("handoff.stateOff")}
                        accessibilityLabel={t("workspace.handoffOverrideSection")}
                        theme={theme}
                        onValueChange={(nextEnabled) =>
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  handoffMode: nextEnabled ? "enabled" : "disabled",
                                }
                              : prev,
                          )
                        }
                      />
                    </View>
                  }
                  theme={theme}
                >
                  {effectiveHandoffEnabled ? (
                    <View style={{ gap: 10 }}>
                      <ToggleRow
                        title={t("handoff.preserveRosterTitle")}
                        description={t("handoff.preserveRosterHint")}
                        value={effectivePreserveRoster}
                        onLabel={t("handoff.stateOn")}
                        offLabel={t("handoff.stateOff")}
                        badge={
                          <SourceBadge
                            label={
                              form.handoffPreserveRoster === "inherit"
                                ? t("handoff.sourceInherited")
                                : t("handoff.sourceOverridden")
                            }
                            variant={
                              form.handoffPreserveRoster === "inherit" ? "global" : "override"
                            }
                            theme={theme}
                          />
                        }
                        action={
                          form.handoffPreserveRoster !== "inherit" ? (
                            <ActionButton
                              label={t("handoff.resetToInherit", {
                                state: basePreserveRoster
                                  ? t("handoff.stateOn")
                                  : t("handoff.stateOff"),
                              })}
                              compact
                              theme={theme}
                              onPress={() =>
                                setForm((prev) =>
                                  prev ? { ...prev, handoffPreserveRoster: "inherit" } : prev,
                                )
                              }
                            />
                          ) : undefined
                        }
                        theme={theme}
                        onValueChange={(nextPreserve) =>
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  handoffPreserveRoster: nextPreserve ? "yes" : "no",
                                }
                              : prev,
                          )
                        }
                      />

                      <ProviderModelPicker
                        label={t("workspace.receivingModelOverride")}
                        providers={providers}
                        provider={form.handoffTargetProvider}
                        model={form.handoffTargetModel}
                        allowInherit
                        inheritLabel={t("workspace.inheritFromGlobal")}
                        onChange={({ provider, model }) =>
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  handoffTargetProvider: provider,
                                  handoffTargetModel: model,
                                }
                              : prev,
                          )
                        }
                        theme={theme}
                        compact={layout.compact}
                      />

                      <TextField
                        label={t("workspace.workspaceHandoffInstructions")}
                        value={form.handoffInstructions}
                        placeholder={t("workspace.workspaceHandoffPlaceholder")}
                        multiline
                        minHeight={60}
                        onChangeText={(handoffInstructions) =>
                          setForm((prev) => (prev ? { ...prev, handoffInstructions } : prev))
                        }
                        theme={theme}
                      />
                    </View>
                  ) : (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {t("handoff.globalDisabledHint")}
                    </Text>
                  )}
                </SectionCard>
              );
            })()}

            {selectedBaseTeam ? (
              <SectionCard
                title={`${t("workspace.globalOverridesSection")} (${selectedBaseTeam.members.length})`}
                subtitle={t("workspace.globalOverridesSubtitle")}
                theme={theme}
              >
                {selectedBaseTeam.members.map((member) => {
                  const isExcluded = form.excludeMembers.includes(member.id);
                  const override = form.overrideMembers[member.id] ?? {};
                  const isOverridden = !isExcluded && cleanOverride(override) !== null;
                  const isExpanded = Boolean(expandedOverrides[member.id]);

                  return (
                    <View
                      key={member.id}
                      style={{
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 8,
                        padding: 12,
                        gap: 10,
                        opacity: isExcluded ? 0.65 : 1,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Text
                            style={{
                              color: theme.colors.foreground,
                              fontSize: 13,
                              fontWeight: "700",
                            }}
                          >
                            {member.role} ({member.id})
                          </Text>
                          <SourceBadge
                            label={
                              isExcluded
                                ? `[${t("workspace.badgeExcluded")}]`
                                : isOverridden
                                  ? `[${t("workspace.badgeOverride")}]`
                                  : `[${t("workspace.badgeGlobal")}]`
                            }
                            variant={isExcluded ? "excluded" : isOverridden ? "override" : "global"}
                            theme={theme}
                          />
                        </View>

                        <View style={{ flexDirection: "row", gap: 6 }}>
                          {!isExcluded ? (
                            <ActionButton
                              label={
                                isExpanded
                                  ? t("workspace.hideOverride")
                                  : t("workspace.overrideAction")
                              }
                              compact
                              theme={theme}
                              onPress={() =>
                                setExpandedOverrides((prev) => ({
                                  ...prev,
                                  [member.id]: !prev[member.id],
                                }))
                              }
                            />
                          ) : null}
                          <ActionButton
                            label={
                              isExcluded
                                ? t("workspace.restoreAction")
                                : t("workspace.excludeMember")
                            }
                            variant={isExcluded ? "secondary" : "danger"}
                            compact
                            theme={theme}
                            onPress={() => toggleExcludeMember(member.id)}
                          />
                        </View>
                      </View>

                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        {t("workspace.baseModelLabel", {
                          provider: member.provider,
                          model: member.model,
                        })}
                      </Text>

                      {!isExcluded && isExpanded ? (
                        <View
                          style={{
                            borderTopWidth: 1,
                            borderColor: theme.colors.border,
                            paddingTop: 10,
                            gap: 10,
                          }}
                        >
                          <ProviderModelPicker
                            label={t("workspace.overridePickerLabel")}
                            providers={providers}
                            provider={override.provider ?? ""}
                            model={override.model ?? ""}
                            allowInherit
                            inheritLabel={t("workspace.inheritModelLabel", {
                              provider: member.provider,
                              model: member.model,
                            })}
                            onInherit={() =>
                              updateOverride(member.id, { provider: "", model: "" })
                            }
                            onChange={({ provider, model }) =>
                              updateOverride(member.id, { provider, model })
                            }
                            theme={theme}
                            compact={layout.compact}
                          />

                          <TextField
                            label={t("workspace.appendPromptLabel")}
                            value={override.appendPrompt ?? ""}
                            placeholder={t("workspace.appendPromptPlaceholder")}
                            multiline
                            minHeight={64}
                            onChangeText={(appendPrompt) =>
                              updateOverride(member.id, { appendPrompt })
                            }
                            theme={theme}
                          />

                          <TextField
                            label={t("workspace.replacePromptLabel")}
                            value={override.replacePrompt ?? ""}
                            placeholder={t("workspace.replacePromptPlaceholder")}
                            multiline
                            minHeight={64}
                            onChangeText={(replacePrompt) =>
                              updateOverride(member.id, { replacePrompt })
                            }
                            theme={theme}
                          />

                          {isOverridden ? (
                            <View style={{ flexDirection: "row" }}>
                              <ActionButton
                                label={t("workspace.resetOverride")}
                                compact
                                theme={theme}
                                onPress={() => resetOverride(member.id)}
                              />
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </SectionCard>
            ) : null}

            <SectionCard
              title={t("workspace.localMembersSection", { count: form.addMembers.length })}
              subtitle={t("workspace.localMembersSubtitle")}
              trailing={
                <ActionButton
                  label={t("workspace.addLocalMember")}
                  compact
                  theme={theme}
                  onPress={addLocalMember}
                />
              }
              theme={theme}
            >
              {form.addMembers.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                  {t("workspace.noLocalMembers")}
                </Text>
              ) : (
                form.addMembers.map((member, index) => (
                  <View
                    key={`local-${index}`}
                    style={{
                      backgroundColor: theme.colors.surface0,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      borderRadius: 8,
                      padding: 12,
                      gap: 10,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text
                          style={{
                            color: theme.colors.foreground,
                            fontSize: 13,
                            fontWeight: "700",
                          }}
                        >
                          {t("workspace.localMemberHeader", { index: index + 1 })}
                        </Text>
                        <SourceBadge
                          label={`[${t("workspace.badgeLocal")}]`}
                          variant="local"
                          theme={theme}
                        />
                      </View>
                      <ActionButton
                        label={t("common.remove")}
                        variant="danger"
                        compact
                        theme={theme}
                        onPress={() => removeLocalMember(index)}
                      />
                    </View>

                    <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                      <TextField
                        label={t("globalTeams.memberIdLabel")}
                        value={member.id}
                        placeholder="domain-specialist"
                        onChangeText={(id) => updateLocalMember(index, { id })}
                        theme={theme}
                      />
                      <TextField
                        label={t("globalTeams.memberRoleLabel")}
                        value={member.role}
                        placeholder="Domain Specialist"
                        onChangeText={(role) => updateLocalMember(index, { role })}
                        theme={theme}
                      />
                    </View>

                    <ProviderModelPicker
                      label={t("workspace.localMemberPickerLabel")}
                      providers={providers}
                      provider={member.provider}
                      model={member.model}
                      onChange={({ provider, model }) =>
                        updateLocalMember(index, { provider, model })
                      }
                      theme={theme}
                      compact={layout.compact}
                    />

                    <TextField
                      label={t("globalTeams.memberPromptLabel")}
                      value={member.prompt}
                      placeholder={t("workspace.localPromptPlaceholder")}
                      multiline
                      minHeight={72}
                      onChangeText={(prompt) => updateLocalMember(index, { prompt })}
                      theme={theme}
                    />
                  </View>
                ))
              )}
            </SectionCard>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionButton
                  label={
                    saveMutation.isPending ? t("common.saving") : t("workspace.saveOverlay")
                  }
                  variant="primary"
                  disabled={saveMutation.isPending}
                  theme={theme}
                  onPress={handleSaveOverlay}
                />
                <ActionButton
                  label={t("common.cancel")}
                  theme={theme}
                  onPress={() => {
                    setTab("roster");
                    setValidationError(null);
                    setConfirmRemove(false);
                  }}
                />
              </View>

              {wsData?.overlay ? (
                confirmRemove ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                      {t("workspace.confirmDeleteOverlay")}
                    </Text>
                    <ActionButton
                      label={
                        deleteMutation.isPending
                          ? t("workspace.removing")
                          : t("workspace.confirmRemoveButton")
                      }
                      variant="danger"
                      compact
                      disabled={deleteMutation.isPending}
                      theme={theme}
                      onPress={() => deleteMutation.mutate()}
                    />
                    <ActionButton
                      label={t("common.cancel")}
                      compact
                      theme={theme}
                      onPress={() => setConfirmRemove(false)}
                    />
                  </View>
                ) : (
                  <ActionButton
                    label={t("workspace.deleteOverlay")}
                    variant="danger"
                    theme={theme}
                    onPress={() => setConfirmRemove(true)}
                  />
                )
              ) : null}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
