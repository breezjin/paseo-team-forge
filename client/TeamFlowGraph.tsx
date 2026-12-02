import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import type {
  DashboardAgentSession,
  DashboardWorkspaceSummary,
  SessionTreeNode,
} from "../shared/dashboard";
import {
  buildWorkspaceFlowModel,
  classifyFlowSessionStatus,
  computeBranchConnectorLayout,
  filterWorkspaceFlowModel,
  withAlpha,
  type FlowNodeStatus,
  type WorkspaceFlowModel,
} from "../shared/flow-graph";
import { useTeamForgeI18n } from "./i18n";
import { SourceBadge } from "./ui-parts";

export type FlowDensity = "simple" | "detailed";

const PACKET_DOT_SIZE = 6;
const PACKET_HALO_SIZE = 12;

/**
 * Module-level ref-counted shared animation clocks.
 *
 * Instead of spawning dozens of concurrent Animated.loop timers (one per dot,
 * card, and branch), the entire dashboard shares at most TWO lightweight clocks:
 * 1) `pulseClock`: breathing opacity & dot pulse (0 -> 1 -> 0)
 * 2) `packetClock`: linear traveling signal packet phase (0 -> 1)
 *
 * Each clock starts on the first active subscriber and stops immediately when
 * the last subscriber unmounts or goes idle.
 */
interface SharedClock {
  value: Animated.Value;
  subscribers: number;
  loop: Animated.CompositeAnimation | null;
  createLoop: (val: Animated.Value) => Animated.CompositeAnimation;
}

function createSharedClock(
  createLoop: (val: Animated.Value) => Animated.CompositeAnimation,
): SharedClock {
  return {
    value: new Animated.Value(0),
    subscribers: 0,
    loop: null,
    createLoop,
  };
}

const pulseClock = createSharedClock((val) =>
  Animated.loop(
    Animated.sequence([
      Animated.timing(val, {
        toValue: 1,
        duration: 950,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: false,
      }),
      Animated.timing(val, {
        toValue: 0,
        duration: 950,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: false,
      }),
    ]),
  ),
);

const packetClock = createSharedClock((val) =>
  Animated.loop(
    Animated.timing(val, {
      toValue: 1,
      duration: 1800,
      easing: Easing.linear,
      useNativeDriver: false,
    }),
  ),
);

function useSharedClock(clock: SharedClock, active: boolean): Animated.Value {
  useEffect(() => {
    if (!active) return;
    clock.subscribers += 1;
    if (clock.subscribers === 1 && !clock.loop) {
      clock.value.setValue(0);
      clock.loop = clock.createLoop(clock.value);
      clock.loop.start();
    }
    return () => {
      clock.subscribers = Math.max(0, clock.subscribers - 1);
      if (clock.subscribers === 0 && clock.loop) {
        clock.loop.stop();
        clock.loop = null;
        clock.value.stopAnimation();
        clock.value.setValue(0);
      }
    };
  }, [clock, active]);

  return clock.value;
}

// Pre-built shared interpolations so PulsingDot never allocates per-frame interpolators
const SHARED_DOT_OPACITY = pulseClock.value.interpolate({
  inputRange: [0, 1],
  outputRange: [0.55, 1],
});
const SHARED_RING_OPACITY = pulseClock.value.interpolate({
  inputRange: [0, 0.7, 1],
  outputRange: [0.65, 0.18, 0],
});
const SHARED_RING_SCALE = pulseClock.value.interpolate({
  inputRange: [0, 1],
  outputRange: [0.75, 1.35],
});
const SHARED_HALO_OPACITY = pulseClock.value.interpolate({
  inputRange: [0, 1],
  outputRange: [0.22, 0.75],
});

function formatModelLabel(provider: string | null, model: string | null): string | null {
  if (provider && model) return `${provider}/${model}`;
  return model || provider || null;
}

/**
 * Reusable pulsing indicator dot driven by the single shared pulseClock.
 * Zero extra timers, zero box-shadow repaints.
 */
export const PulsingDot = memo(function PulsingDot({
  color,
  size = 8,
  active = false,
  ripple = true,
}: {
  color: string;
  size?: number;
  active?: boolean;
  ripple?: boolean;
}) {
  useSharedClock(pulseClock, active);

  if (!active) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        }}
      />
    );
  }

  const ringSize = Math.round(size * 2.1);
  const ringOffset = -Math.round((ringSize - size) / 2);

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      {ripple ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: ringOffset,
            top: ringOffset,
            width: ringSize,
            height: ringSize,
            borderRadius: ringSize / 2,
            borderWidth: 1.5,
            borderColor: color,
            opacity: SHARED_RING_OPACITY,
            transform: [{ scale: SHARED_RING_SCALE }],
          }}
        />
      ) : null}
      <Animated.View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          opacity: SHARED_DOT_OPACITY,
        }}
      />
    </View>
  );
});

/**
 * Lightweight luminous packet traveling from Orchestrator stem -> vertical spine -> specialist branch.
 * Driven by the single shared `packetClock` (no per-branch timers, no expensive box-shadow).
 * Uses a windowed sub-range `[startT, endT]` to stagger multiple branches cleanly with 0 extra loops.
 */
