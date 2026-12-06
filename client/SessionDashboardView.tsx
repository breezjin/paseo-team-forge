import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  buildSessionTrees,
  formatCompactTokens,
  formatCostUsd,
  formatDurationMs,
  hasEffectiveAttention,
  isPendingFinishedSubsession,
  isStaleFinishedSubsession,
  type DashboardAgentSession,
  type DashboardEvent,
  type DashboardEventKind,
  type DashboardStreamMessage,
  type DashboardWorkspaceSummary,
  type SessionTreeNode,
} from "../shared/dashboard";
import {
  dashboardEventsSubscription,
  getSessionDashboardRpc,
} from "../shared/rpc";
import { useTeamForgeI18n } from "./i18n";
import { PulsingDot, TeamFlowGraph, type FlowDensity } from "./TeamFlowGraph";
import {
  classifyFlowSessionStatus,
  isAcknowledgedCompletedFlowStatus,
  withAlpha,
} from "../shared/flow-graph";
import { ActionButton, ErrorBanner, SectionCard, SourceBadge } from "./ui-parts";

type DashboardFilter = "all" | "running" | "attention" | "teamForge";

export interface SessionDashboardViewProps {
  workspaceId?: string;
  theme: PluginTheme;
  compact: boolean;
  onOpenAgent?: (agentId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onRequestHandoff?: (agentId: string, workspaceId: string) => void;
  onRequestForceResetHandoff?: (agentId: string | null, workspaceId: string) => void;
  forceResetting?: boolean;
}

function pickPrimaryOrchestratorId(sessions: readonly DashboardAgentSession[]): string | null {
  const candidates = sessions.filter(
    (s) => !s.background && s.status !== "closed" && !s.parentAgentId && !s.matchedMemberId,
  );
  if (candidates.length === 0) return null;
  const rank = (status: string): number => {
    if (status === "running") return 0;
    if (status === "initializing") return 1;
    if (status === "idle") return 2;
    return 3;
  };
  const sorted = [...candidates].sort((a, b) => {
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    const bTime = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
    const aTime = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
    return bTime - aTime;
  });
  return sorted[0]?.id ?? null;
}

function getStatusColor(
  status: string,
  requiresAttention: boolean,
  pendingPermissionCount: number,
  theme: PluginTheme,
): string {
  if (status === "error") return theme.colors.statusDanger;
  if (pendingPermissionCount > 0) return theme.colors.statusWarning;
  if (status === "running" || status === "initializing") return theme.colors.accent;
  if (requiresAttention) return theme.colors.statusWarning;
  if (status === "idle") return theme.colors.statusSuccess;
  return theme.colors.foregroundMuted;
}

function getContextBarColor(pct: number, theme: PluginTheme): string {
  if (pct >= 85) return theme.colors.statusDanger;
  if (pct >= 65) return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getEventPresentation(
  kind: DashboardEventKind,
  theme: PluginTheme,
): { icon: string; color: string; labelKey: string } {
  switch (kind) {
    case "agent_created":
      return { icon: "Sparkles", color: theme.colors.accent, labelKey: "dashboard.eventAgentCreated" };
    case "turn_started":
      return { icon: "Play", color: theme.colors.accent, labelKey: "dashboard.eventTurnStarted" };
    case "turn_completed":
      return { icon: "CheckCircle2", color: theme.colors.statusSuccess, labelKey: "dashboard.eventTurnCompleted" };
    case "turn_failed":
      return { icon: "AlertTriangle", color: theme.colors.statusDanger, labelKey: "dashboard.eventTurnFailed" };
    case "turn_canceled":
      return { icon: "Pause", color: theme.colors.foregroundMuted, labelKey: "dashboard.eventTurnCanceled" };
    case "permission_requested":
      return { icon: "ShieldAlert", color: theme.colors.statusWarning, labelKey: "dashboard.eventPermissionRequested" };
    case "permission_resolved":
      return { icon: "CheckCircle2", color: theme.colors.statusSuccess, labelKey: "dashboard.eventPermissionResolved" };
    case "handoff_executed":
      return { icon: "ArrowRightLeft", color: theme.colors.accent, labelKey: "dashboard.eventHandoffExecuted" };
    case "agent_closed":
      return { icon: "XCircle", color: theme.colors.foregroundMuted, labelKey: "dashboard.eventAgentClosed" };
    case "agent_archived":
      return { icon: "Archive", color: theme.colors.foregroundMuted, labelKey: "dashboard.eventAgentArchived" };
  }
}

/**
 * Isolated 1-second elapsed timer leaf so running duration ticks never re-render the dashboard or flow graphs.
 */
const RunningElapsedLabel = memo(function RunningElapsedLabel({
  startedAt,
  detailed = false,
  theme,
}: {
  startedAt: string;
  detailed?: boolean;
  theme: PluginTheme;
}) {
  const { t } = useTeamForgeI18n();
  const [elapsedMs, setElapsedMs] = useState(() =>
    Math.max(0, Date.now() - Date.parse(startedAt)),
  );

  useEffect(() => {
    const startMs = Date.parse(startedAt);
    if (!Number.isFinite(startMs)) return;
    setElapsedMs(Math.max(0, Date.now() - startMs));
    const id = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startMs));
    }, 1_000);
    return () => clearInterval(id);
  }, [startedAt]);

  if (detailed) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="Clock" size={11} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
          {t("dashboard.runningElapsed", { duration: formatDurationMs(elapsedMs) })}
        </Text>
      </View>
    );
  }

  return (
    <Text style={{ color: theme.colors.accent, fontSize: 10.5, fontWeight: "700" }}>
      {formatDurationMs(elapsedMs)}
    </Text>
  );
});

interface SessionNodeCardProps {
  node: SessionTreeNode;
  theme: PluginTheme;
  compact: boolean;
  density: FlowDensity;
  formatRelativeTime: (iso: string | null) => string;
  formatStatusLabel: (status: string) => string;
  onOpenAgent?: (agentId: string) => void;
  onRequestHandoff?: (agentId: string, workspaceId: string) => void;
  onRequestForceResetHandoff?: (agentId: string | null, workspaceId: string) => void;
  forceResetting?: boolean;
}

