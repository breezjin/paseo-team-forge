import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  buildSessionTrees,
  formatCompactTokens,
  formatCostUsd,
  formatDurationMs,
  type DashboardAgentSession,
  type DashboardEvent,
  type DashboardEventKind,
  type DashboardRosterMember,
  type DashboardStreamMessage,
  type DashboardWorkspaceSummary,
  type SessionTreeNode,
} from "../shared/dashboard";
import {
  dashboardEventsSubscription,
  getSessionDashboardRpc,
} from "../shared/rpc";
import { useTeamForgeI18n } from "./i18n";
import { ActionButton, ErrorBanner, SectionCard, SourceBadge } from "./ui-parts";

type DashboardFilter = "all" | "running" | "attention" | "teamForge";

export interface SessionDashboardViewProps {
  workspaceId?: string;
  theme: PluginTheme;
  compact: boolean;
  onOpenAgent?: (agentId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onRequestHandoff?: (agentId: string, workspaceId: string) => void;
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

interface SessionNodeCardProps {
  node: SessionTreeNode;
  theme: PluginTheme;
  compact: boolean;
  nowMs: number;
  formatRelativeTime: (iso: string | null) => string;
  formatStatusLabel: (status: string) => string;
  onOpenAgent?: (agentId: string) => void;
  onRequestHandoff?: (agentId: string, workspaceId: string) => void;
}

function SessionNodeCard({
  node,
  theme,
  compact,
  nowMs,
  formatRelativeTime,
  formatStatusLabel,
  onOpenAgent,
  onRequestHandoff,
}: SessionNodeCardProps) {
  const { t } = useTeamForgeI18n();
  const { session: baseSession, relation, depth, children } = node;

  // Overlay Paseo's reactive per-agent client state for 0ms status/attention reactivity
  const liveAgent = useAgent(baseSession.id);
  const session: DashboardAgentSession = liveAgent
    ? {
        ...baseSession,
        status: liveAgent.status,
        title: liveAgent.title ?? baseSession.title,
        provider: liveAgent.provider ?? baseSession.provider,
        model: liveAgent.model ?? baseSession.model,
        requiresAttention:
          liveAgent.requiresAttention ||
          baseSession.pendingPermissionCount > 0 ||
          liveAgent.status === "error",
        attentionReason: liveAgent.attentionReason ?? baseSession.attentionReason,
        backgroundWorkCount: liveAgent.backgroundWork.count,
        lastActivityAt: liveAgent.lastActivityAt ?? liveAgent.updatedAt ?? baseSession.lastActivityAt,
      }
    : baseSession;

  const statusColor = getStatusColor(
    session.status,
    session.requiresAttention,
    session.pendingPermissionCount,
    theme,
  );
  const isRunning = session.status === "running" || session.status === "initializing";
  const isHandoffNode = relation === "handoff" || session.handoffGeneration > 1;
  const isSubagentNode =
    relation === "subagent" || (Boolean(session.parentAgentId) && !session.handoffFromAgentId);

  const runningElapsedMs =
    isRunning && session.activeTurnStartedAt
      ? Math.max(0, nowMs - Date.parse(session.activeTurnStartedAt))
      : null;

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
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 5,
                  backgroundColor: statusColor,
                }}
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

