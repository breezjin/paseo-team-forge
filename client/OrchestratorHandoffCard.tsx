import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  handoffOrchestratorRpc,
  listWorkspaceAgentsRpc,
  type ProviderCatalogEntry,
  type WorkspaceAgentSummary,
} from "../shared/rpc";
import type { EffectiveTeam } from "../shared/schema";
import { useTeamForgeI18n } from "./i18n";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  ActionButton,
  ErrorBanner,
  SectionCard,
  SourceBadge,
  TextField,
  ToggleRow,
  ToggleSwitch,
} from "./ui-parts";

interface OrchestratorHandoffCardProps {
  workspaceId: string;
  effectiveTeam: EffectiveTeam | null;
  providers: ProviderCatalogEntry[];
  theme: PluginTheme;
  compact: boolean;
  onOpenAgent?: (agentId: string) => void;
  onEditHandoffConfig?: () => void;
  onToggleHandoff?: (nextEnabled: boolean) => void;
  togglingHandoff?: boolean;
}

function statusColor(status: string, theme: PluginTheme): string {
  if (status === "running" || status === "initializing") return theme.colors.accent;
  if (status === "error") return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

export function OrchestratorHandoffCard({
  workspaceId,
  effectiveTeam,
  providers,
  theme,
  compact,
  onOpenAgent,
  onEditHandoffConfig,
  onToggleHandoff,
  togglingHandoff = false,
}: OrchestratorHandoffCardProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTeamForgeI18n();

  const listWorkspaceAgents = useRpc(listWorkspaceAgentsRpc);
  const handoffOrchestrator = useRpc(handoffOrchestratorRpc);

  const agentsQueryKey = ["teamForge", "workspaceAgents", workspaceId] as const;

  const agentsQuery = useQuery({
    queryKey: agentsQueryKey,
    queryFn: () => listWorkspaceAgents({ workspaceId }),
  });

  const agents = agentsQuery.data?.agents ?? [];

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [briefingMode, setBriefingMode] = useState<"auto" | "manual" | "reset">("auto");
  const [taskInput, setTaskInput] = useState("");
  const [customBriefing, setCustomBriefing] = useState("");
  const [targetProvider, setTargetProvider] = useState("");
  const [targetModel, setTargetModel] = useState("");
  const [showTargetPicker, setShowTargetPicker] = useState(false);
  const [archiveSource, setArchiveSource] = useState(false);
  const [archiveSubsessions, setArchiveSubsessions] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    newAgentId: string;
    title: string;
    provider: string;
    model: string;
    generation: number;
    usedFallbackSummary: boolean;
    briefingMode: "auto" | "manual" | "reset";
    archivedSubsessionsCount: number;
  } | null>(null);

  useEffect(() => {
    if (agents.length === 0) {
      setSelectedAgentId(null);
      return;
    }
    if (!selectedAgentId || !agents.some((agent) => agent.id === selectedAgentId)) {
      const running = agents.find((agent) => agent.status === "running");
      setSelectedAgentId((running ?? agents[0]).id);
    }
  }, [agents, selectedAgentId]);

  const selectedAgent: WorkspaceAgentSummary | undefined = agents.find(
    (agent) => agent.id === selectedAgentId,
  );

  const applyHandoffSuccess = (
    result: Awaited<ReturnType<typeof handoffOrchestrator>>,
    autoOpen = false,
  ) => {
    setErrorMessage(null);
    setLastResult({
      newAgentId: result.newAgentId,
      title: result.title,
      provider: result.provider,
      model: result.model,
      generation: result.generation,
      usedFallbackSummary: result.usedFallbackSummary,
      briefingMode: result.briefingMode,
      archivedSubsessionsCount: result.archivedSubsessionsCount,
    });
    setTaskInput("");
    if (result.briefingMode === "manual") {
      setCustomBriefing("");
    }
    void queryClient.invalidateQueries({ queryKey: agentsQueryKey });
    void queryClient.invalidateQueries({ queryKey: ["teamForge", "dashboard"] });
    toast.show(
      result.briefingMode === "reset"
        ? t("handoff.forceResetToast", {
            title: result.title,
            count: result.archivedSubsessionsCount,
          })
        : t("handoff.toastSuccess", {
            title: result.title,
            provider: result.provider,
            model: result.model,
          }),
      { variant: "success" },
    );
    if (autoOpen && result.newAgentId && onOpenAgent) {
      onOpenAgent(result.newAgentId);
    }
  };

  const handoffMutation = useMutation({
    mutationFn: () => {
      if (!selectedAgentId && briefingMode !== "reset") {
        throw new Error(t("handoff.errorSelectAgent"));
      }
      if (briefingMode === "manual" && customBriefing.trim().length === 0) {
        throw new Error(t("handoff.errorEnterBriefing"));
      }
      return handoffOrchestrator({
        workspaceId,
        ...(selectedAgentId ? { sourceAgentId: selectedAgentId } : {}),
        ...(taskInput.trim() ? { task: taskInput.trim() } : {}),
        ...(targetProvider.trim() ? { provider: targetProvider.trim() } : {}),
        ...(targetModel.trim() ? { model: targetModel.trim() } : {}),
        briefingMode,
        ...(briefingMode === "manual" ? { customBriefing: customBriefing.trim() } : {}),
        archiveSource: briefingMode === "reset" ? true : archiveSource,
        archiveSubsessions: briefingMode === "reset" ? archiveSubsessions : false,
      });
    },
    onSuccess: (result) => applyHandoffSuccess(result, result.briefingMode === "reset"),
    onError: (error) => {
      const msg = error instanceof Error ? error.message : String(error);
      setErrorMessage(msg);
      toast.error(msg);
    },
  });

  const forceResetMutation = useMutation({
    mutationFn: () =>
      handoffOrchestrator({
        workspaceId,
        ...(selectedAgentId ? { sourceAgentId: selectedAgentId } : {}),
        ...(taskInput.trim() ? { task: taskInput.trim() } : {}),
        ...(targetProvider.trim() ? { provider: targetProvider.trim() } : {}),
        ...(targetModel.trim() ? { model: targetModel.trim() } : {}),
        briefingMode: "reset",
        archiveSource: true,
        archiveSubsessions: true,
      }),
    onSuccess: (result) => applyHandoffSuccess(result, true),
    onError: (error) => {
      const msg = error instanceof Error ? error.message : String(error);
      setErrorMessage(msg);
      toast.error(msg);
    },
  });

  const isBusy = handoffMutation.isPending || forceResetMutation.isPending;

  const handoffConfig = effectiveTeam?.handoff;
  const handoffEnabled = handoffConfig?.enabled ?? false;
  const defaultTargetLabel =
    handoffConfig?.defaultTargetProvider && handoffConfig?.defaultTargetModel
      ? `${handoffConfig.defaultTargetProvider}/${handoffConfig.defaultTargetModel}`
      : effectiveTeam
        ? `${effectiveTeam.orchestrator.provider}/${effectiveTeam.orchestrator.model}`
        : t("handoff.sourceHostDefault");

  return (
    <SectionCard
      title={t("handoff.title")}
      subtitle={t("handoff.subtitle")}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <ToggleSwitch
            value={handoffEnabled}
            onLabel={t("handoff.stateOn")}
            offLabel={t("handoff.stateOff")}
            accessibilityLabel={t("handoff.title")}
            disabled={!onToggleHandoff || togglingHandoff}
            theme={theme}
            onValueChange={(nextEnabled) => onToggleHandoff?.(nextEnabled)}
          />
          <ActionButton
            label={
              forceResetMutation.isPending
                ? t("handoff.forceResettingButton")
                : t("handoff.forceResetButton")
            }
            variant="primary"
            compact
            disabled={isBusy}
            theme={theme}
            onPress={() => forceResetMutation.mutate()}
          />
          <ActionButton
            label={agentsQuery.isFetching ? t("common.refreshing") : t("common.refresh")}
            compact
            theme={theme}
            onPress={() => void agentsQuery.refetch()}
          />
          {onEditHandoffConfig ? (
            <ActionButton
              label={t("handoff.configureOption")}
              compact
              theme={theme}
              onPress={onEditHandoffConfig}
            />
          ) : null}
        </View>
      }
      theme={theme}
    >
      <ErrorBanner message={errorMessage} theme={theme} />

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {handoffEnabled
          ? t("handoff.enabledSummary", {
              source: handoffConfig?.source ?? "global",
              target: defaultTargetLabel,
            })
          : t("handoff.disabledSummary")}
      </Text>

      {lastResult ? (
        <View
          style={{
            backgroundColor: theme.colors.surface2,
            borderWidth: 1,
            borderColor: theme.colors.accent,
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
            <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "700" }}>
              {t("handoff.completedTitle", { generation: lastResult.generation })}
            </Text>
            {onOpenAgent ? (
              <ActionButton
                label={t("handoff.openNewOrchestrator")}
                variant="primary"
                compact
                theme={theme}
                onPress={() => onOpenAgent(lastResult.newAgentId)}
              />
            ) : null}
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {lastResult.title}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {t("handoff.targetLine", {
              provider: lastResult.provider,
              model: lastResult.model,
              agentId: lastResult.newAgentId,
              mode:
                lastResult.briefingMode === "reset"
                  ? t("handoff.modeReset")
                  : lastResult.briefingMode === "manual"
                    ? t("handoff.modeManual")
                    : lastResult.usedFallbackSummary
                      ? t("handoff.modeFallback")
                      : t("handoff.modeAiSummary"),
            })}
          </Text>
          {lastResult.briefingMode === "reset" ? (
            <Text style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "600" }}>
              {t("handoff.resetCompletedDetail", {
                count: lastResult.archivedSubsessionsCount,
              })}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
          {t("handoff.activeAgentsLabel")} ({agents.length})
        </Text>
        {agents.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {t("handoff.noActiveAgents")}
          </Text>
        ) : (
          <View style={{ gap: 6 }}>
            {agents.map((agent) => {
              const selected = agent.id === selectedAgentId;
              return (
                <Pressable
                  key={agent.id}
                  accessibilityRole="button"
                  accessibilityLabel={agent.title}
                  onPress={() => setSelectedAgentId(agent.id)}
                  style={{
                    backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    gap: 3,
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
                    <Text
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 13,
                        fontWeight: selected ? "700" : "600",
                        flexShrink: 1,
                      }}
                    >
                      {agent.title}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      {agent.handoffGeneration > 1 ? (
                        <SourceBadge
                          label={t("handoff.genTag", { generation: agent.handoffGeneration })}
                          variant="override"
                          theme={theme}
                        />
                      ) : null}
                      <Text
                        style={{
                          color: statusColor(agent.status, theme),
                          fontSize: 11,
                          fontWeight: "700",
                        }}
                      >
                        {agent.status}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {agent.provider}
                    {agent.model ? `/${agent.model}` : ""} • {agent.id.slice(0, 12)}
                    {agent.handoffEnabled === true ? t("handoff.composerHandoffOnSuffix") : ""}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {selectedAgent ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <ActionButton
              label={t("handoff.autoSummarize")}
              variant={briefingMode === "auto" ? "primary" : "secondary"}
              compact
              theme={theme}
              onPress={() => setBriefingMode("auto")}
            />
            <ActionButton
              label={t("handoff.manualBriefing")}
              variant={briefingMode === "manual" ? "primary" : "secondary"}
              compact
              theme={theme}
              onPress={() => setBriefingMode("manual")}
            />
            <ActionButton
              label={t("handoff.resetModeButton")}
              variant={briefingMode === "reset" ? "primary" : "secondary"}
              compact
              theme={theme}
              onPress={() => setBriefingMode("reset")}
            />
            <ActionButton
              label={showTargetPicker ? t("handoff.hideTargetModel") : t("handoff.targetModelLabel")}
              compact
              theme={theme}
              onPress={() => setShowTargetPicker((v) => !v)}
            />
          </View>

          {briefingMode === "reset" ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>
              {t("handoff.resetModeHint")}
            </Text>
          ) : null}

          {showTargetPicker ? (
            <ProviderModelPicker
              label={t("handoff.targetModelLabel")}
              providers={providers}
              provider={targetProvider}
              model={targetModel}
              allowInherit
              inheritLabel={t("handoff.defaultTarget", { target: defaultTargetLabel })}
              onChange={({ provider, model }) => {
                setTargetProvider(provider);
                setTargetModel(model);
              }}
              theme={theme}
              compact={compact}
            />
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {t("handoff.receivingModelLine", {
                target: targetProvider
                  ? `${targetProvider}${targetModel ? `/${targetModel}` : ""}`
                  : t("handoff.defaultTarget", { target: defaultTargetLabel }),
              })}
            </Text>
          )}

          {briefingMode === "manual" ? (
            <TextField
              label={t("handoff.manualBriefingLabel")}
              value={customBriefing}
              placeholder={t("handoff.manualBriefingPlaceholder")}
              multiline
              minHeight={108}
              onChangeText={setCustomBriefing}
              theme={theme}
            />
          ) : (
            <TextField
              label={t("handoff.nextFocusLabel")}
              value={taskInput}
              placeholder={t("handoff.nextFocusPlaceholder")}
              multiline
              minHeight={56}
              onChangeText={setTaskInput}
              theme={theme}
            />
          )}

          {briefingMode === "reset" ? (
            <ToggleRow
              title={t("handoff.archiveSubsessionsTitle")}
              description={t("handoff.archiveSubsessionsHint")}
              value={archiveSubsessions}
              onLabel={t("handoff.stateOn")}
              offLabel={t("handoff.stateOff")}
              theme={theme}
              onValueChange={setArchiveSubsessions}
            />
          ) : (
            <ToggleRow
              title={t("handoff.archiveSourceTitle")}
              description={t("handoff.archiveSourceHint")}
              value={archiveSource}
              onLabel={t("handoff.stateOn")}
              offLabel={t("handoff.stateOff")}
              theme={theme}
              onValueChange={setArchiveSource}
            />
          )}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            {briefingMode !== "reset" ? (
              <ActionButton
                label={
                  forceResetMutation.isPending
                    ? t("handoff.forceResettingButton")
                    : t("handoff.forceResetButton")
                }
                variant="secondary"
                disabled={isBusy}
                theme={theme}
                onPress={() => forceResetMutation.mutate()}
              />
            ) : null}
            <ActionButton
              label={
                handoffMutation.isPending
                  ? briefingMode === "reset"
                    ? t("handoff.forceResettingButton")
                    : t("handoff.executingButton")
                  : briefingMode === "reset"
                    ? t("handoff.forceResetButton")
                    : t("handoff.handoffAction", { title: selectedAgent.title.slice(0, 28) })
              }
              variant="primary"
              disabled={isBusy}
              theme={theme}
              onPress={() => handoffMutation.mutate()}
            />
          </View>
        </View>
      ) : null}
    </SectionCard>
  );
}