const SignalPacket = memo(function SignalPacket({
  clock,
  staggerIndex,
  junctionY,
  targetY,
  stem,
  branchLen,
  dotColor,
  glowColor,
}: {
  clock: Animated.Value;
  staggerIndex: number;
  junctionY: number;
  targetY: number;
  stem: number;
  branchLen: number;
  dotColor: string;
  glowColor: string;
}) {
  const { translateX, translateY, opacity } = useMemo(() => {
    // Stagger start slightly across branches while staying inside [0, 1]
    const offset = (staggerIndex % 3) * 0.1;
    const startT = offset;
    const span = 0.68;
    const arrivalT = Math.min(0.96, startT + span);
    const fadeOutT = Math.min(1, arrivalT + 0.04);

    const verticalDelta = Math.abs(targetY - junctionY);
    const totalDistance = Math.max(1, stem + verticalDelta + branchLen);
    const t1 = startT + ((arrivalT - startT) * stem) / totalDistance;
    const t2 = startT + ((arrivalT - startT) * (stem + verticalDelta)) / totalDistance;

    const hasVertical = verticalDelta > 1 && t2 > t1 + 0.005;

    const posInput: number[] = [];
    const xOut: number[] = [];
    const yOut: number[] = [];

    if (startT > 0) {
      posInput.push(0);
      xOut.push(0);
      yOut.push(junctionY);
    }

    posInput.push(startT, t1);
    xOut.push(0, stem);
    yOut.push(junctionY, junctionY);

    if (hasVertical) {
      posInput.push(t2);
      xOut.push(stem);
      yOut.push(targetY);
    }

    posInput.push(arrivalT);
    xOut.push(stem + branchLen);
    yOut.push(targetY);

    if (arrivalT < 1) {
      posInput.push(1);
      xOut.push(stem + branchLen);
      yOut.push(targetY);
    }

    const opInput: number[] = [];
    const opOut: number[] = [];
    if (startT > 0) {
      opInput.push(0, startT);
      opOut.push(0, 0);
    } else {
      opInput.push(0);
      opOut.push(0);
    }
    const fadeInT = Math.min(arrivalT - 0.01, startT + 0.05);
    opInput.push(fadeInT, arrivalT);
    opOut.push(1, 1);
    if (fadeOutT < 1) {
      opInput.push(fadeOutT, 1);
      opOut.push(0, 0);
    } else {
      opInput.push(1);
      opOut.push(0);
    }

    return {
      translateX: clock.interpolate({ inputRange: posInput, outputRange: xOut }),
      translateY: clock.interpolate({ inputRange: posInput, outputRange: yOut }),
      opacity: clock.interpolate({ inputRange: opInput, outputRange: opOut }),
    };
  }, [clock, staggerIndex, junctionY, targetY, stem, branchLen]);

  const halfHalo = Math.floor(PACKET_HALO_SIZE / 2);

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: -halfHalo,
        top: -halfHalo,
        width: PACKET_HALO_SIZE,
        height: PACKET_HALO_SIZE,
        borderRadius: halfHalo,
        backgroundColor: withAlpha(glowColor, 0.28),
        alignItems: "center",
        justifyContent: "center",
        opacity,
        transform: [{ translateX }, { translateY }],
      }}
    >
      <View
        style={{
          width: PACKET_DOT_SIZE,
          height: PACKET_DOT_SIZE,
          borderRadius: PACKET_DOT_SIZE / 2,
          backgroundColor: dotColor,
          borderWidth: 1,
          borderColor: glowColor,
        }}
      />
    </Animated.View>
  );
});

/**
 * Pixel-exact orthogonal connector bus between Orchestrator (left) and Specialist stack (right).
 * Draws an unbroken vertical spine, status-highlighted paths for both running and attention nodes,
 * a central junction hub, per-branch horizontal arms + terminal pins, and traveling signal packets.
 */