const SessionNodeCard = memo(function SessionNodeCard({
  node,
  theme,
  compact,
  density,
  formatRelativeTime,
  formatStatusLabel,
  onOpenAgent,
  onRequestHandoff,
  onRequestForceResetHandoff,
  forceResetting = false,
}: SessionNodeCardProps) {
  const { t, subsessionFinishedTtlMs } = useTeamForgeI18n();
  const { session: baseSession, relation, depth, children } = node;

  // Overlay Paseo's reactive per-agent client state for 0ms status/attention reactivity
  const liveAgent = useAgent(baseSession.id);
  const session: DashboardAgentSession = liveAgent
    ? (() => {
        const rawAttentionReason = liveAgent.attentionReason ?? baseSession.attentionReason;
        const lastActivityAt =
          liveAgent.lastActivityAt ?? liveAgent.updatedAt ?? baseSession.lastActivityAt;
        const attentionInput = {
          status: liveAgent.status,
          requiresAttention:
            liveAgent.requiresAttention ||
            baseSession.pendingPermissionCount > 0 ||
            liveAgent.status === "error",
          attentionReason: rawAttentionReason,
          attentionTimestamp: baseSession.attentionTimestamp ?? null,
          pendingPermissionCount: baseSession.pendingPermissionCount,
          parentAgentId: liveAgent.parentAgentId ?? baseSession.parentAgentId,
          labels: liveAgent.labels,
          matchedMemberId: baseSession.matchedMemberId,
          handoffFromAgentId: baseSession.handoffFromAgentId,
          lastActivityAt,
          updatedAt: liveAgent.updatedAt ?? baseSession.updatedAt,
        };
        const staleFinished = isStaleFinishedSubsession(
          attentionInput,
          subsessionFinishedTtlMs,
        );
        return {
          ...baseSession,
          status: liveAgent.status,
          title: liveAgent.title ?? baseSession.title,
          provider: liveAgent.provider ?? baseSession.provider,
          model: liveAgent.model ?? baseSession.model,
          requiresAttention: hasEffectiveAttention(attentionInput, subsessionFinishedTtlMs),
          attentionReason: staleFinished ? null : rawAttentionReason,
          backgroundWorkCount: liveAgent.backgroundWork.count,
          lastActivityAt,
        };
      })()
    : baseSession;

  const statusColor = getStatusColor(
    session.status,
    session.requiresAttention,
    session.pendingPermissionCount,
    theme,
  );
  const isRunning = session.status === "running" || session.status === "initializing";
  const isAttention =
    session.status === "error" ||
    session.requiresAttention ||
    session.pendingPermissionCount > 0;
  const isHandoffNode = relation === "handoff" || session.handoffGeneration > 1;
  const isSubagentNode =
    relation === "subagent" || (Boolean(session.parentAgentId) && !session.handoffFromAgentId);

  const runningStartedAt = isRunning ? session.activeTurnStartedAt : null;

  const contextPct = session.usage?.contextUtilizationPct ?? null;
  const contextHeavy = contextPct !== null && contextPct >= 75;
  const totalSessionTokens = session.usage
    ? (session.usage.inputTokens ?? 0) +
      (session.usage.outputTokens ?? 0) +
      (session.usage.cachedInputTokens ?? 0)
    : 0;

  const attentionLabel =
    session.pendingPermissionCount > 0
      ? t("dashboard.attentionPermission", { count: session.pendingPermissionCount })
      : session.status === "error" || session.attentionReason === "error"
        ? t("dashboard.attentionError")
        : session.attentionReason === "finished"
          ? t("dashboard.attentionFinished")
          : session.requiresAttention
            ? t("dashboard.attentionRequired")
            : null;

  const roleLabel = session.matchedMemberRole
    ? session.matchedMemberRole
    : isHandoffNode
      ? t("dashboard.roleHandoff", { generation: session.handoffGeneration })
      : isSubagentNode
        ? t("dashboard.roleSubagent")
        : t("dashboard.roleOrchestrator");

  const connectorColor = relation === "handoff" ? theme.colors.accent : theme.colors.border;
  const isSimple = density === "simple";

  if (isSimple) {
    return (
      <View style={{ gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "stretch" }}>
          {depth > 0 ? (
            <View
              style={{
                width: Math.min(depth, 3) * 14,
                flexDirection: "row",
                justifyContent: "flex-end",
                paddingRight: 4,
              }}
            >
              <View
                style={{
                  width: 10,
                  borderLeftWidth: 1.5,
                  borderBottomWidth: 1.5,
                  borderColor: connectorColor,
                  borderBottomLeftRadius: 5,
                  height: 18,
                  marginTop: 2,
                }}
              />
            </View>
          ) : null}

          <Pressable
            disabled={!onOpenAgent}
            onPress={() => onOpenAgent?.(session.id)}
            style={({ pressed }) => ({
              flex: 1,
              backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
              borderWidth: 1,
              borderColor:
                session.status === "error"
                  ? theme.colors.statusDanger
                  : session.pendingPermissionCount > 0
                    ? theme.colors.statusWarning
                    : isRunning
                      ? theme.colors.accent
                      : theme.colors.border,
              borderLeftWidth: 3,
              borderLeftColor: statusColor,
              borderRadius: 7,
              paddingHorizontal: 9,
              paddingVertical: 6,
              gap: 4,
            })}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <PulsingDot
                  color={statusColor}
                  size={7}
                  active={isRunning || isAttention}
                  ripple={isRunning}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    color: theme.colors.foreground,
                    fontSize: 12,
                    fontWeight: "700",
                    flexShrink: 1,
                  }}
                >
                  {session.title}
                </Text>

                <View
                  style={{
                    backgroundColor: isHandoffNode
                      ? theme.colors.accent
                      : theme.colors.surface1,
                    borderWidth: 1,
                    borderColor: isHandoffNode ? theme.colors.accent : theme.colors.border,
                    borderRadius: 999,
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                  }}
                >
                  <Text
                    style={{
                      color: isHandoffNode
                        ? theme.colors.accentForeground
                        : theme.colors.foregroundMuted,
                      fontSize: 9.5,
                      fontWeight: "700",
                    }}
                  >
                    {roleLabel}
                  </Text>
                </View>

                {attentionLabel ? (
                  <View
                    style={{
                      backgroundColor:
                        session.status === "error"
                          ? theme.colors.statusDanger
                          : theme.colors.statusWarning,
                      borderRadius: 999,
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                    }}
                  >
                    <Text
                      style={{
                        color: theme.colors.accentForeground,
                        fontSize: 9.5,
                        fontWeight: "700",
                      }}
                    >
                      {attentionLabel}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {contextPct !== null ? (
                  <Text
                    style={{
                      color: getContextBarColor(contextPct, theme),
                      fontSize: 10.5,
                      fontWeight: "700",
                    }}
                  >
                    {contextPct}%
                  </Text>
                ) : null}
                {runningStartedAt ? (
                  <RunningElapsedLabel startedAt={runningStartedAt} theme={theme} />
                ) : session.lastActivityAt ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5 }}>
                    {formatRelativeTime(session.lastActivityAt)}
                  </Text>
                ) : null}
                <View
                  style={{
                    backgroundColor: theme.colors.surface1,
                    borderWidth: 1,
                    borderColor: statusColor,
                    borderRadius: 999,
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                  }}
                >
                  <Text style={{ color: statusColor, fontSize: 9.5, fontWeight: "700" }}>
                    {formatStatusLabel(session.status)}
                  </Text>
                </View>
                {onRequestForceResetHandoff &&
                session.workspaceId &&
                !isSubagentNode &&
                session.status !== "closed" ? (
                  <ActionButton
                    label={
                      forceResetting
                        ? t("handoff.forceResettingButton")
                        : t("handoff.forceResetButton")
                    }
                    variant="secondary"
                    compact
                    disabled={forceResetting}
                    theme={theme}
                    onPress={() => onRequestForceResetHandoff(session.id, session.workspaceId!)}
                  />
                ) : null}
                {onRequestHandoff &&
                session.workspaceId &&
                !isSubagentNode &&
                session.status !== "closed" &&
                contextHeavy ? (
                  <ActionButton
                    label={t("dashboard.handoffNow")}
                    variant="primary"
                    compact
                    theme={theme}
                    onPress={() => onRequestHandoff(session.id, session.workspaceId!)}
                  />
                ) : null}
              </View>
            </View>

            {session.lastError ? (
              <Text numberOfLines={1} style={{ color: theme.colors.statusDanger, fontSize: 10.5 }}>
                {session.lastError}
              </Text>
            ) : null}
          </Pressable>
        </View>

        {children.length > 0 ? (
          <View style={{ gap: 5 }}>
            {children.map((child) => (
              <SessionNodeCard
                key={child.session.id}
                node={child}
                theme={theme}
                compact={compact}
                density={density}
                formatRelativeTime={formatRelativeTime}
                formatStatusLabel={formatStatusLabel}
                onOpenAgent={onOpenAgent}
                onRequestHandoff={onRequestHandoff}
                onRequestForceResetHandoff={onRequestForceResetHandoff}
                forceResetting={forceResetting}
              />
            ))}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "stretch" }}>
        {depth > 0 ? (
          <View
            style={{
              width: Math.min(depth, 3) * 18,
              flexDirection: "row",
              justifyContent: "flex-end",
              paddingRight: 4,
            }}
          >
            <View
              style={{
                width: 12,
                borderLeftWidth: 2,
                borderBottomWidth: 2,
                borderColor: connectorColor,
                borderBottomLeftRadius: 6,
                height: 24,
                marginTop: 4,
              }}
            />
          </View>
        ) : null}

        <View
          style={{
            flex: 1,
            backgroundColor: theme.colors.surface0,
            borderWidth: 1,
            borderColor:
              session.status === "error"
                ? theme.colors.statusDanger
                : session.pendingPermissionCount > 0
                  ? theme.colors.statusWarning
                  : isRunning
                    ? theme.colors.accent
                    : theme.colors.border,
            borderLeftWidth: 4,
            borderLeftColor: statusColor,
            borderRadius: 9,
            padding: compact ? 10 : 12,
            gap: 8,
          }}
        >
          {/* Top Header Row */}
          <View
            style={{
              flexDirection: compact ? "column" : "row",
              alignItems: compact ? "flex-start" : "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                flexWrap: "wrap",
                flexShrink: 1,
              }}
            >
              <PulsingDot
                color={statusColor}
                size={9}
                active={isRunning || isAttention}
                ripple={isRunning}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: theme.colors.foreground,
                  fontSize: 13,
                  fontWeight: "700",
                  flexShrink: 1,
                }}
              >
                {session.title}
              </Text>

              {/* Role / Lineage Pill */}
              <View
                style={{
                  backgroundColor: isHandoffNode
                    ? theme.colors.accent
                    : session.matchedMemberRole
                      ? theme.colors.surface2
                      : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: isHandoffNode ? theme.colors.accent : theme.colors.border,
                  borderRadius: 999,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                }}
              >
                <Text
                  style={{
                    color: isHandoffNode
                      ? theme.colors.accentForeground
                      : theme.colors.foreground,
                    fontSize: 10,
                    fontWeight: "700",
                  }}
                >
                  {roleLabel}
                </Text>
              </View>

              {/* Live Status Pill */}
              <View
                style={{
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: statusColor,
                  borderRadius: 999,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                }}
              >
                <Text style={{ color: statusColor, fontSize: 10, fontWeight: "700" }}>
                  {formatStatusLabel(session.status)}
                </Text>
              </View>

              {attentionLabel ? (
                <View
                  style={{
                    backgroundColor:
                      session.status === "error"
                        ? theme.colors.statusDanger
                        : theme.colors.statusWarning,
                    borderRadius: 999,
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                  }}
                >
                  <Text
                    style={{
                      color: theme.colors.accentForeground,
                      fontSize: 10,
                      fontWeight: "700",
                    }}
                  >
                    {attentionLabel}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Quick Actions */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {onRequestForceResetHandoff &&
              session.workspaceId &&
              !isSubagentNode &&
              session.status !== "closed" ? (
                <ActionButton
                  label={
                    forceResetting
                      ? t("handoff.forceResettingButton")
                      : t("handoff.forceResetButton")
                  }
                  variant="secondary"
                  compact
                  disabled={forceResetting}
                  theme={theme}
                  onPress={() => onRequestForceResetHandoff(session.id, session.workspaceId!)}
                />
              ) : null}
              {onRequestHandoff &&
              session.workspaceId &&
              !isSubagentNode &&
              session.status !== "closed" ? (
                <ActionButton
                  label={t("dashboard.handoffNow")}
                  variant={contextHeavy ? "primary" : "secondary"}
                  compact
                  theme={theme}
                  onPress={() => onRequestHandoff(session.id, session.workspaceId!)}
                />
              ) : null}
              {onOpenAgent ? (
                <ActionButton
                  label={t("dashboard.openAgent")}
                  variant="secondary"
                  compact
                  theme={theme}
                  onPress={() => onOpenAgent(session.id)}
                />
              ) : null}
            </View>
          </View>

          {/* Metadata Row */}
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: theme.colors.surface1,
                borderRadius: 5,
                paddingHorizontal: 6,
                paddingVertical: 2,
              }}
            >
              <Icon name="Cpu" size={11} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {session.provider}
                {session.model ? `/${session.model}` : ""}
              </Text>
            </View>

            {runningStartedAt ? (
              <RunningElapsedLabel startedAt={runningStartedAt} detailed theme={theme} />
            ) : session.lastTurnDurationMs !== null ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {t("dashboard.lastTurnDuration", {
                  duration: formatDurationMs(session.lastTurnDurationMs),
                })}
              </Text>
            ) : null}

            {session.turnCount > 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {t("dashboard.turnsLabel", { count: session.turnCount })}
              </Text>
            ) : null}

            {session.backgroundWorkCount > 0 ? (
              <View
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderRadius: 999,
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                }}
              >
                <Text style={{ color: theme.colors.accent, fontSize: 10, fontWeight: "700" }}>
                  {t("dashboard.bgWorkLabel", { count: session.backgroundWorkCount })}
                </Text>
              </View>
            ) : null}

            {session.lastActivityAt ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {formatRelativeTime(session.lastActivityAt)}
              </Text>
            ) : null}
          </View>

          {/* Context Window Bar & Token Telemetry */}
          {contextPct !== null || totalSessionTokens > 0 || (session.usage?.totalCostUsd ?? 0) > 0 ? (
            <View style={{ gap: 5 }}>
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
                    color: contextHeavy ? theme.colors.statusWarning : theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontWeight: contextHeavy ? "700" : "600",
                  }}
                >
                  {contextPct !== null
                    ? t("dashboard.contextLabel", { pct: contextPct })
                    : t("dashboard.kpiTokens")}
                  {contextHeavy ? ` • ${t("dashboard.contextHeavyHint")}` : ""}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {session.usage?.contextWindowUsedTokens != null &&
                  session.usage?.contextWindowMaxTokens != null
                    ? `${formatCompactTokens(session.usage.contextWindowUsedTokens)} / ${formatCompactTokens(session.usage.contextWindowMaxTokens)}`
                    : totalSessionTokens > 0
                      ? `${formatCompactTokens(totalSessionTokens)} tok`
                      : ""}
                  {session.usage?.totalCostUsd && session.usage.totalCostUsd > 0
                    ? ` • ${formatCostUsd(session.usage.totalCostUsd)}`
                    : ""}
                </Text>
              </View>

              {contextPct !== null ? (
                <View
                  style={{
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: theme.colors.surface2,
                    overflow: "hidden",
                  }}
                >
                  <View
                    style={{
                      height: "100%",
                      width: `${Math.max(2, contextPct)}%`,
                      borderRadius: 999,
                      backgroundColor: getContextBarColor(contextPct, theme),
                    }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Inline Error Note */}
          {session.lastError ? (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.statusDanger,
                borderRadius: 6,
                paddingHorizontal: 8,
                paddingVertical: 6,
              }}
            >
              <Text numberOfLines={2} style={{ color: theme.colors.statusDanger, fontSize: 11 }}>
                {session.lastError}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* Recursively render handoff continuations and delegated subagents */}
      {children.length > 0 ? (
        <View style={{ gap: 8 }}>
          {children.map((child) => (
            <SessionNodeCard
              key={child.session.id}
              node={child}
              theme={theme}
              compact={compact}
              density={density}
              formatRelativeTime={formatRelativeTime}
              formatStatusLabel={formatStatusLabel}
              onOpenAgent={onOpenAgent}
              onRequestHandoff={onRequestHandoff}
              onRequestForceResetHandoff={onRequestForceResetHandoff}
              forceResetting={forceResetting}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
});

export function SessionDashboardView({
  workspaceId,
  theme,
  compact,
  onOpenAgent,
  onOpenWorkspace,
  onRequestHandoff,
  onRequestForceResetHandoff,
  forceResetting = false,
}: SessionDashboardViewProps) {
  const { t, subsessionFinishedTtlMs } = useTeamForgeI18n();
  const queryClient = useQueryClient();
  const getDashboard = useRpc(getSessionDashboardRpc);

  const [activeTab, setActiveTab] = useState<"live" | "sessions" | "activity">("live");
  const [viewDensity, setViewDensity] = useState<FlowDensity>("simple");
  const [showCompletedInLive, setShowCompletedInLive] = useState(false);
  const [filter, setFilter] = useState<DashboardFilter>("all");
  const [selectedWorkspaceFilter, setSelectedWorkspaceFilter] = useState<string>("all");
  const [includeBackground, setIncludeBackground] = useState(true);
  const [includeClosed, setIncludeClosed] = useState(true);
  const [expandedClosedWs, setExpandedClosedWs] = useState<Record<string, boolean>>({});
  const [expandedStandbyByWs, setExpandedStandbyByWs] = useState<Record<string, boolean>>({});
  const [showAllEvents, setShowAllEvents] = useState(false);
  const [liveEvents, setLiveEvents] = useState<DashboardEvent[]>([]);
  const [expiryNowMs, setExpiryNowMs] = useState(() => Date.now());

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queryKey = useMemo(
    () =>
      [
        "teamForge",
        "dashboard",
        workspaceId ?? "global",
        includeBackground,
        includeClosed,
        subsessionFinishedTtlMs,
      ] as const,
    [workspaceId, includeBackground, includeClosed, subsessionFinishedTtlMs],
  );

  // Memoized filter objects so useAgents subscriptions remain stable across renders
  const allAgentsFilter = useMemo(
    () => (workspaceId ? { where: (a: { workspaceId?: string | null }) => a.workspaceId === workspaceId } : undefined),
    [workspaceId],
  );
  const runningAgentsFilter = useMemo(
    () => ({
      where: (a: { workspaceId?: string | null; status: string }) =>
        (!workspaceId || a.workspaceId === workspaceId) &&
        (a.status === "running" || a.status === "initializing"),
    }),
    [workspaceId],
  );
  const attentionAgentsFilter = useMemo(
    () => ({
      where: (a: {
        workspaceId?: string | null;
        status: string;
        requiresAttention?: boolean;
        attentionReason?: string | null;
        parentAgentId?: string | null;
        labels?: Readonly<Record<string, string>>;
        lastActivityAt?: string | null;
        updatedAt?: string | null;
      }) =>
        (!workspaceId || a.workspaceId === workspaceId) &&
        hasEffectiveAttention(a, subsessionFinishedTtlMs, expiryNowMs),
    }),
    [workspaceId, subsessionFinishedTtlMs, expiryNowMs],
  );
  const pendingFinishedSubsessionsFilter = useMemo(
    () => ({
      where: (a: {
        workspaceId?: string | null;
        status: string;
        requiresAttention?: boolean;
        attentionReason?: string | null;
        parentAgentId?: string | null;
        labels?: Readonly<Record<string, string>>;
        lastActivityAt?: string | null;
        updatedAt?: string | null;
      }) =>
        (!workspaceId || a.workspaceId === workspaceId) &&
        isPendingFinishedSubsession(a, subsessionFinishedTtlMs, expiryNowMs),
    }),
    [workspaceId, subsessionFinishedTtlMs, expiryNowMs],
  );

  // Reactive Paseo client agent counts so state transitions trigger immediate snapshot refreshes
  const liveAllRefs = useAgents(allAgentsFilter);
  const liveRunningRefs = useAgents(runningAgentsFilter);
  const liveAttentionRefs = useAgents(attentionAgentsFilter);
  const livePendingFinishedRefs = useAgents(pendingFinishedSubsessionsFilter);

  const scheduleRefetch = useCallback(() => {
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void queryClient.invalidateQueries({ queryKey });
    }, 350);
  }, [queryClient, queryKey]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const subscriptionInput = useMemo(
    () => (workspaceId ? { workspaceId } : {}),
    [workspaceId],
  );

  const handleStreamEvent = useCallback(
    (msg: DashboardStreamMessage) => {
      if (msg.type === "event" && msg.event) {
        const incoming = msg.event;
        setLiveEvents((prev) => {
          if (prev.some((e) => e.id === incoming.id)) return prev;
          return [incoming, ...prev].slice(0, 60);
        });
      }
      scheduleRefetch();
    },
    [scheduleRefetch],
  );

  const streamState = useSubscription(
    dashboardEventsSubscription,
    subscriptionInput,
    handleStreamEvent,
  );

  const dashboardQuery = useQuery({
    queryKey,
    queryFn: () =>
      getDashboard({
        ...(workspaceId ? { workspaceId } : {}),
        includeClosed,
        includeBackground,
      }),
    refetchInterval: streamState.status === "live" ? 12_000 : 4_000,
  });

  // Refresh snapshot whenever live client agent counts change
  const clientSig = `${liveAllRefs.length}:${liveRunningRefs.length}:${liveAttentionRefs.length}`;
  const prevClientSigRef = useRef<string>(clientSig);
  useEffect(() => {
    if (prevClientSigRef.current !== clientSig) {
      prevClientSigRef.current = clientSig;
      scheduleRefetch();
    }
  }, [clientSig, scheduleRefetch]);

  const rawSessions = dashboardQuery.data?.sessions ?? [];
  const sessions = useMemo(
    () =>
      subsessionFinishedTtlMs <= 0
        ? rawSessions
        : rawSessions.map((s) => {
            if (!isStaleFinishedSubsession(s, subsessionFinishedTtlMs, expiryNowMs)) {
              return s;
            }
            return {
              ...s,
              requiresAttention: false,
              attentionReason: null,
            };
          }),
    [rawSessions, subsessionFinishedTtlMs, expiryNowMs],
  );

  const hasPendingFinishedSubsession = useMemo(() => {
    if (subsessionFinishedTtlMs <= 0) return false;
    if (livePendingFinishedRefs.length > 0) return true;
    return rawSessions.some((s) =>
      isPendingFinishedSubsession(s, subsessionFinishedTtlMs, expiryNowMs),
    );
  }, [rawSessions, livePendingFinishedRefs.length, subsessionFinishedTtlMs, expiryNowMs]);

  // Lightweight 30s tick ONLY while an unacknowledged finished subsession is awaiting auto-dismiss
  useEffect(() => {
    if (!hasPendingFinishedSubsession || subsessionFinishedTtlMs <= 0) return;
    const timer = setInterval(() => {
      setExpiryNowMs(Date.now());
    }, 30_000);
    return () => clearInterval(timer);
  }, [hasPendingFinishedSubsession, subsessionFinishedTtlMs]);

  // Merge streamed live events with snapshot events, deduplicated by id
  const mergedEvents = useMemo<DashboardEvent[]>(() => {
    const snapshotEvents = dashboardQuery.data?.events ?? [];
    const seen = new Set<string>();
    const combined: DashboardEvent[] = [];
    for (const evt of [...liveEvents, ...snapshotEvents]) {
      if (seen.has(evt.id)) continue;
      seen.add(evt.id);
      combined.push(evt);
    }
    combined.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    return combined.slice(0, 50);
  }, [liveEvents, dashboardQuery.data?.events]);

  const liveSummary = useMemo(() => {
    const base = dashboardQuery.data?.summary;
    const closedSessions = sessions.filter((s) => s.status === "closed").length;
    return {
      totalSessions: base?.totalSessions ?? sessions.length,
      teamForgeSessions: base?.teamForgeSessions ?? 0,
      runningSessions: Math.max(base?.runningSessions ?? 0, liveRunningRefs.length),
      attentionSessions: Math.max(
        sessions.filter(
          (s) =>
            s.status !== "closed" &&
            (s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error"),
        ).length,
        liveAttentionRefs.length,
      ),
      errorSessions: base?.errorSessions ?? 0,
      idleSessions: base?.idleSessions ?? 0,
      closedSessions,
      subagentSessions: base?.subagentSessions ?? 0,
      handoffChains: base?.handoffChains ?? 0,
      totalTurns: base?.totalTurns ?? 0,
      totalTokens: base?.totalTokens ?? 0,
      totalCostUsd: base?.totalCostUsd ?? 0,
      activeWorkspaces: base?.activeWorkspaces ?? 0,
    };
  }, [
    dashboardQuery.data?.summary,
    sessions,
    liveRunningRefs.length,
    liveAttentionRefs.length,
  ]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (!workspaceId && selectedWorkspaceFilter !== "all") {
        if (s.workspaceId !== selectedWorkspaceFilter) return false;
      }
      if (filter === "running") {
        return s.status === "running" || s.status === "initializing";
      }
      if (filter === "attention") {
        return s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error";
      }
      if (filter === "teamForge") {
        return Boolean(s.teamId);
      }
      return true;
    });
  }, [sessions, workspaceId, selectedWorkspaceFilter, filter]);

  const workspaceGroups = useMemo(() => {
    const serverWorkspaces = dashboardQuery.data?.workspaces ?? [];
    const byWsId = new Map<string, DashboardWorkspaceSummary>();
    for (const ws of serverWorkspaces) {
      byWsId.set(ws.workspaceId, ws);
    }

    const sessionsByWs = new Map<string, DashboardAgentSession[]>();
    const unassigned: DashboardAgentSession[] = [];

    for (const s of filteredSessions) {
      if (s.workspaceId) {
        const list = sessionsByWs.get(s.workspaceId) ?? [];
        list.push(s);
        sessionsByWs.set(s.workspaceId, list);
      } else {
        unassigned.push(s);
      }
    }

    const groups: Array<{
      workspace: DashboardWorkspaceSummary | null;
      sessions: DashboardAgentSession[];
      trees: SessionTreeNode[];
    }> = [];

    const orderedWorkspaceIds = new Set<string>();
    for (const ws of serverWorkspaces) {
      if (
        !workspaceId &&
        selectedWorkspaceFilter !== "all" &&
        ws.workspaceId !== selectedWorkspaceFilter
      ) {
        continue;
      }
      const wsSessions = sessionsByWs.get(ws.workspaceId) ?? [];
      const shouldShowEmptyConfigured =
        filter === "all" || (filter === "teamForge" && Boolean(ws.teamId));
      if (wsSessions.length > 0 || (shouldShowEmptyConfigured && (workspaceId || ws.teamId))) {
        orderedWorkspaceIds.add(ws.workspaceId);
        groups.push({
          workspace: ws,
          sessions: wsSessions,
          trees: buildSessionTrees(wsSessions),
        });
      }
    }

    for (const [wsId, wsSessions] of sessionsByWs.entries()) {
      if (orderedWorkspaceIds.has(wsId)) continue;
      groups.push({
        workspace: byWsId.get(wsId) ?? {
          workspaceId: wsId,
          name: wsSessions[0]?.workspaceName ?? wsId.slice(0, 8),
          directory: null,
          branch: null,
          projectName: null,
          teamId: wsSessions[0]?.teamId ?? null,
          teamName: wsSessions[0]?.teamName ?? null,
          inheritanceChain: [],
          orchestratorProvider: null,
          orchestratorModel: null,
          handoffEnabled: false,
          roster: [],
          runningCount: wsSessions.filter((s) => s.status === "running").length,
          attentionCount: wsSessions.filter((s) => s.requiresAttention).length,
          totalSessionCount: wsSessions.length,
        },
        sessions: wsSessions,
        trees: buildSessionTrees(wsSessions),
      });
    }

    if (unassigned.length > 0) {
      groups.push({
        workspace: null,
        sessions: unassigned,
        trees: buildSessionTrees(unassigned),
      });
    }

    // Sort workspaces by urgency: attention > running > active sessions > name
    groups.sort((a, b) => {
      const aAttn = a.sessions.filter(
        (s) =>
          s.status !== "closed" &&
          (s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error"),
      ).length;
      const bAttn = b.sessions.filter(
        (s) =>
          s.status !== "closed" &&
          (s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error"),
      ).length;
      if (bAttn !== aAttn) return bAttn - aAttn;

      const aRun = a.sessions.filter(
        (s) => s.status === "running" || s.status === "initializing",
      ).length;
      const bRun = b.sessions.filter(
        (s) => s.status === "running" || s.status === "initializing",
      ).length;
      if (bRun !== aRun) return bRun - aRun;

      if (b.sessions.length !== a.sessions.length) return b.sessions.length - a.sessions.length;
      return (a.workspace?.name ?? "").localeCompare(b.workspace?.name ?? "");
    });

    return groups;
  }, [
    dashboardQuery.data?.workspaces,
    filteredSessions,
    workspaceId,
    selectedWorkspaceFilter,
    filter,
  ]);

  const urgentAttentionSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.status !== "closed" &&
          (s.pendingPermissionCount > 0 || s.status === "error" || s.requiresAttention),
      ),
    [sessions],
  );

  const { activeGroups, closedGroups, standbyGroups } = useMemo(() => {
    if (workspaceId || selectedWorkspaceFilter !== "all") {
      return {
        activeGroups: workspaceGroups,
        closedGroups: [] as typeof workspaceGroups,
        standbyGroups: [] as typeof workspaceGroups,
      };
    }
    const active: typeof workspaceGroups = [];
    const closed: typeof workspaceGroups = [];
    const standby: typeof workspaceGroups = [];
    for (const g of workspaceGroups) {
      const hasOpenSession = g.sessions.some((s) => s.status !== "closed");
      if (hasOpenSession) {
        active.push(g);
      } else if (g.sessions.length > 0) {
        closed.push(g);
      } else {
        standby.push(g);
      }
    }
    return { activeGroups: active, closedGroups: closed, standbyGroups: standby };
  }, [workspaceGroups, workspaceId, selectedWorkspaceFilter]);

  // Live per-session sets from useAgents() for 0ms completed/acknowledged filtering in Live Flow
  const liveStatusSets = useMemo(
    () => ({
      all: new Set(liveAllRefs.map((r) => r.id)),
      running: new Set(liveRunningRefs.map((r) => r.id)),
      attention: new Set(liveAttentionRefs.map((r) => r.id)),
    }),
    [liveAllRefs, liveRunningRefs, liveAttentionRefs],
  );

  const { liveActiveGroups, liveCompletedSessionCount } = useMemo(() => {
    let completedCount = 0;
    const groupsWithLiveWork: typeof workspaceGroups = [];

    for (const g of workspaceGroups) {
      let hasRunningOrAttention = false;
      for (const s of g.sessions) {
        const effectiveStatus = liveStatusSets.running.has(s.id)
          ? "running"
          : liveStatusSets.attention.has(s.id)
            ? "attention"
            : liveStatusSets.all.has(s.id)
              ? s.status === "closed"
                ? "closed"
                : "idle"
              : classifyFlowSessionStatus(s, {
                  subsessionFinishedTtlMs,
                  nowMs: expiryNowMs,
                });

        if (isAcknowledgedCompletedFlowStatus(effectiveStatus)) {
          completedCount += 1;
        } else if (effectiveStatus === "running" || effectiveStatus === "attention") {
          hasRunningOrAttention = true;
        }
      }
      if (hasRunningOrAttention) {
        groupsWithLiveWork.push(g);
      }
    }

    return {
      liveActiveGroups: groupsWithLiveWork,
      liveCompletedSessionCount: completedCount,
    };
  }, [workspaceGroups, liveStatusSets, subsessionFinishedTtlMs, expiryNowMs]);

  const formatRelativeTime = useCallback(
    (iso: string | null): string => {
      if (!iso) return "";
      const parsed = Date.parse(iso);
      if (!Number.isFinite(parsed)) return "";
      const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
      if (diffSec < 10) return t("dashboard.justNow");
      if (diffSec < 60) return t("dashboard.secondsAgo", { count: diffSec });
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return t("dashboard.minutesAgo", { count: diffMin });
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return t("dashboard.hoursAgo", { count: diffHour });
      return t("dashboard.daysAgo", { count: Math.floor(diffHour / 24) });
    },
    [t],
  );

  const formatStatusLabel = useCallback(
    (status: string): string => {
      switch (status) {
        case "running":
          return t("dashboard.statusRunning");
        case "initializing":
          return t("dashboard.statusInitializing");
        case "idle":
          return t("dashboard.statusIdle");
        case "error":
          return t("dashboard.statusError");
        case "closed":
          return t("dashboard.statusClosed");
        default:
          return status;
      }
    },
    [t],
  );

  if (dashboardQuery.isLoading && !dashboardQuery.data) {
    return (
      <View style={{ minHeight: 220, justifyContent: "center", alignItems: "center" }}>
        <Loading />
      </View>
    );
  }

  const streamColor =
    streamState.status === "live"
      ? theme.colors.statusSuccess
      : streamState.status === "connecting"
        ? theme.colors.statusWarning
        : theme.colors.foregroundMuted;
  const streamLabel =
    streamState.status === "live"
      ? t("dashboard.streamLive")
      : streamState.status === "connecting"
        ? t("dashboard.streamConnecting")
        : t("dashboard.streamOffline");

  const visibleEvents = showAllEvents ? mergedEvents.slice(0, 45) : mergedEvents.slice(0, 20);

  const renderActivityFeed = () => (
    <SectionCard
      title={t("dashboard.activityFeedTitle")}
      subtitle={t("dashboard.activityFeedSubtitle")}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <PulsingDot
            color={streamColor}
            size={7}
            active={streamState.status === "live"}
            ripple
          />
          <Text style={{ color: streamColor, fontSize: 11, fontWeight: "700" }}>
            {streamLabel}
          </Text>
        </View>
      }
      theme={theme}
    >
      {mergedEvents.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {t("dashboard.noEventsYet")}
        </Text>
      ) : (
        <View style={{ gap: 6 }}>
          {visibleEvents.map((evt) => {
            const pres = getEventPresentation(evt.kind, theme);
            return (
              <Pressable
                key={evt.id}
                onPress={onOpenAgent ? () => onOpenAgent(evt.agentId) : undefined}
                style={({ pressed }) => ({
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderLeftWidth: 3,
                  borderLeftColor: pres.color,
                  borderRadius: 7,
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  opacity: pressed && onOpenAgent ? 0.8 : 1,
                  gap: 3,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Icon name={pres.icon} size={13} color={pres.color} />
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "700",
                        flexShrink: 0,
                      }}
                    >
                      {t(pres.labelKey as never)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 11.5,
                        flexShrink: 1,
                      }}
                    >
                      · {evt.agentTitle ?? evt.agentId.slice(0, 8)}
                      {evt.teamName ? ` (${evt.teamName})` : ""}
                    </Text>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5, flexShrink: 0 }}>
                    {evt.durationMs !== null
                      ? `${formatDurationMs(evt.durationMs)} · ${formatClockTime(evt.timestamp)}`
                      : formatClockTime(evt.timestamp)}
                  </Text>
                </View>

                {evt.detail ? (
                  <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {evt.detail}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}

          {mergedEvents.length > 20 ? (
            <Pressable
              onPress={() => setShowAllEvents((prev) => !prev)}
              style={{
                alignSelf: "flex-start",
                paddingVertical: 4,
                paddingHorizontal: 6,
              }}
            >
              <Text style={{ color: theme.colors.accent, fontSize: 11.5, fontWeight: "700" }}>
                {showAllEvents
                  ? t("dashboard.showFewerEvents")
                  : t("dashboard.showMoreEvents", { count: Math.min(45, mergedEvents.length) - 20 })}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </SectionCard>
  );

  const workspacesList = dashboardQuery.data?.workspaces ?? [];
  const totalDistCount = Math.max(1, liveSummary.totalSessions);
  const distributionSegments = [
    {
      key: "running",
      count: liveSummary.runningSessions,
      color: theme.colors.accent,
      label: t("dashboard.statusRunning"),
    },
    {
      key: "error",
      count: liveSummary.errorSessions,
      color: theme.colors.statusDanger,
      label: t("dashboard.statusError"),
    },
    {
      key: "idle",
      count: liveSummary.idleSessions,
      color: theme.colors.statusSuccess,
      label: t("dashboard.statusIdle"),
    },
    ...(includeClosed
      ? [
          {
            key: "closed",
            count: liveSummary.closedSessions,
            color: theme.colors.border,
            label: t("dashboard.statusClosed"),
          },
        ]
      : []),
  ];

  const renderWorkspaceHeaderTrailing = (
    ws: DashboardWorkspaceSummary | null,
    sessions: readonly DashboardAgentSession[],
  ) => {
    const primaryOrchestratorId = pickPrimaryOrchestratorId(sessions);
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        {ws?.branch ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 6,
              paddingHorizontal: 7,
              paddingVertical: 3,
            }}
          >
            <Icon name="GitBranch" size={11} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {ws.branch}
            </Text>
          </View>
        ) : null}
        {ws?.handoffEnabled ? (
          <SourceBadge label={t("handoff.badgeOn")} variant="local" theme={theme} />
        ) : null}
        {ws && onRequestForceResetHandoff ? (
          <ActionButton
            label={
              forceResetting
                ? t("handoff.forceResettingButton")
                : t("handoff.forceResetButton")
            }
            variant="primary"
            compact
            disabled={forceResetting}
            theme={theme}
            onPress={() => onRequestForceResetHandoff(primaryOrchestratorId, ws.workspaceId)}
          />
        ) : null}
        {!workspaceId && ws && onOpenWorkspace ? (
          <ActionButton
            label={t("dashboard.openWorkspace")}
            compact
            theme={theme}
            onPress={() => onOpenWorkspace(ws.workspaceId)}
          />
        ) : null}
      </View>
    );
  };

  /** Full-width Live Dynamic Flow card for Tab 1 (실시간 현황) */
  const renderLiveFlowWorkspaceCard = (group: (typeof workspaceGroups)[number]) => {
    const ws = group.workspace;
    const wsKey = ws?.workspaceId ?? "unassigned";
    const title = ws ? ws.name : t("dashboard.unassignedWorkspace");
    const subtitle = ws?.teamName
      ? `${ws.teamName}${ws.orchestratorProvider && ws.orchestratorModel ? ` • ${ws.orchestratorProvider}/${ws.orchestratorModel}` : ""}`
      : t("dashboard.noTeamConfigured");

    return (
      <SectionCard
        key={wsKey}
        title={title}
        subtitle={subtitle}
        trailing={renderWorkspaceHeaderTrailing(ws, group.sessions)}
        theme={theme}
      >
        <TeamFlowGraph
          workspace={ws}
          sessions={group.sessions}
          trees={group.trees}
          theme={theme}
          compact={compact}
          density={viewDensity}
          showCompleted={showCompletedInLive}
          subsessionFinishedTtlMs={subsessionFinishedTtlMs}
          nowMs={expiryNowMs}
          onOpenAgent={onOpenAgent}
        />
      </SectionCard>
    );
  };

  /** Full-width Organized Session Summary card for Tab 2 (세션 정리), cleanly splitting Active vs Closed */
  const renderSessionSummaryWorkspaceCard = (group: (typeof workspaceGroups)[number]) => {
    const ws = group.workspace;
    const wsKey = ws?.workspaceId ?? "unassigned";
    const title = ws ? ws.name : t("dashboard.unassignedWorkspace");
    const subtitle = ws?.teamName
      ? `${ws.teamName}${ws.orchestratorProvider && ws.orchestratorModel ? ` • ${ws.orchestratorProvider}/${ws.orchestratorModel}` : ""}`
      : t("dashboard.noTeamConfigured");

    const activeSessions = group.sessions.filter((s) => s.status !== "closed");
    const closedSessions = group.sessions.filter((s) => s.status === "closed");
    const activeTrees = buildSessionTrees(activeSessions);
    const closedTrees = buildSessionTrees(closedSessions);

    return (
      <SectionCard
        key={wsKey}
        title={title}
        subtitle={subtitle}
        trailing={renderWorkspaceHeaderTrailing(ws, group.sessions)}
        theme={theme}
      >
        {group.sessions.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {t("dashboard.noSessionsHint")}
          </Text>
        ) : (
          <View style={{ gap: 12 }}>
            {activeTrees.length > 0 ? (
              <View style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: theme.colors.statusSuccess,
                    }}
                  />
                  <Text
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 11.5,
                      fontWeight: "700",
                    }}
                  >
                    {t("dashboard.activeSessionsSection", { count: activeSessions.length })}
                  </Text>
                </View>

                <View style={{ gap: viewDensity === "simple" ? 5 : 8 }}>
                  {activeTrees.map((rootNode) => (
                    <SessionNodeCard
                      key={rootNode.session.id}
                      node={rootNode}
                      theme={theme}
                      compact={compact}
                      density={viewDensity}
                      formatRelativeTime={formatRelativeTime}
                      formatStatusLabel={formatStatusLabel}
                      onOpenAgent={onOpenAgent}
                      onRequestHandoff={onRequestHandoff}
                      onRequestForceResetHandoff={onRequestForceResetHandoff}
                      forceResetting={forceResetting}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {closedTrees.length > 0 ? (
              <View
                style={{
                  gap: viewDensity === "simple" ? 5 : 8,
                  paddingTop: activeTrees.length > 0 ? 10 : 0,
                  borderTopWidth: activeTrees.length > 0 ? 1 : 0,
                  borderTopColor: theme.colors.border,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 1,
                      backgroundColor: theme.colors.foregroundMuted,
                    }}
                  />
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 11.5,
                      fontWeight: "700",
                    }}
                  >
                    {t("dashboard.closedSessionsSection", { count: closedSessions.length })}
                  </Text>
                </View>

                <View style={{ gap: viewDensity === "simple" ? 5 : 8, opacity: 0.78 }}>
                  {closedTrees.map((rootNode) => (
                    <SessionNodeCard
                      key={rootNode.session.id}
                      node={rootNode}
                      theme={theme}
                      compact={compact}
                      density={viewDensity}
                      formatRelativeTime={formatRelativeTime}
                      formatStatusLabel={formatStatusLabel}
                      onOpenAgent={onOpenAgent}
                      onRequestHandoff={onRequestHandoff}
                      onRequestForceResetHandoff={onRequestForceResetHandoff}
                      forceResetting={forceResetting}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        )}
      </SectionCard>
    );
  };

  const renderCollapsibleSecondaryGroups = (mode: "live" | "sessions") => (
    <>
      {/* Closed-Only Workspaces Section (distinct from active & standby) */}
      {closedGroups.length > 0 ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 1,
                backgroundColor: theme.colors.foregroundMuted,
              }}
            />
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 11,
                fontWeight: "700",
                textTransform: "uppercase",
                letterSpacing: 0.4,
              }}
            >
              {t("dashboard.closedWorkspacesTitle", { count: closedGroups.length })}
            </Text>
          </View>

          {closedGroups.map((group) => {
            const ws = group.workspace;
            const wsKey = ws?.workspaceId ?? "unassigned";
            const isOpen = Boolean(expandedClosedWs[wsKey]);

            if (isOpen) {
              return (
                <View key={wsKey} style={{ gap: 4 }}>
                  <Pressable
                    onPress={() =>
                      setExpandedClosedWs((prev) => ({ ...prev, [wsKey]: false }))
                    }
                    style={{ alignSelf: "flex-end", paddingHorizontal: 4 }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                      {t("dashboard.showFewerEvents")} ▴
                    </Text>
                  </Pressable>
                  {mode === "live"
                    ? renderLiveFlowWorkspaceCard(group)
                    : renderSessionSummaryWorkspaceCard(group)}
                </View>
              );
            }

            return (
              <Pressable
                key={wsKey}
                onPress={() =>
                  setExpandedClosedWs((prev) => ({ ...prev, [wsKey]: true }))
                }
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderLeftWidth: 3,
                  borderLeftColor: theme.colors.foregroundMuted,
                  borderColor: theme.colors.border,
                  borderRadius: 9,
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  opacity: pressed ? 0.85 : 0.78,
                })}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                  <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} />
                  <Text
                    numberOfLines={1}
                    style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "700" }}
                  >
                    {ws?.name ?? t("dashboard.unassignedWorkspace")}
                  </Text>
                  {ws?.teamName ? (
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}
                    >
                      · {ws.teamName}
                    </Text>
                  ) : null}
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    backgroundColor: theme.colors.surface2,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: 999,
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                  }}
                >
                  <View
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: 1,
                      backgroundColor: theme.colors.foregroundMuted,
                    }}
                  />
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5, fontWeight: "700" }}>
                    {t("dashboard.statusClosed")} {group.sessions.length}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Compact Standby Workspaces Section */}
      {standbyGroups.length > 0 ? (
        <View style={{ gap: 8 }}>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              fontWeight: "700",
              textTransform: "uppercase",
              letterSpacing: 0.4,
              paddingHorizontal: 2,
            }}
          >
            {t("dashboard.standbyWorkspacesTitle", { count: standbyGroups.length })}
          </Text>

          {standbyGroups.map((group) => {
            const ws = group.workspace;
            const wsKey = ws?.workspaceId ?? "unassigned";
            const isOpen = Boolean(expandedStandbyByWs[wsKey]);

            if (isOpen) {
              return (
                <View key={wsKey} style={{ gap: 4 }}>
                  <Pressable
                    onPress={() =>
                      setExpandedStandbyByWs((prev) => ({ ...prev, [wsKey]: false }))
                    }
                    style={{ alignSelf: "flex-end", paddingHorizontal: 4 }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                      {t("dashboard.showFewerEvents")} ▴
                    </Text>
                  </Pressable>
                  {mode === "live"
                    ? renderLiveFlowWorkspaceCard(group)
                    : renderSessionSummaryWorkspaceCard(group)}
                </View>
              );
            }

            return (
              <Pressable
                key={wsKey}
                onPress={() =>
                  setExpandedStandbyByWs((prev) => ({ ...prev, [wsKey]: true }))
                }
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderStyle: "dashed",
                  borderColor: theme.colors.border,
                  borderRadius: 9,
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  opacity: pressed ? 0.85 : 0.72,
                })}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                  <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} />
                  <Text
                    numberOfLines={1}
                    style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "700" }}
                  >
                    {ws?.name ?? t("dashboard.unassignedWorkspace")}
                  </Text>
                  {ws?.teamName ? (
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}
                    >
                      · {ws.teamName}
                    </Text>
                  ) : null}
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {ws && ws.roster.length > 0 ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {ws.roster.length}
                    </Text>
                  ) : null}
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                    {t("dashboard.rosterStandby")}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </>
  );

  return (
    <View style={{ gap: 12 }}>
      {dashboardQuery.error ? (
        <ErrorBanner
          message={
            dashboardQuery.error instanceof Error
              ? dashboardQuery.error.message
              : String(dashboardQuery.error)
          }
          theme={theme}
        />
      ) : null}

      {/* Unified Compact Live Ops Summary & Filter Bar */}
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 11,
          padding: compact ? 10 : 12,
          gap: 10,
        }}
      >
        {/* Row 1: Live pulse + compact inline KPI counters */}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {/* Live stream badge */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: withAlpha(streamColor, 0.12),
                borderWidth: 1,
                borderColor: withAlpha(streamColor, 0.45),
                borderRadius: 999,
                paddingHorizontal: 9,
                paddingVertical: 4,
              }}
            >
              <PulsingDot
                color={streamColor}
                size={7}
                active={streamState.status === "live"}
                ripple
              />
              <Text style={{ color: streamColor, fontSize: 11, fontWeight: "700" }}>
                {streamLabel}
              </Text>
            </View>

            {/* Compact Running KPI */}
            <Pressable
              onPress={() => setFilter((prev) => (prev === "running" ? "all" : "running"))}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor:
                  liveSummary.runningSessions > 0
                    ? withAlpha(theme.colors.accent, 0.14)
                    : theme.colors.surface0,
                borderWidth: 1,
                borderColor:
                  filter === "running" || liveSummary.runningSessions > 0
                    ? theme.colors.accent
                    : theme.colors.border,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 4,
              }}
            >
              {liveSummary.runningSessions > 0 ? (
                <PulsingDot color={theme.colors.accent} size={6} active ripple={false} />
              ) : null}
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("dashboard.kpiRunning")}
              </Text>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "800" }}>
                {liveSummary.runningSessions}
              </Text>
            </Pressable>

            {/* Compact Attention KPI */}
            <Pressable
              onPress={() => setFilter((prev) => (prev === "attention" ? "all" : "attention"))}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor:
                  liveSummary.attentionSessions > 0
                    ? withAlpha(theme.colors.statusWarning, 0.15)
                    : theme.colors.surface0,
                borderWidth: 1,
                borderColor:
                  filter === "attention" || liveSummary.attentionSessions > 0
                    ? theme.colors.statusWarning
                    : theme.colors.border,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 4,
              }}
            >
              <Icon
                name="AlertTriangle"
                size={12}
                color={
                  liveSummary.errorSessions > 0
                    ? theme.colors.statusDanger
                    : liveSummary.attentionSessions > 0
                      ? theme.colors.statusWarning
                      : theme.colors.foregroundMuted
                }
              />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("dashboard.kpiAttention")}
              </Text>
              <Text
                style={{
                  color:
                    liveSummary.attentionSessions > 0
                      ? theme.colors.statusWarning
                      : theme.colors.foreground,
                  fontSize: 13,
                  fontWeight: "800",
                }}
              >
                {liveSummary.attentionSessions}
              </Text>
            </Pressable>

            {/* Compact Sessions + Subagents KPI */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: theme.colors.surface0,
                borderWidth: 1,
                borderColor: theme.colors.border,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 4,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("dashboard.kpiSessions")}
              </Text>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "800" }}>
                {liveSummary.totalSessions}
              </Text>
              {liveSummary.subagentSessions > 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5 }}>
                  ({t("dashboard.kpiSubagents", { count: liveSummary.subagentSessions })})
                </Text>
              ) : null}
            </View>

            {/* Compact Turns / Tokens / Cost summary */}
            {liveSummary.totalTurns > 0 || liveSummary.totalTokens > 0 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 8,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {t("dashboard.turnsLabel", { count: liveSummary.totalTurns })}
                </Text>
                {liveSummary.totalTokens > 0 ? (
                  <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "700" }}>
                    · {formatCompactTokens(liveSummary.totalTokens)}
                  </Text>
                ) : null}
                {liveSummary.totalCostUsd > 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    · {formatCostUsd(liveSummary.totalCostUsd)}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <ActionButton
              label={includeClosed ? t("dashboard.hideClosed") : t("dashboard.showClosed")}
              compact
              theme={theme}
              onPress={() => setIncludeClosed((prev) => !prev)}
            />
            <ActionButton
              label={
                includeBackground ? t("dashboard.hideBackground") : t("dashboard.showBackground")
              }
              compact
              theme={theme}
              onPress={() => setIncludeBackground((prev) => !prev)}
            />
            <ActionButton
              label={dashboardQuery.isFetching ? t("common.refreshing") : t("common.refresh")}
              compact
              theme={theme}
              onPress={() => void dashboardQuery.refetch()}
            />
          </View>
        </View>

        {/* Slim Inline Status Health Bar */}
        {liveSummary.totalSessions > 0 ? (
          <View
            style={{
              flexDirection: "row",
              height: 5,
              borderRadius: 999,
              overflow: "hidden",
              backgroundColor: theme.colors.surface2,
              gap: 2,
            }}
          >
            {distributionSegments
              .filter((seg) => seg.count > 0)
              .map((seg) => (
                <View
                  key={seg.key}
                  style={{
                    flex: seg.count / totalDistCount,
                    backgroundColor: seg.color,
                    height: "100%",
                  }}
                />
              ))}
          </View>
        ) : null}

        {/* Row 2: Filter chips + Global Workspace Quick Selector */}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {(
              [
                { id: "all", label: t("dashboard.filterAll", { count: liveSummary.totalSessions }) },
                {
                  id: "running",
                  label: t("dashboard.filterRunning", { count: liveSummary.runningSessions }),
                },
                {
                  id: "attention",
                  label: t("dashboard.filterAttention", { count: liveSummary.attentionSessions }),
                },
                {
                  id: "teamForge",
                  label: t("dashboard.filterTeamForge", { count: liveSummary.teamForgeSessions }),
                },
              ] as const
            ).map((item) => {
              const active = filter === item.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => setFilter(item.id)}
                  style={{
                    backgroundColor: active ? theme.colors.accent : theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    borderRadius: 999,
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                  }}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.accentForeground : theme.colors.foreground,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {!workspaceId && workspacesList.length > 1 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
              <Pressable
                onPress={() => setSelectedWorkspaceFilter("all")}
                style={{
                  backgroundColor:
                    selectedWorkspaceFilter === "all" ? theme.colors.surface2 : theme.colors.surface0,
                  borderWidth: 1,
                  borderColor:
                    selectedWorkspaceFilter === "all" ? theme.colors.accent : theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                  {t("dashboard.allWorkspaces")}
                </Text>
              </Pressable>
              {workspacesList.map((ws) => {
                const active = selectedWorkspaceFilter === ws.workspaceId;
                return (
                  <Pressable
                    key={ws.workspaceId}
                    onPress={() => setSelectedWorkspaceFilter(ws.workspaceId)}
                    style={{
                      backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                      borderWidth: 1,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                      borderRadius: 6,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                      {ws.name}
                    </Text>
                    {ws.runningCount > 0 ? (
                      <PulsingDot color={theme.colors.accent} size={5} active ripple={false} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
      </View>

      {/* Action-Needed Spotlight Strip (instant 1-click jump to blocked/errored agents) */}
      {urgentAttentionSessions.length > 0 ? (
        <View
          style={{
            backgroundColor: withAlpha(theme.colors.statusWarning, 0.1),
            borderWidth: 1,
            borderColor: withAlpha(theme.colors.statusWarning, 0.55),
            borderRadius: 10,
            padding: 10,
            gap: 7,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="AlertTriangle" size={14} color={theme.colors.statusWarning} />
            <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "800" }}>
              {t("dashboard.attentionSpotlightTitle", { count: urgentAttentionSessions.length })}
            </Text>
          </View>

          <View style={{ gap: 6 }}>
            {urgentAttentionSessions.slice(0, 4).map((sess) => {
              const isErr = sess.status === "error" || sess.attentionReason === "error";
              const badgeColor = isErr ? theme.colors.statusDanger : theme.colors.statusWarning;
              const reasonText =
                sess.pendingPermissionCount > 0
                  ? t("dashboard.attentionPermission", { count: sess.pendingPermissionCount })
                  : isErr
                    ? t("dashboard.attentionError")
                    : t("dashboard.attentionRequired");

              return (
                <View
                  key={sess.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    backgroundColor: theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: withAlpha(badgeColor, 0.4),
                    borderRadius: 7,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                    <PulsingDot color={badgeColor} size={7} active ripple={false} />
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700", flexShrink: 1 }}
                    >
                      {sess.title}
                    </Text>
                    {sess.workspaceName && !workspaceId ? (
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        · {sess.workspaceName}
                      </Text>
                    ) : null}
                    <View
                      style={{
                        backgroundColor: withAlpha(badgeColor, 0.16),
                        borderRadius: 999,
                        paddingHorizontal: 7,
                        paddingVertical: 1,
                      }}
                    >
                      <Text style={{ color: badgeColor, fontSize: 10.5, fontWeight: "700" }}>
                        {reasonText}
                      </Text>
                    </View>
                  </View>

                  {onOpenAgent ? (
                    <ActionButton
                      label={t("dashboard.openAgent")}
                      compact
                      variant="primary"
                      theme={theme}
                      onPress={() => onOpenAgent(sess.id)}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Sub-Tab Bar: Dedicated Full-Width Views (Live Flow | Sessions | Activity) + Flow Density Toggle */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: compact ? "100%" : 280,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 10,
            padding: 4,
          }}
        >
          {(
            [
              {
                id: "live",
                icon: "Network",
                label: t("dashboard.tabLiveFlow"),
                badge: liveSummary.runningSessions > 0 ? liveSummary.runningSessions : null,
                livePulse: liveSummary.runningSessions > 0,
              },
              {
                id: "sessions",
                icon: "Layers",
                label: t("dashboard.tabSessions"),
                badge: liveSummary.totalSessions,
                livePulse: false,
              },
              {
                id: "activity",
                icon: "Clock",
                label: t("dashboard.tabActivity"),
                badge: mergedEvents.length,
                livePulse: false,
              },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveTab(tab.id)}
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  backgroundColor: active ? theme.colors.accent : "transparent",
                  borderRadius: 7,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                }}
              >
                {tab.livePulse ? (
                  <PulsingDot
                    color={active ? theme.colors.accentForeground : theme.colors.accent}
                    size={6}
                    active
                    ripple={false}
                  />
                ) : (
                  <Icon
                    name={tab.icon}
                    size={13}
                    color={active ? theme.colors.accentForeground : theme.colors.foregroundMuted}
                  />
                )}
                <Text
                  numberOfLines={1}
                  style={{
                    color: active ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 12,
                    fontWeight: active ? "800" : "600",
                  }}
                >
                  {tab.label}
                </Text>
                {tab.badge !== null ? (
                  <View
                    style={{
                      backgroundColor: active
                        ? withAlpha(theme.colors.accentForeground, 0.2)
                        : theme.colors.surface2,
                      borderRadius: 999,
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                        fontSize: 10,
                        fontWeight: "700",
                      }}
                    >
                      {tab.badge}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Live Completed Toggle + Simple / Detailed Density Switcher */}
        {activeTab === "live" || activeTab === "sessions" ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            {activeTab === "live" && (liveCompletedSessionCount > 0 || showCompletedInLive) ? (
              <Pressable
                onPress={() => setShowCompletedInLive((prev) => !prev)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  backgroundColor: showCompletedInLive
                    ? withAlpha(theme.colors.accent, 0.14)
                    : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: showCompletedInLive
                    ? theme.colors.accent
                    : theme.colors.border,
                  borderRadius: 9,
                  paddingHorizontal: 9,
                  paddingVertical: 6,
                }}
              >
                <Icon
                  name={showCompletedInLive ? "Eye" : "EyeOff"}
                  size={12}
                  color={showCompletedInLive ? theme.colors.accent : theme.colors.foregroundMuted}
                />
                <Text
                  style={{
                    color: showCompletedInLive ? theme.colors.accent : theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontWeight: "700",
                  }}
                >
                  {showCompletedInLive
                    ? t("dashboard.hideCompletedToggle", { count: liveCompletedSessionCount })
                    : t("dashboard.showCompletedToggle", { count: liveCompletedSessionCount })}
                </Text>
              </Pressable>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                borderRadius: 9,
                padding: 3,
              }}
            >
              {(
                [
                  { id: "simple", label: t("dashboard.flowDensitySimple") },
                  { id: "detailed", label: t("dashboard.flowDensityDetailed") },
                ] as const
              ).map((mode) => {
                const active = viewDensity === mode.id;
                return (
                  <Pressable
                    key={mode.id}
                    onPress={() => setViewDensity(mode.id)}
                    style={{
                      backgroundColor: active ? theme.colors.surface2 : "transparent",
                      borderWidth: 1,
                      borderColor: active ? theme.colors.accent : "transparent",
                      borderRadius: 6,
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: active ? "700" : "600",
                      }}
                    >
                      {mode.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </View>

      {/* Full-Width Sub-Tab Content */}
      {activeTab === "live" ? (
        <View style={{ gap: 12 }}>
          {showCompletedInLive ? (
            activeGroups.length === 0 && closedGroups.length === 0 && standbyGroups.length === 0 ? (
              <SectionCard
                title={t("dashboard.noSessionsTitle")}
                subtitle={t("dashboard.noSessionsHint")}
                theme={theme}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Icon name="Activity" size={16} color={theme.colors.foregroundMuted} />
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    {streamLabel}
                  </Text>
                </View>
              </SectionCard>
            ) : (
              <>
                {activeGroups.map(renderLiveFlowWorkspaceCard)}
                {renderCollapsibleSecondaryGroups("live")}
              </>
            )
          ) : liveActiveGroups.length === 0 ? (
            <SectionCard
              title={
                liveCompletedSessionCount > 0
                  ? t("dashboard.liveAllCaughtUpTitle")
                  : t("dashboard.noSessionsTitle")
              }
              subtitle={
                liveCompletedSessionCount > 0
                  ? t("dashboard.liveAllCaughtUpBody")
                  : t("dashboard.noSessionsHint")
              }
              theme={theme}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Icon
                    name={liveCompletedSessionCount > 0 ? "CheckCircle2" : "Activity"}
                    size={16}
                    color={
                      liveCompletedSessionCount > 0
                        ? theme.colors.statusSuccess
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    {streamLabel}
                  </Text>
                </View>

                {liveCompletedSessionCount > 0 ? (
                  <ActionButton
                    label={t("dashboard.showCompletedToggle", { count: liveCompletedSessionCount })}
                    variant="secondary"
                    compact
                    theme={theme}
                    onPress={() => setShowCompletedInLive(true)}
                  />
                ) : null}
              </View>
            </SectionCard>
          ) : (
            liveActiveGroups.map(renderLiveFlowWorkspaceCard)
          )}
        </View>
      ) : activeTab === "sessions" ? (
        <View style={{ gap: 12 }}>
          {activeGroups.length === 0 && closedGroups.length === 0 && standbyGroups.length === 0 ? (
            <SectionCard
              title={t("dashboard.noSessionsTitle")}
              subtitle={t("dashboard.noSessionsHint")}
              theme={theme}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="Activity" size={16} color={theme.colors.foregroundMuted} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {streamLabel}
                </Text>
              </View>
            </SectionCard>
          ) : (
            <>
              {activeGroups.map(renderSessionSummaryWorkspaceCard)}
              {renderCollapsibleSecondaryGroups("sessions")}
            </>
          )}
        </View>
      ) : (
        renderActivityFeed()
      )}
    </View>
  );
}