            {runningElapsedMs !== null ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name="Clock" size={11} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
                  {t("dashboard.runningElapsed", { duration: formatDurationMs(runningElapsedMs) })}
                </Text>
              </View>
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
              nowMs={nowMs}
              formatRelativeTime={formatRelativeTime}
              formatStatusLabel={formatStatusLabel}
              onOpenAgent={onOpenAgent}
              onRequestHandoff={onRequestHandoff}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function SessionDashboardView({
  workspaceId,
  theme,
  compact,
  onOpenAgent,
  onOpenWorkspace,
  onRequestHandoff,
}: SessionDashboardViewProps) {
  const { t } = useTeamForgeI18n();
  const queryClient = useQueryClient();
  const getDashboard = useRpc(getSessionDashboardRpc);

  const [filter, setFilter] = useState<DashboardFilter>("all");
  const [selectedWorkspaceFilter, setSelectedWorkspaceFilter] = useState<string>("all");
  const [includeBackground, setIncludeBackground] = useState(true);
  const [liveEvents, setLiveEvents] = useState<DashboardEvent[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queryKey = useMemo(
    () => ["teamForge", "dashboard", workspaceId ?? "global", includeBackground] as const,
    [workspaceId, includeBackground],
  );

  // Reactive Paseo client agent counts so state transitions trigger immediate snapshot refreshes
  const liveAllRefs = useAgents(
    workspaceId ? { where: (a) => a.workspaceId === workspaceId } : undefined,
  );
  const liveRunningRefs = useAgents({
    where: (a) =>
      (!workspaceId || a.workspaceId === workspaceId) &&
      (a.status === "running" || a.status === "initializing"),
  });
  const liveAttentionRefs = useAgents({
    where: (a) =>
      (!workspaceId || a.workspaceId === workspaceId) &&
      a.status !== "closed" &&
      (a.requiresAttention || a.status === "error"),
  });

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
        includeClosed: true,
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

  const sessions = dashboardQuery.data?.sessions ?? [];

  // Tick every 1 second only while at least one session is actively running
  const hasRunningSessions =
    liveRunningRefs.length > 0 ||
    sessions.some((s) => s.status === "running" || s.status === "initializing");

  useEffect(() => {
    if (!hasRunningSessions) return;
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [hasRunningSessions]);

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
      attentionSessions: Math.max(base?.attentionSessions ?? 0, liveAttentionRefs.length),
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

    return groups;
  }, [
    dashboardQuery.data?.workspaces,
    filteredSessions,
    workspaceId,
    selectedWorkspaceFilter,
    filter,
  ]);

  const formatRelativeTime = useCallback(
    (iso: string | null): string => {
      if (!iso) return "";
      const parsed = Date.parse(iso);
      if (!Number.isFinite(parsed)) return "";
      const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
      if (diffSec < 10) return t("dashboard.justNow");
      if (diffSec < 60) return t("dashboard.secondsAgo", { count: diffSec });
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return t("dashboard.minutesAgo", { count: diffMin });
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return t("dashboard.hoursAgo", { count: diffHour });
      return t("dashboard.daysAgo", { count: Math.floor(diffHour / 24) });
    },
    [nowMs, t],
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

  const renderRosterStrip = (roster: DashboardRosterMember[]) => {
    if (roster.length === 0) return null;

    return (
      <View style={{ gap: 8 }}>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "700",
            textTransform: "uppercase",
            letterSpacing: 0.4,
          }}
        >
          {t("dashboard.rosterActivityTitle")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {roster.map((member) => {
            const isRunning = member.runningSessionCount > 0;
            const isActive = member.activeSessionCount > 0;
            const dotColor = isRunning
              ? theme.colors.accent
              : isActive
                ? theme.colors.statusSuccess
                : theme.colors.foregroundMuted;

            return (
              <View
                key={member.id}
                style={{
                  backgroundColor: isRunning ? theme.colors.surface2 : theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: isRunning
                    ? theme.colors.accent
                    : isActive
                      ? theme.colors.statusSuccess
                      : theme.colors.border,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  minWidth: compact ? "47%" : 175,
                  flexGrow: compact ? 1 : 0,
                  gap: 4,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: dotColor,
                      }}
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
                      {member.role}
                    </Text>
                  </View>
                  <SourceBadge
                    label={
                      member.source === "global"
                        ? t("workspace.badgeGlobal")
                        : member.source === "override"
                          ? t("workspace.badgeOverride")
                          : t("workspace.badgeLocal")
                    }
                    variant={member.source}
                    theme={theme}
                  />
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 11,
                      flexShrink: 1,
                    }}
                  >
                    {member.provider}/{member.model}
                  </Text>
                  <Text
                    style={{
                      color: dotColor,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    {isRunning
                      ? t("dashboard.rosterRunning", { count: member.runningSessionCount })
                      : isActive
                        ? t("dashboard.rosterActive", { count: member.activeSessionCount })
                        : t("dashboard.rosterStandby")}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  };

  const renderActivityFeed = () => (
    <SectionCard
      title={t("dashboard.activityFeedTitle")}
      subtitle={t("dashboard.activityFeedSubtitle")}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: streamColor,
            }}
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
        <View style={{ gap: 8 }}>
          {mergedEvents.slice(0, 25).map((evt) => {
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
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  opacity: pressed && onOpenAgent ? 0.8 : 1,
                  gap: 3,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                    <Icon name={pres.icon} size={13} color={pres.color} />
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "700",
                        flexShrink: 1,
                      }}
                    >
                      {t(pres.labelKey as never)}
                    </Text>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                    {formatClockTime(evt.timestamp)}
                  </Text>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{ color: theme.colors.foregroundMuted, fontSize: 11, flexShrink: 1 }}
                  >
                    {evt.agentTitle ?? evt.agentId.slice(0, 8)}
                    {evt.teamName ? ` • ${evt.teamName}` : ""}
                  </Text>
                  {evt.durationMs !== null ? (
                    <Text
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 10,
                        fontWeight: "600",
                      }}
                    >
                      {formatDurationMs(evt.durationMs)}
                    </Text>
                  ) : null}
                </View>

                {evt.detail ? (
                  <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {evt.detail}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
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
    {
      key: "closed",
      count: liveSummary.closedSessions,
      color: theme.colors.border,
      label: t("dashboard.statusClosed"),
    },
  ];

  return (
    <View style={{ gap: 14 }}>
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

      {/* Live Status & Filter Toolbar */}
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
          {/* Stream Status Chip */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: streamColor,
              borderRadius: 999,
              paddingHorizontal: 10,
              paddingVertical: 4,
            }}
          >
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: streamColor,
              }}
            />
            <Text style={{ color: streamColor, fontSize: 11, fontWeight: "700" }}>
              {streamLabel}
            </Text>
          </View>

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
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  borderRadius: 999,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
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

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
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

      {/* Workspace Selector Pills in Global Multi-Workspace Mode */}
      {!workspaceId && workspacesList.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Pressable
            onPress={() => setSelectedWorkspaceFilter("all")}
            style={{
              backgroundColor:
                selectedWorkspaceFilter === "all" ? theme.colors.surface2 : theme.colors.surface0,
              borderWidth: 1,
              borderColor:
                selectedWorkspaceFilter === "all" ? theme.colors.accent : theme.colors.border,
              borderRadius: 7,
              paddingHorizontal: 10,
              paddingVertical: 5,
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
                  borderRadius: 7,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                  {ws.name}
                </Text>
                {ws.runningCount > 0 ? (
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: theme.colors.accent,
                    }}
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Visual KPI Strip */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {/* Running KPI */}
        <View
          style={{
            flex: 1,
            minWidth: compact ? "46%" : 155,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor:
              liveSummary.runningSessions > 0 ? theme.colors.accent : theme.colors.border,
            borderTopWidth: 3,
            borderTopColor: theme.colors.accent,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("dashboard.kpiRunning")}
            </Text>
            <Icon name="Activity" size={14} color={theme.colors.accent} />
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 24, fontWeight: "800" }}>
            {liveSummary.runningSessions}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {!workspaceId
              ? t("dashboard.kpiWorkspaces", { count: liveSummary.activeWorkspaces })
              : t("dashboard.filterTeamForge", { count: liveSummary.teamForgeSessions })}
          </Text>
        </View>

        {/* Attention KPI */}
        <View
          style={{
            flex: 1,
            minWidth: compact ? "46%" : 155,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor:
              liveSummary.attentionSessions > 0 ? theme.colors.statusWarning : theme.colors.border,
            borderTopWidth: 3,
            borderTopColor:
              liveSummary.errorSessions > 0
                ? theme.colors.statusDanger
                : theme.colors.statusWarning,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("dashboard.kpiAttention")}
            </Text>
            <Icon
              name="AlertTriangle"
              size={14}
              color={
                liveSummary.errorSessions > 0
                  ? theme.colors.statusDanger
                  : theme.colors.statusWarning
              }
            />
          </View>
          <Text
            style={{
              color:
                liveSummary.attentionSessions > 0
                  ? theme.colors.statusWarning
                  : theme.colors.foreground,
              fontSize: 24,
              fontWeight: "800",
            }}
          >
            {liveSummary.attentionSessions}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {t("dashboard.statusError")}: {liveSummary.errorSessions}
          </Text>
        </View>

        {/* Active Sessions & Subagents KPI */}
        <View
          style={{
            flex: 1,
            minWidth: compact ? "46%" : 155,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderTopWidth: 3,
            borderTopColor: theme.colors.statusSuccess,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("dashboard.kpiSessions")}
            </Text>
            <Icon name="Users" size={14} color={theme.colors.statusSuccess} />
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 24, fontWeight: "800" }}>
            {liveSummary.totalSessions}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {t("dashboard.kpiSubagents", { count: liveSummary.subagentSessions })}
          </Text>
        </View>

        {/* Turns & Handoffs KPI */}
        <View
          style={{
            flex: 1,
            minWidth: compact ? "46%" : 155,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderTopWidth: 3,
            borderTopColor: theme.colors.foregroundMuted,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("dashboard.kpiTurns")}
            </Text>
            <Icon name="ArrowRightLeft" size={14} color={theme.colors.foregroundMuted} />
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 24, fontWeight: "800" }}>
            {liveSummary.totalTurns}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {t("dashboard.kpiHandoffs", { count: liveSummary.handoffChains })}
          </Text>
        </View>

        {/* Tokens / Cost KPI */}
        {liveSummary.totalTokens > 0 || liveSummary.totalCostUsd > 0 ? (
          <View
            style={{
              flex: 1,
              minWidth: compact ? "46%" : 155,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderTopWidth: 3,
              borderTopColor: theme.colors.accent,
              borderRadius: 10,
              padding: 12,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("dashboard.kpiTokens")}
              </Text>
              <Icon name="Cpu" size={14} color={theme.colors.accent} />
            </View>
            <Text style={{ color: theme.colors.foreground, fontSize: 22, fontWeight: "800" }}>
              {formatCompactTokens(liveSummary.totalTokens)}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {liveSummary.totalCostUsd > 0 ? formatCostUsd(liveSummary.totalCostUsd) : "—"}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Segmented Visual Status Health Bar */}
      {liveSummary.totalSessions > 0 ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 10,
            padding: 12,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "700" }}>
              {t("dashboard.distributionTitle")}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {liveSummary.totalSessions}
            </Text>
          </View>

          <View
            style={{
              flexDirection: "row",
              height: 10,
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

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
            {distributionSegments.map((seg) => (
              <View key={seg.key} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: seg.color,
                  }}
                />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {seg.label}: {seg.count}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Main Content Grid: Workspace Operations & Session Flow + Live Activity Feed */}
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          alignItems: "flex-start",
          gap: 14,
        }}
      >
        {/* Left/Primary Column: Workspace Cards, Roster Matrix, Topology Trees */}
        <View style={{ flex: compact ? undefined : 2, width: compact ? "100%" : undefined, gap: 14 }}>
          {workspaceGroups.length === 0 ? (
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
            workspaceGroups.map((group) => {
              const ws = group.workspace;
              const title = ws ? ws.name : t("dashboard.unassignedWorkspace");
              const subtitle = ws?.teamName
                ? `${ws.teamName}${ws.orchestratorProvider && ws.orchestratorModel ? ` • ${ws.orchestratorProvider}/${ws.orchestratorModel}` : ""}`
                : t("dashboard.noTeamConfigured");

              return (
                <SectionCard
                  key={ws?.workspaceId ?? "unassigned"}
                  title={title}
                  subtitle={subtitle}
                  trailing={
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
                      {!workspaceId && ws && onOpenWorkspace ? (
                        <ActionButton
                          label={t("dashboard.openWorkspace")}
                          compact
                          theme={theme}
                          onPress={() => onOpenWorkspace(ws.workspaceId)}
                        />
                      ) : null}
                    </View>
                  }
                  theme={theme}
                >
                  {ws?.inheritanceChain && ws.inheritanceChain.length > 1 ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {t("workspace.inheritanceChainLabel", {
                        chain: ws.inheritanceChain.join(" → "),
                      })}
                    </Text>
                  ) : null}

                  {/* Team Specialist Roster Activity Matrix */}
                  {ws && ws.roster.length > 0 ? renderRosterStrip(ws.roster) : null}

                  {/* Session Topology Tree */}
                  <View style={{ gap: 8 }}>
                    <Text
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: "700",
                        textTransform: "uppercase",
                        letterSpacing: 0.4,
                      }}
                    >
                      {t("dashboard.topologyTitle")} ({group.sessions.length})
                    </Text>

                    {group.trees.length === 0 ? (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        {t("dashboard.noSessionsHint")}
                      </Text>
                    ) : (
                      <View style={{ gap: 10 }}>
                        {group.trees.map((rootNode) => (
                          <SessionNodeCard
                            key={rootNode.session.id}
                            node={rootNode}
                            theme={theme}
                            compact={compact}
                            nowMs={nowMs}
                            formatRelativeTime={formatRelativeTime}
                            formatStatusLabel={formatStatusLabel}
                            onOpenAgent={onOpenAgent}
                            onRequestHandoff={onRequestHandoff}
                          />
                        ))}
                      </View>
                    )}
                  </View>
                </SectionCard>
              );
            })
          )}
        </View>

        {/* Right/Secondary Column: Real-Time Activity Timeline */}
        <View style={{ flex: compact ? undefined : 1, width: compact ? "100%" : undefined }}>
          {renderActivityFeed()}
        </View>
      </View>
    </View>
  );
}