const FlowConnectors = memo(function FlowConnectors({
  theme,
  packetClockValue,
  junctionY,
  stem,
  branchLen,
  branches,
  centers,
  rootRunning,
}: {
  theme: PluginTheme;
  packetClockValue: Animated.Value;
  junctionY: number;
  stem: number;
  branchLen: number;
  branches: Array<{ id: string; status: FlowNodeStatus }>;
  centers: Record<string, number>;
  rootRunning: boolean;
}) {
  const positioned = branches.filter((b) => centers[b.id] !== undefined);
  if (positioned.length === 0) return null;

  const ys = positioned.map((b) => centers[b.id]!);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const runningNodes = positioned.filter((b) => b.status === "running");
  const attentionNodes = positioned.filter((b) => b.status === "attention");
  const hasAnyRunning = runningNodes.length > 0;
  const hasAnyAttention = attentionNodes.length > 0;

  const activeColor = theme.colors.accent;
  const attentionColor = theme.colors.statusWarning;
  const successColor = theme.colors.statusSuccess;
  const baseLineColor = withAlpha(theme.colors.foregroundMuted, 0.34);

  // Deduplicated highlighted vertical spine spans for attention and running paths
  let attnMinY = junctionY;
  let attnMaxY = junctionY;
  for (const node of attentionNodes) {
    const cy = centers[node.id]!;
    if (cy < attnMinY) attnMinY = cy;
    if (cy > attnMaxY) attnMaxY = cy;
  }

  let activeMinY = junctionY;
  let activeMaxY = junctionY;
  for (const node of runningNodes) {
    const cy = centers[node.id]!;
    if (cy < activeMinY) activeMinY = cy;
    if (cy > activeMaxY) activeMaxY = cy;
  }

  const allDimmed =
    positioned.every((b) => b.status === "standby" || b.status === "closed") && !rootRunning;
  const stemHeight = hasAnyRunning ? 2 : hasAnyAttention || rootRunning ? 1.5 : 1;
  const stemColor = hasAnyRunning
    ? withAlpha(activeColor, 0.85)
    : hasAnyAttention
      ? withAlpha(attentionColor, 0.8)
      : rootRunning
        ? withAlpha(activeColor, 0.55)
        : baseLineColor;

  const hubColor = hasAnyRunning
    ? activeColor
    : hasAnyAttention
      ? attentionColor
      : rootRunning
        ? withAlpha(activeColor, 0.7)
        : withAlpha(theme.colors.foregroundMuted, 0.5);

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        width: stem + branchLen,
      }}
    >
      {/* Full unbroken base vertical spine */}
      {positioned.length > 1 && maxY > minY ? (
        <View
          style={{
            position: "absolute",
            left: stem - 0.5,
            top: minY,
            height: maxY - minY,
            width: 1,
            backgroundColor: allDimmed
              ? withAlpha(theme.colors.foregroundMuted, 0.25)
              : baseLineColor,
          }}
        />
      ) : null}

      {/* Highlighted attention vertical spine (connects attention branches cleanly to Orchestrator) */}
      {hasAnyAttention && attnMaxY > attnMinY + 0.5 ? (
        <View
          style={{
            position: "absolute",
            left: stem - 0.75,
            top: attnMinY,
            height: attnMaxY - attnMinY,
            width: 1.5,
            backgroundColor: withAlpha(attentionColor, 0.72),
            borderRadius: 1,
          }}
        />
      ) : null}

      {/* Highlighted active running vertical spine (drawn above attention/base) */}
      {hasAnyRunning && activeMaxY > activeMinY + 0.5 ? (
        <View
          style={{
            position: "absolute",
            left: stem - 1,
            top: activeMinY,
            height: activeMaxY - activeMinY,
            width: 2,
            backgroundColor: withAlpha(activeColor, 0.82),
            borderRadius: 1,
          }}
        />
      ) : null}

      {/* Left stem from Orchestrator right edge to spine */}
      {allDimmed ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            top: junctionY - 0.5,
            width: stem,
            height: 0,
            borderTopWidth: 1,
            borderColor: baseLineColor,
            borderStyle: "dashed",
          }}
        />
      ) : (
        <View
          style={{
            position: "absolute",
            left: 0,
            top: junctionY - stemHeight / 2,
            width: stem,
            height: stemHeight,
            backgroundColor: stemColor,
          }}
        />
      )}

      {/* Horizontal arm + terminal connector pin for every branch */}
      {positioned.map((branch) => {
        const centerY = centers[branch.id]!;
        const isStandby = branch.status === "standby";
        const isClosed = branch.status === "closed";
        const isAttention = branch.status === "attention";
        const isRunning = branch.status === "running";
        const isIdle = branch.status === "idle";
        const isDashed = isStandby || isClosed;

        const armHeight = isRunning ? 2 : isAttention ? 1.5 : 1;
        const armColor = isRunning
          ? withAlpha(activeColor, 0.85)
          : isAttention
            ? withAlpha(attentionColor, 0.8)
            : isIdle
              ? withAlpha(successColor, 0.45)
              : isClosed
                ? withAlpha(theme.colors.foregroundMuted, 0.28)
                : withAlpha(theme.colors.foregroundMuted, 0.34);

        const pinSize = isRunning || isAttention ? 5.5 : 4;
        const pinColor = isRunning
          ? activeColor
          : isAttention
            ? attentionColor
            : isIdle
              ? withAlpha(successColor, 0.75)
              : withAlpha(theme.colors.foregroundMuted, 0.45);

        return (
          <View
            key={branch.id}
            style={{
              position: "absolute",
              left: stem,
              top: centerY - 4,
              width: branchLen,
              height: 8,
            }}
          >
            {isDashed ? (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 2,
                  top: 3.5,
                  height: 0,
                  borderTopWidth: 1,
                  borderColor: armColor,
                  borderStyle: "dashed",
                }}
              />
            ) : (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 1,
                  top: 4 - armHeight / 2,
                  height: armHeight,
                  backgroundColor: armColor,
                }}
              />
            )}

            {/* Terminal connection pin at branch card edge */}
            <View
              style={{
                position: "absolute",
                right: -pinSize / 2 + 1,
                top: 4 - pinSize / 2,
                width: pinSize,
                height: pinSize,
                borderRadius: pinSize / 2,
                backgroundColor: pinColor,
              }}
            />
          </View>
        );
      })}

      {/* Central junction hub anchor at (stem, junctionY) */}
      {positioned.length > 1 ? (
        <View
          style={{
            position: "absolute",
            left: stem - 3,
            top: junctionY - 3,
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: hubColor,
          }}
        />
      ) : null}

      {/* Lightweight traveling packets for running branches (cap at 6 packets max for large teams) */}
      {runningNodes.slice(0, 6).map((branch, idx) => (
        <SignalPacket
          key={`pkt:${branch.id}`}
          clock={packetClockValue}
          staggerIndex={idx}
          junctionY={junctionY}
          targetY={centers[branch.id]!}
          stem={stem}
          branchLen={branchLen}
          dotColor={theme.colors.foreground}
          glowColor={activeColor}
        />
      ))}
    </View>
  );
});

function ContextMiniBar({
  pct,
  theme,
}: {
  pct: number | null;
  theme: PluginTheme;
}) {
  if (pct === null) return null;
  const fillColor =
    pct >= 75
      ? theme.colors.statusDanger
      : pct >= 55
        ? theme.colors.statusWarning
        : theme.colors.statusSuccess;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 1 }}>
      <View
        style={{
          flex: 1,
          height: 3.5,
          borderRadius: 999,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            width: `${Math.max(4, Math.min(100, pct))}%`,
            height: "100%",
            borderRadius: 999,
            backgroundColor: fillColor,
          }}
        />
      </View>
      <Text
        style={{
          color: pct >= 75 ? fillColor : theme.colors.foregroundMuted,
          fontSize: 9.5,
          fontWeight: pct >= 75 ? "700" : "600",
        }}
      >
        {pct}%
      </Text>
    </View>
  );
}

/**
 * Status badge on each flow node: pulsing dot (running), ! (attention), ✓ (idle), muted pill (closed), or dimmed label (standby).
 */
const FlowStatusIndicator = memo(function FlowStatusIndicator({
  status,
  theme,
  standbyLabel,
  closedLabel,
}: {
  status: FlowNodeStatus;
  theme: PluginTheme;
  standbyLabel: string;
  closedLabel: string;
}) {
  if (status === "standby") {
    return (
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 10,
          fontWeight: "600",
        }}
      >
        {standbyLabel}
      </Text>
    );
  }

  if (status === "closed") {
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 3,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 999,
          paddingHorizontal: 6,
          paddingVertical: 1.5,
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
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 9.5,
            fontWeight: "700",
          }}
        >
          {closedLabel}
        </Text>
      </View>
    );
  }

  if (status === "running") {
    return <PulsingDot color={theme.colors.accent} size={8} active ripple />;
  }

  const tone =
    status === "attention" ? theme.colors.statusWarning : theme.colors.statusSuccess;

  return (
    <View
      style={{
        width: 17,
        height: 17,
        borderRadius: 9,
        backgroundColor: withAlpha(tone, 0.18),
        borderWidth: 1,
        borderColor: withAlpha(tone, 0.55),
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: tone,
          fontSize: 10,
          fontWeight: "800",
          lineHeight: 12,
        }}
      >
        {status === "attention" ? "!" : "✓"}
      </Text>
    </View>
  );
});

/**
 * Lightweight node wrapper with a single opacity-only border ring for active/attention states.
 * Zero animated box-shadow blur repaints -> smooth 60fps scrolling & interaction.
 */
function AnimatedFlowCardShell({
  status,
  isRoot = false,
  delegating = false,
  dense = false,
  theme,
  width,
  onPress,
  accessibilityLabel,
  children,
}: {
  status: FlowNodeStatus;
  isRoot?: boolean;
  delegating?: boolean;
  dense?: boolean;
  theme: PluginTheme;
  width: number;
  onPress?: () => void;
  accessibilityLabel: string;
  children: React.ReactNode;
}) {
  const isRunning = status === "running";
  const isAttention = status === "attention";
  const isStandby = status === "standby";
  const isClosed = status === "closed";
  const glowColor = isAttention ? theme.colors.statusWarning : theme.colors.accent;

  const borderColor = isRunning
    ? theme.colors.accent
    : isAttention
      ? theme.colors.statusWarning
      : isClosed
        ? withAlpha(theme.colors.foregroundMuted, 0.35)
        : delegating
          ? withAlpha(theme.colors.accent, 0.75)
          : isRoot
            ? withAlpha(theme.colors.accent, 0.55)
            : theme.colors.border;

  const radius = dense ? 8 : 9;
  const baseCardStyle = {
    width,
    backgroundColor: isRunning
      ? theme.colors.surface2
      : isClosed
        ? theme.colors.surface1
        : theme.colors.surface0,
    borderWidth: isRunning || isAttention ? 1.25 : 1,
    borderLeftWidth: isClosed ? 3 : isRunning || isAttention ? 1.25 : 1,
    borderLeftColor: isClosed ? theme.colors.foregroundMuted : borderColor,
    borderStyle: isStandby ? ("dashed" as const) : ("solid" as const),
    borderColor,
    borderRadius: radius,
    paddingHorizontal: dense ? 8 : 10,
    paddingVertical: dense ? 5 : 7,
    gap: dense ? 2 : 4,
    opacity: isStandby ? 0.52 : isClosed ? 0.72 : 1,
  };

  const innerCard = onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [baseCardStyle, pressed ? { opacity: 0.84 } : null]}
    >
      {children}
    </Pressable>
  ) : (
    <View accessibilityLabel={accessibilityLabel} style={baseCardStyle}>
      {children}
    </View>
  );

  if (!isRunning && !isAttention) {
    return innerCard;
  }

  return (
    <View style={{ position: "relative" }}>
      {/* Single opacity-only breathing ring (no shadowRadius / no scale reflow) */}
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: -2,
          bottom: -2,
          left: -2,
          right: -2,
          borderRadius: radius + 2,
          borderWidth: 1.5,
          borderColor: withAlpha(glowColor, 0.75),
          backgroundColor: withAlpha(glowColor, 0.08),
          opacity: SHARED_HALO_OPACITY,
        }}
      />
      {innerCard}
    </View>
  );
}

/**
 * Tiny reactive hook bridge so a session-backed node reflects live client status immediately.
 */
const LiveStatusProbe = memo(function LiveStatusProbe({
  sessionId,
  matchedMemberId,
  handoffFromAgentId,
  pendingPermissionCount,
  attentionTimestamp,
  subsessionFinishedTtlMs,
  nowMs,
  onStatus,
}: {
  sessionId: string;
  matchedMemberId: string | null;
  handoffFromAgentId: string | null;
  pendingPermissionCount: number;
  attentionTimestamp: string | null;
  subsessionFinishedTtlMs: number;
  nowMs: number;
  onStatus: (sessionId: string, status: FlowNodeStatus) => void;
}) {
  const liveAgent = useAgent(sessionId);

  useEffect(() => {
    if (!liveAgent) return;
    const nextStatus = classifyFlowSessionStatus(
      {
        status: liveAgent.status,
        requiresAttention: liveAgent.requiresAttention,
        attentionReason: liveAgent.attentionReason,
        attentionTimestamp,
        pendingPermissionCount,
        parentAgentId: liveAgent.parentAgentId,
        labels: liveAgent.labels,
        matchedMemberId,
        handoffFromAgentId,
        lastActivityAt: liveAgent.lastActivityAt,
        updatedAt: liveAgent.updatedAt,
      },
      { subsessionFinishedTtlMs, nowMs },
    );
    onStatus(sessionId, nextStatus);
  }, [
    sessionId,
    liveAgent?.status,
    liveAgent?.requiresAttention,
    liveAgent?.attentionReason,
    liveAgent?.parentAgentId,
    liveAgent?.labels,
    liveAgent?.lastActivityAt,
    liveAgent?.updatedAt,
    matchedMemberId,
    handoffFromAgentId,
    pendingPermissionCount,
    attentionTimestamp,
    subsessionFinishedTtlMs,
    nowMs,
    onStatus,
  ]);

  return null;
});

export interface TeamFlowGraphProps {
  workspace: DashboardWorkspaceSummary | null;
  sessions: DashboardAgentSession[];
  trees: SessionTreeNode[];
  theme: PluginTheme;
  compact: boolean;
  density?: FlowDensity;
  showCompleted?: boolean;
  subsessionFinishedTtlMs?: number;
  nowMs?: number;
  onOpenAgent?: (agentId: string) => void;
}

export const TeamFlowGraph = memo(function TeamFlowGraph({
  workspace,
  sessions,
  trees,
  theme,
  compact,
  density = "simple",
  showCompleted = true,
  subsessionFinishedTtlMs = 0,
  nowMs,
  onOpenAgent,
}: TeamFlowGraphProps) {
  const { t } = useTeamForgeI18n();
  const effectiveNowMs = nowMs ?? Date.now();

  const sessionById = useMemo(() => {
    const map = new Map<string, DashboardAgentSession>();
    for (const s of sessions) {
      map.set(s.id, s);
    }
    return map;
  }, [sessions]);

  const baseModel = useMemo(
    () =>
      buildWorkspaceFlowModel({
        workspace,
        sessions,
        trees,
        orchestratorLabel: t("dashboard.roleOrchestrator"),
        subsessionFinishedTtlMs,
        nowMs: effectiveNowMs,
      }),
    [workspace, sessions, trees, t, subsessionFinishedTtlMs, effectiveNowMs],
  );

  // Instant client-side status overrides from useAgent() subscriptions
  const [liveOverrides, setLiveOverrides] = useState<Record<string, FlowNodeStatus>>({});

  const handleLiveStatus = useCallback((sessionId: string, nextStatus: FlowNodeStatus) => {
    setLiveOverrides((prev) => {
      if (prev[sessionId] === nextStatus) return prev;
      return { ...prev, [sessionId]: nextStatus };
    });
  }, []);

  const liveModel = useMemo<WorkspaceFlowModel>(() => {
    const branches = baseModel.branches.map((b) => {
      const override = b.sessionId ? liveOverrides[b.sessionId] : undefined;
      return override ? { ...b, status: override } : b;
    });
    const rootOverride = baseModel.root.sessionId
      ? liveOverrides[baseModel.root.sessionId]
      : undefined;
    const runningBranches = branches.filter((b) => b.status === "running").length;
    const attentionBranches = branches.filter((b) => b.status === "attention").length;
    const closedBranches = branches.filter((b) => b.status === "closed").length;
    const rootStatus = rootOverride ?? baseModel.root.status;

    return {
      root: {
        ...baseModel.root,
        status: rootStatus,
        delegating: runningBranches > 0,
        runningCount: (rootStatus === "running" ? 1 : 0) + runningBranches,
        attentionCount: (rootStatus === "attention" ? 1 : 0) + attentionBranches,
        closedCount: (rootStatus === "closed" ? 1 : 0) + closedBranches,
      },
      branches,
      hasActiveFlow:
        rootStatus === "running" ||
        rootStatus === "attention" ||
        runningBranches > 0 ||
        attentionBranches > 0,
    };
  }, [baseModel, liveOverrides]);

  const { model } = useMemo(
    () => filterWorkspaceFlowModel(liveModel, { showCompleted }),
    [liveModel, showCompleted],
  );

  const isSimple = density === "simple";
  const rowGap = isSimple ? 5 : 7;
  const defaultRowHeight = isSimple ? 34 : 72;

  // Deterministic height-only measurements keyed by density + branchId (immune to stale RNW onLayout.y)
  const [branchHeights, setBranchHeights] = useState<Record<string, number>>({});

  const handleBranchHeight = useCallback((heightKey: string, height: number) => {
    if (height <= 0) return;
    setBranchHeights((prev) => {
      if (prev[heightKey] !== undefined && Math.abs(prev[heightKey] - height) < 0.5) {
        return prev;
      }
      return { ...prev, [heightKey]: height };
    });
  }, []);

  // Subscribe to shared ref-counted clocks ONLY when active
  const hasRunningBranch = model.branches.some((b) => b.status === "running");
  useSharedClock(pulseClock, model.hasActiveFlow);
  const packetClockVal = useSharedClock(packetClock, hasRunningBranch);

  const { centers, junctionY } = useMemo(() => {
    const heightsForDensity: Record<string, number> = {};
    const ids: string[] = [];
    for (const b of model.branches) {
      ids.push(b.id);
      const measured = branchHeights[`${density}:${b.id}`];
      if (measured && measured > 0) {
        heightsForDensity[b.id] = measured;
      }
    }
    return computeBranchConnectorLayout(ids, heightsForDensity, rowGap, defaultRowHeight);
  }, [model.branches, branchHeights, density, rowGap, defaultRowHeight]);

  // Subscribe LiveStatusProbe on liveModel (pre-filter) so an idle session resuming to running reappears in 0ms
  const probeSessionIds = useMemo(() => {
    const ids = new Set<string>();
    if (liveModel.root.sessionId && liveModel.root.status !== "closed") {
      ids.add(liveModel.root.sessionId);
    }
    for (const b of liveModel.branches) {
      if (b.sessionId && b.status !== "closed") {
        ids.add(b.sessionId);
      }
    }
    return [...ids];
  }, [liveModel.root.sessionId, liveModel.root.status, liveModel.branches]);

  if (model.branches.length === 0 && !model.root.sessionId && !workspace?.orchestratorModel) {
    return null;
  }

  const stem = isSimple ? 20 : 24;
  const branchLen = isSimple ? 22 : 26;
  const rootWidth = isSimple
    ? compact
      ? 132
      : 156
    : compact
      ? 158
      : 192;
  const branchWidth = isSimple
    ? compact
      ? 172
      : 212
    : compact
      ? 206
      : 250;
  const standbyLabel = t("dashboard.rosterStandby");
  const closedLabel = t("dashboard.statusClosed");
  const rootModelLabel = formatModelLabel(model.root.provider, model.root.model);
  const idleCount =
    (model.root.status === "idle" ? 1 : 0) +
    model.branches.filter((b) => b.status === "idle").length;
  const standbyCount =
    (model.root.status === "standby" ? 1 : 0) +
    model.branches.filter((b) => b.status === "standby").length;

  return (
    <View style={{ gap: isSimple ? 6 : 8 }}>
      {/* Live status probes for active/non-closed sessions */}
      {probeSessionIds.map((sid) => {
        const meta = sessionById.get(sid);
        return (
          <LiveStatusProbe
            key={sid}
            sessionId={sid}
            matchedMemberId={meta?.matchedMemberId ?? null}
            handoffFromAgentId={meta?.handoffFromAgentId ?? null}
            pendingPermissionCount={meta?.pendingPermissionCount ?? 0}
            attentionTimestamp={meta?.attentionTimestamp ?? null}
            subsessionFinishedTtlMs={subsessionFinishedTtlMs}
            nowMs={effectiveNowMs}
            onStatus={handleLiveStatus}
          />
        );
      })}

      {/* Header row with clear status legend pills */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Network" size={13} color={theme.colors.accent} />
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
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {model.root.runningCount > 0 ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: withAlpha(theme.colors.accent, 0.14),
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.accent, 0.45),
                borderRadius: 999,
                paddingHorizontal: 8,
                paddingVertical: 2,
              }}
            >
              <PulsingDot color={theme.colors.accent} size={6} active ripple={false} />
              <Text
                style={{
                  color: theme.colors.accent,
                  fontSize: 10.5,
                  fontWeight: "700",
                }}
              >
                {t("dashboard.rosterRunning", { count: model.root.runningCount })}
              </Text>
            </View>
          ) : null}

          {model.root.attentionCount > 0 ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: withAlpha(theme.colors.statusWarning, 0.14),
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.statusWarning, 0.45),
                borderRadius: 999,
                paddingHorizontal: 8,
                paddingVertical: 2,
              }}
            >
              <Icon name="AlertTriangle" size={10} color={theme.colors.statusWarning} />
              <Text
                style={{
                  color: theme.colors.statusWarning,
                  fontSize: 10.5,
                  fontWeight: "700",
                }}
              >
                {t("dashboard.badgeAttention", { count: model.root.attentionCount })}
              </Text>
            </View>
          ) : null}

          {idleCount > 0 ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: withAlpha(theme.colors.statusSuccess, 0.12),
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.statusSuccess, 0.35),
                borderRadius: 999,
                paddingHorizontal: 7,
                paddingVertical: 2,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: theme.colors.statusSuccess,
                }}
              />
              <Text
                style={{
                  color: theme.colors.statusSuccess,
                  fontSize: 10,
                  fontWeight: "700",
                }}
              >
                {t("dashboard.statusIdle")} {idleCount}
              </Text>
            </View>
          ) : null}

          {model.root.closedCount > 0 ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.border,
                borderRadius: 999,
                paddingHorizontal: 7,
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
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 10,
                  fontWeight: "700",
                }}
              >
                {closedLabel} {model.root.closedCount}
              </Text>
            </View>
          ) : null}

          {standbyCount > 0 ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderStyle: "dashed",
                borderColor: theme.colors.border,
                borderRadius: 999,
                paddingHorizontal: 7,
                paddingVertical: 2,
              }}
            >
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 10,
                  fontWeight: "600",
                }}
              >
                {standbyLabel} {standbyCount}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* Flow Graph Canvas */}
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: model.hasActiveFlow
            ? withAlpha(theme.colors.accent, 0.35)
            : theme.colors.border,
          borderRadius: 10,
          overflow: "hidden",
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: isSimple ? 10 : compact ? 10 : 12,
            paddingVertical: isSimple ? 9 : 11,
            flexGrow: 1,
            alignItems: "center",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
            }}
          >
            {/* Left Column: Orchestrator Root Node */}
            <AnimatedFlowCardShell
              status={model.root.status}
              isRoot
              delegating={model.root.delegating}
              dense={isSimple}
              theme={theme}
              width={rootWidth}
              accessibilityLabel={model.root.title}
              onPress={
                model.root.sessionId && onOpenAgent
                  ? () => onOpenAgent(model.root.sessionId!)
                  : undefined
              }
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 5,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
                  <View
                    style={{
                      width: isSimple ? 17 : 20,
                      height: isSimple ? 17 : 20,
                      borderRadius: 5,
                      backgroundColor: withAlpha(theme.colors.accent, 0.16),
                      borderWidth: 1,
                      borderColor: withAlpha(theme.colors.accent, 0.4),
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="Cpu" size={isSimple ? 10 : 11} color={theme.colors.accent} />
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: theme.colors.foreground,
                      fontSize: isSimple ? 11.5 : 12,
                      fontWeight: "700",
                      flexShrink: 1,
                    }}
                  >
                    {model.root.title}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  {isSimple &&
                  model.root.contextUtilizationPct !== null &&
                  model.root.contextUtilizationPct >= 55 ? (
                    <Text
                      style={{
                        color:
                          model.root.contextUtilizationPct >= 75
                            ? theme.colors.statusDanger
                            : theme.colors.statusWarning,
                        fontSize: 9.5,
                        fontWeight: "700",
                      }}
                    >
                      {model.root.contextUtilizationPct}%
                    </Text>
                  ) : null}
                  <FlowStatusIndicator
                    status={model.root.status}
                    theme={theme}
                    standbyLabel={standbyLabel}
                    closedLabel={closedLabel}
                  />
                </View>
              </View>

              {isSimple ? (
                model.root.subtitle || rootModelLabel ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 10,
                    }}
                  >
                    {model.root.subtitle ?? rootModelLabel}
                  </Text>
                ) : null
              ) : (
                <>
                  {model.root.subtitle ? (
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 10.5,
                      }}
                    >
                      {model.root.subtitle}
                    </Text>
                  ) : null}

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 4,
                    }}
                  >
                    {rootModelLabel ? (
                      <View
                        style={{
                          backgroundColor: theme.colors.surface2,
                          borderRadius: 999,
                          paddingHorizontal: 6,
                          paddingVertical: 1.5,
                          maxWidth: "100%",
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 9.5,
                            fontWeight: "600",
                          }}
                        >
                          {rootModelLabel}
                        </Text>
                      </View>
                    ) : null}
                    {model.root.generation > 1 ? (
                      <SourceBadge
                        label={t("dashboard.roleHandoff", { generation: model.root.generation })}
                        variant="override"
                        theme={theme}
                      />
                    ) : null}
                  </View>

                  <ContextMiniBar pct={model.root.contextUtilizationPct} theme={theme} />
                </>
              )}
            </AnimatedFlowCardShell>

            {/* Center Connector Bus + Right Column Specialist Stack */}
            {model.branches.length > 0 ? (
              <View
                style={{
                  position: "relative",
                  paddingLeft: stem + branchLen,
                }}
              >
                <FlowConnectors
                  theme={theme}
                  packetClockValue={packetClockVal}
                  junctionY={junctionY}
                  stem={stem}
                  branchLen={branchLen}
                  branches={model.branches}
                  centers={centers}
                  rootRunning={model.root.status === "running"}
                />

                <View style={{ gap: rowGap }}>
                  {model.branches.map((branch) => {
                    const modelLabel = formatModelLabel(branch.provider, branch.model);
                    const badgeLabel =
                      branch.source === "global"
                        ? t("workspace.badgeGlobal")
                        : branch.source === "override"
                          ? t("workspace.badgeOverride")
                          : branch.source === "local"
                            ? t("workspace.badgeLocal")
                            : branch.source === "handoff"
                              ? t("dashboard.roleHandoff", { generation: branch.generation })
                              : t("dashboard.roleSubagent");
                    const badgeVariant: "global" | "override" | "local" =
                      branch.source === "global"
                        ? "global"
                        : branch.source === "override" || branch.source === "handoff"
                          ? "override"
                          : "local";

                    const heightKey = `${density}:${branch.id}`;

                    return (
                      <View
                        key={branch.id}
                        onLayout={(event) => {
                          handleBranchHeight(heightKey, event.nativeEvent.layout.height);
                        }}
                      >
                        <AnimatedFlowCardShell
                          status={branch.status}
                          dense={isSimple}
                          theme={theme}
                          width={branchWidth}
                          accessibilityLabel={branch.title}
                          onPress={
                            branch.sessionId && onOpenAgent
                              ? () => onOpenAgent(branch.sessionId!)
                              : undefined
                          }
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 5,
                            }}
                          >
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 5,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: theme.colors.foreground,
                                  fontSize: isSimple ? 11.5 : 12,
                                  fontWeight: "700",
                                  flexShrink: 1,
                                }}
                              >
                                {branch.title}
                              </Text>
                              {branch.runningCount > 1 ? (
                                <View
                                  style={{
                                    backgroundColor: withAlpha(theme.colors.accent, 0.16),
                                    borderRadius: 999,
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                  }}
                                >
                                  <Text
                                    style={{
                                      color: theme.colors.accent,
                                      fontSize: 9.5,
                                      fontWeight: "700",
                                    }}
                                  >
                                    ×{branch.runningCount}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                              {isSimple &&
                              branch.contextUtilizationPct !== null &&
                              branch.contextUtilizationPct >= 55 ? (
                                <Text
                                  style={{
                                    color:
                                      branch.contextUtilizationPct >= 75
                                        ? theme.colors.statusDanger
                                        : theme.colors.statusWarning,
                                    fontSize: 9.5,
                                    fontWeight: "700",
                                  }}
                                >
                                  {branch.contextUtilizationPct}%
                                </Text>
                              ) : null}
                              <FlowStatusIndicator
                                status={branch.status}
                                theme={theme}
                                standbyLabel={standbyLabel}
                                closedLabel={closedLabel}
                              />
                            </View>
                          </View>

                          {!isSimple ? (
                            <>
                              {branch.taskTitle ? (
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    color: theme.colors.foregroundMuted,
                                    fontSize: 10.5,
                                  }}
                                >
                                  {branch.taskTitle}
                                </Text>
                              ) : null}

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
                                  style={{
                                    color: theme.colors.foregroundMuted,
                                    fontSize: 10,
                                    flexShrink: 1,
                                  }}
                                >
                                  {modelLabel ?? "—"}
                                  {branch.turnCount > 0
                                    ? ` · ${t("dashboard.turnsLabel", { count: branch.turnCount })}`
                                    : ""}
                                </Text>
                                <SourceBadge
                                  label={badgeLabel}
                                  variant={badgeVariant}
                                  theme={theme}
                                />
                              </View>

                              <ContextMiniBar pct={branch.contextUtilizationPct} theme={theme} />
                            </>
                          ) : null}
                        </AnimatedFlowCardShell>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </View>
    </View>
  );
});
