import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  withAlpha,
  type FlowNodeStatus,
  type WorkspaceFlowModel,
} from "../shared/flow-graph";
import { useTeamForgeI18n } from "./i18n";
import { SourceBadge } from "./ui-parts";

const FLOW_STEM = 26;
const FLOW_BRANCH = 28;
const ARRIVAL_POINT = 0.72;
const DASH_LENGTH = 5;
const DASH_GAP = 5;
const PACKET_SIZE = 7;

function formatModelLabel(provider: string | null, model: string | null): string | null {
  if (provider && model) return `${provider}/${model}`;
  return model || provider || null;
}

/**
 * Reusable pulsing indicator dot with optional expanding ripple ring.
 * Stops animating cleanly when `active` is false.
 */
export function PulsingDot({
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
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!active) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }

    const anim = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1500,
        easing: Easing.out(Easing.quad),
        useNativeDriver: false,
      }),
    );
    anim.start();
    return () => {
      anim.stop();
    };
  }, [active, pulse]);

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

  const ringSize = Math.round(size * 2.2);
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
            backgroundColor: withAlpha(color, 0.22),
            opacity: pulse.interpolate({
              inputRange: [0, 0.65, 1],
              outputRange: [0.75, 0.25, 0],
            }),
            transform: [
              {
                scale: pulse.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.6, 1.35],
                }),
              },
            ],
          }}
        />
      ) : null}
      <Animated.View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          opacity: pulse.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [0.65, 1, 0.65],
          }),
        }}
      />
    </View>
  );
}

/**
 * Animated marching dashes along a horizontal or vertical connector segment.
 */
function AnimatedDashes({
  color,
  flow,
  vertical = false,
  reverse = false,
}: {
  color: string;
  flow: Animated.Value;
  vertical?: boolean;
  reverse?: boolean;
}) {
  const [length, setLength] = useState(0);
  const step = DASH_LENGTH + DASH_GAP;
  const count = Math.max(2, Math.ceil(length / step) + 2);
  const offset = flow.interpolate({
    inputRange: [0, 1],
    outputRange: reverse ? [step, 0] : [0, step],
  });

  return (
    <View
      pointerEvents="none"
      onLayout={(event) => {
        const next = vertical
          ? event.nativeEvent.layout.height
          : event.nativeEvent.layout.width;
        if (Math.abs(next - length) > 0.5) {
          setLength(next);
        }
      }}
      style={{ flex: 1, overflow: "hidden" }}
    >
      <Animated.View
        style={{
          position: "absolute",
          flexDirection: vertical ? "column" : "row",
          ...(vertical ? { top: -step } : { left: -step }),
          transform: [vertical ? { translateY: offset } : { translateX: offset }],
        }}
      >
        {Array.from({ length: count }, (_, idx) => (
          <View
            key={idx}
            style={{
              width: vertical ? 2 : DASH_LENGTH,
              height: vertical ? DASH_LENGTH : 2,
              marginBottom: vertical ? DASH_GAP : 0,
              marginRight: vertical ? 0 : DASH_GAP,
              borderRadius: 1,
              backgroundColor: color,
            }}
          />
        ))}
      </Animated.View>
    </View>
  );
}

/**
 * Glowing luminous packet traveling from Orchestrator stem -> vertical spine -> active specialist branch.
 */
function SignalPacket({
  phase,
  junctionY,
  targetY,
  dotColor,
  glowColor,
}: {
  phase: Animated.Value;
  junctionY: number;
  targetY: number;
  dotColor: string;
  glowColor: string;
}) {
  const verticalDelta = Math.abs(targetY - junctionY);
  const totalDistance = Math.max(1, FLOW_STEM + verticalDelta + FLOW_BRANCH);
  const firstTurn = (ARRIVAL_POINT * FLOW_STEM) / totalDistance;
  const secondTurn = (ARRIVAL_POINT * (FLOW_STEM + verticalDelta)) / totalDistance;

  const hasVertical = verticalDelta > 1 && secondTurn > firstTurn + 0.005;
  const inputRange = hasVertical
    ? [0, firstTurn, secondTurn, ARRIVAL_POINT, 1]
    : [0, firstTurn, ARRIVAL_POINT, 1];
  const xOutput = hasVertical
    ? [0, FLOW_STEM, FLOW_STEM, FLOW_STEM + FLOW_BRANCH, FLOW_STEM + FLOW_BRANCH]
    : [0, FLOW_STEM, FLOW_STEM + FLOW_BRANCH, FLOW_STEM + FLOW_BRANCH];
  const yOutput = hasVertical
    ? [junctionY, junctionY, targetY, targetY, targetY]
    : [junctionY, junctionY, targetY, targetY];

  const half = Math.floor(PACKET_SIZE / 2);

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: -half,
        top: -half,
        width: PACKET_SIZE,
        height: PACKET_SIZE,
        borderRadius: Math.ceil(PACKET_SIZE / 2),
        backgroundColor: dotColor,
        borderWidth: 1,
        borderColor: glowColor,
        shadowColor: glowColor,
        shadowOpacity: 1,
        shadowRadius: 6,
        shadowOffset: { width: 0, height: 0 },
        elevation: 5,
        opacity: phase.interpolate({
          inputRange: [0, 0.03, ARRIVAL_POINT, ARRIVAL_POINT + 0.02, 1],
          outputRange: [0, 1, 1, 0, 0],
        }),
        transform: [
          { translateX: phase.interpolate({ inputRange, outputRange: xOutput }) },
          { translateY: phase.interpolate({ inputRange, outputRange: yOutput }) },
        ],
      }}
    />
  );
}

/**
 * Orthogonal rounded connector bus between Orchestrator (left) and Specialist stack (right),
 * layered with animated marching dashes and traveling signal packets for live branches.
 */
function FlowConnectors({
  theme,
  flow,
  junctionY,
  branches,
  centers,
  phases,
  rootRunning,
}: {
  theme: PluginTheme;
  flow: Animated.Value;
  junctionY: number;
  branches: Array<{ id: string; status: FlowNodeStatus }>;
  centers: Record<string, number>;
  phases: Record<string, Animated.Value>;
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

  const activeColor = theme.colors.accent;
  const attentionColor = theme.colors.statusWarning;
  const baseLineColor = theme.colors.border;

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        width: FLOW_STEM + FLOW_BRANCH,
      }}
    >
      {/* Static vertical spine */}
      {maxY > minY ? (
        <View
          style={{
            position: "absolute",
            left: FLOW_STEM,
            top: minY + 8,
            height: Math.max(0, maxY - minY - 16),
            borderLeftWidth: 1,
            borderColor: baseLineColor,
          }}
        />
      ) : null}

      {/* Static left stem from Orchestrator */}
      <View
        style={{
          position: "absolute",
          left: 0,
          top: junctionY,
          width: FLOW_STEM,
          borderTopWidth: 1,
          borderColor:
            rootRunning || hasAnyRunning
              ? withAlpha(activeColor, 0.5)
              : baseLineColor,
          borderStyle:
            positioned.every((b) => b.status === "standby") && !rootRunning
              ? "dashed"
              : "solid",
        }}
      />

      {/* Static rounded branches to each member */}
      {positioned.map((branch) => {
        const centerY = centers[branch.id]!;
        const delta = centerY - junctionY;
        const straight = Math.abs(delta) < 1.5 || positioned.length === 1;
        const radius = Math.min(8, Math.abs(delta));
        const above = delta < 0;
        const isStandby = branch.status === "standby";
        const isAttention = branch.status === "attention";
        const isRunning = branch.status === "running";
        const branchColor = isRunning
          ? withAlpha(activeColor, 0.55)
          : isAttention
            ? withAlpha(attentionColor, 0.75)
            : baseLineColor;

        return (
          <View
            key={branch.id}
            style={{
              position: "absolute",
              left: FLOW_STEM,
              top: 0,
              bottom: 0,
              width: FLOW_BRANCH,
            }}
          >
            {straight ? (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: centerY,
                  borderTopWidth: isAttention ? 1.5 : 1,
                  borderColor: branchColor,
                  borderStyle: isStandby ? "dashed" : "solid",
                }}
              />
            ) : (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: above ? centerY : centerY - radius,
                  height: radius,
                  borderLeftWidth: isAttention ? 1.5 : 1,
                  borderTopWidth: above ? (isAttention ? 1.5 : 1) : 0,
                  borderBottomWidth: above ? 0 : isAttention ? 1.5 : 1,
                  borderTopLeftRadius: above ? radius : 0,
                  borderBottomLeftRadius: above ? 0 : radius,
                  borderColor: branchColor,
                  borderStyle: isStandby ? "dashed" : "solid",
                }}
              />
            )}
          </View>
        );
      })}

      {/* Animated marching dashes along active stem */}
      {hasAnyRunning ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            top: junctionY - 1,
            width: FLOW_STEM,
            height: 2,
          }}
        >
          <AnimatedDashes color={activeColor} flow={flow} />
        </View>
      ) : null}

      {/* Animated marching dashes along vertical spine + horizontal branches to running members */}
      {runningNodes.map((branch) => {
        const centerY = centers[branch.id]!;
        const delta = centerY - junctionY;
        const above = delta < 0;
        const vertHeight = Math.abs(delta);
        const phase = phases[branch.id];

        return (
          <View
            key={`active:${branch.id}`}
            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
          >
            {vertHeight > 2 ? (
              <View
                style={{
                  position: "absolute",
                  left: FLOW_STEM - 1,
                  top: Math.min(junctionY, centerY),
                  width: 2,
                  height: vertHeight,
                }}
              >
                <AnimatedDashes
                  color={activeColor}
                  flow={flow}
                  vertical
                  reverse={above}
                />
              </View>
            ) : null}

            <View
              style={{
                position: "absolute",
                left: FLOW_STEM,
                top: centerY - 1,
                width: FLOW_BRANCH,
                height: 2,
              }}
            >
              <AnimatedDashes color={activeColor} flow={flow} />
            </View>

            {phase ? (
              <SignalPacket
                phase={phase}
                junctionY={junctionY}
                targetY={centerY}
                dotColor={theme.colors.foreground}
                glowColor={activeColor}
              />
            ) : null}
          </View>
        );
      })}

      {/* Subtle attention beacon dots at junction when a branch needs attention */}
      {attentionNodes.map((branch) => {
        const centerY = centers[branch.id]!;
        return (
          <View
            key={`attn:${branch.id}`}
            style={{
              position: "absolute",
              left: FLOW_STEM + FLOW_BRANCH - 4,
              top: centerY - 3,
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: attentionColor,
            }}
          />
        );
      })}
    </View>
  );
}

/**
 * Status badge on each flow node: pulsing dot (running), ! (attention), ✓ (idle), or dimmed label (standby).
 */
function FlowStatusIndicator({
  status,
  theme,
  standbyLabel,
}: {
  status: FlowNodeStatus;
  theme: PluginTheme;
  standbyLabel: string;
}) {
  if (status === "standby") {
    return (
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 10.5,
          fontWeight: "600",
        }}
      >
        {standbyLabel}
      </Text>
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
}

/**
 * Animated node wrapper adding breathing glow halo + arrival impact flash/scale ping for active nodes.
 */
function AnimatedFlowCardShell({
  status,
  isRoot = false,
  delegating = false,
  theme,
  glow,
  phase,
  width,
  onPress,
  accessibilityLabel,
  children,
}: {
  status: FlowNodeStatus;
  isRoot?: boolean;
  delegating?: boolean;
  theme: PluginTheme;
  glow: Animated.Value;
  phase?: Animated.Value;
  width: number;
  onPress?: () => void;
  accessibilityLabel: string;
  children: React.ReactNode;
}) {
  const isRunning = status === "running";
  const isAttention = status === "attention";
  const isStandby = status === "standby";
  const glowColor = isAttention ? theme.colors.statusWarning : theme.colors.accent;

  const borderColor = isRunning
    ? theme.colors.accent
    : isAttention
      ? theme.colors.statusWarning
      : delegating
        ? withAlpha(theme.colors.accent, 0.75)
        : isRoot
          ? withAlpha(theme.colors.accent, 0.55)
          : theme.colors.border;

  const baseCardStyle = {
    width,
    backgroundColor: isRunning
      ? theme.colors.surface2
      : theme.colors.surface0,
    borderWidth: isRunning || isAttention ? 1.25 : 1,
    borderStyle: isStandby ? ("dashed" as const) : ("solid" as const),
    borderColor,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 5,
    opacity: isStandby ? 0.56 : 1,
    shadowColor: isRunning || isAttention ? glowColor : "#000000",
    shadowOpacity: isRunning || isAttention ? 0.24 : 0.06,
    shadowRadius: isRunning || isAttention ? 8 : 2,
    shadowOffset: { width: 0, height: isRunning || isAttention ? 0 : 1 },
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

  const peak = (ARRIVAL_POINT + 1) / 2;
  const arrivalScale = phase
    ? phase.interpolate({
        inputRange: [0, ARRIVAL_POINT, peak, 1],
        outputRange: [1, 1, 1.022, 1],
      })
    : 1;
  const arrivalFlashOpacity = phase
    ? phase.interpolate({
        inputRange: [0, ARRIVAL_POINT, peak, 1],
        outputRange: [0, 0, 0.38, 0],
      })
    : 0;

  return (
    <Animated.View style={{ transform: [{ scale: arrivalScale }] }}>
      {/* Continuous soft breathing outer glow halo */}
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: -2,
          bottom: -2,
          left: -2,
          right: -2,
          borderRadius: 12,
          borderWidth: 1.5,
          borderColor: withAlpha(glowColor, 0.72),
          backgroundColor: withAlpha(glowColor, 0.14),
          shadowColor: glowColor,
          shadowOpacity: 0.55,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 0 },
          opacity: glow.interpolate({
            inputRange: [0, 1],
            outputRange: [0.18, 0.72],
          }),
          transform: [
            {
              scale: glow.interpolate({
                inputRange: [0, 1],
                outputRange: [1, 1.015],
              }),
            },
          ],
        }}
      />

      {/* Synchronized arrival impact flash when SignalPacket reaches this specialist */}
      {phase ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -3,
            bottom: -3,
            left: -3,
            right: -3,
            borderRadius: 13,
            backgroundColor: withAlpha(glowColor, 0.45),
            shadowColor: glowColor,
            shadowOpacity: 0.9,
            shadowRadius: 14,
            shadowOffset: { width: 0, height: 0 },
            opacity: arrivalFlashOpacity,
          }}
        />
      ) : null}

      {innerCard}
    </Animated.View>
  );
}

/**
 * Tiny reactive hook bridge so a session-backed node reflects live client status immediately.
 */
function LiveStatusProbe({
  sessionId,
  onStatus,
}: {
  sessionId: string;
  onStatus: (sessionId: string, status: FlowNodeStatus) => void;
}) {
  const liveAgent = useAgent(sessionId);

  useEffect(() => {
    if (!liveAgent) return;
    const nextStatus = classifyFlowSessionStatus({
      status: liveAgent.status,
      requiresAttention: liveAgent.requiresAttention,
    });
    onStatus(sessionId, nextStatus);
  }, [sessionId, liveAgent?.status, liveAgent?.requiresAttention, onStatus]);

  return null;
}

export interface TeamFlowGraphProps {
  workspace: DashboardWorkspaceSummary | null;
  sessions: DashboardAgentSession[];
  trees: SessionTreeNode[];
  theme: PluginTheme;
  compact: boolean;
  onOpenAgent?: (agentId: string) => void;
}

export function TeamFlowGraph({
  workspace,
  sessions,
  trees,
  theme,
  compact,
  onOpenAgent,
}: TeamFlowGraphProps) {
  const { t } = useTeamForgeI18n();

  const baseModel = useMemo(
    () =>
      buildWorkspaceFlowModel({
        workspace,
        sessions,
        trees,
        orchestratorLabel: t("dashboard.roleOrchestrator"),
      }),
    [workspace, sessions, trees, t],
  );

  // Instant client-side status overrides from useAgent() subscriptions
  const [liveOverrides, setLiveOverrides] = useState<Record<string, FlowNodeStatus>>({});

  const handleLiveStatus = useCallback((sessionId: string, nextStatus: FlowNodeStatus) => {
    setLiveOverrides((prev) => {
      if (prev[sessionId] === nextStatus) return prev;
      return { ...prev, [sessionId]: nextStatus };
    });
  }, []);

  const model = useMemo<WorkspaceFlowModel>(() => {
    const branches = baseModel.branches.map((b) => {
      const override = b.sessionId ? liveOverrides[b.sessionId] : undefined;
      return override ? { ...b, status: override } : b;
    });
    const rootOverride = baseModel.root.sessionId
      ? liveOverrides[baseModel.root.sessionId]
      : undefined;
    const runningBranches = branches.filter((b) => b.status === "running").length;
    const attentionBranches = branches.filter((b) => b.status === "attention").length;
    const rootStatus = rootOverride ?? baseModel.root.status;

    return {
      root: {
        ...baseModel.root,
        status: rootStatus,
        delegating: runningBranches > 0,
        runningCount: (rootStatus === "running" ? 1 : 0) + runningBranches,
        attentionCount: (rootStatus === "attention" ? 1 : 0) + attentionBranches,
      },
      branches,
      hasActiveFlow:
        rootStatus === "running" ||
        rootStatus === "attention" ||
        runningBranches > 0 ||
        attentionBranches > 0,
    };
  }, [baseModel, liveOverrides]);

  // Layout measurements for exact connector alignment
  const [centers, setCenters] = useState<Record<string, number>>({});
  const [stackHeight, setStackHeight] = useState(0);

  const handleBranchLayout = useCallback((branchId: string, y: number, height: number) => {
    const center = y + height / 2;
    setCenters((prev) => {
      if (prev[branchId] !== undefined && Math.abs(prev[branchId] - center) < 0.5) {
        return prev;
      }
      return { ...prev, [branchId]: center };
    });
  }, []);

  // Coordinated animation drivers (paused cleanly when nothing is running/attention)
  const dashFlow = useRef(new Animated.Value(0)).current;
  const breatheGlow = useRef(new Animated.Value(0)).current;
  const phaseMapRef = useRef<Record<string, Animated.Value>>({});

  const runningBranchKey = model.branches
    .filter((b) => b.status === "running")
    .map((b) => b.id)
    .join("|");

  // Ensure each running branch has its own staggered Animated.Value phase
  const activePhases = useMemo(() => {
    const runningIds = runningBranchKey ? runningBranchKey.split("|") : [];
    const next: Record<string, Animated.Value> = {};
    for (const id of runningIds) {
      if (!phaseMapRef.current[id]) {
        phaseMapRef.current[id] = new Animated.Value(0);
      }
      next[id] = phaseMapRef.current[id]!;
    }
    return next;
  }, [runningBranchKey]);

  // Continuous dash flow + breathing halo loop
  useEffect(() => {
    if (!model.hasActiveFlow) {
      dashFlow.stopAnimation();
      dashFlow.setValue(0);
      breatheGlow.stopAnimation();
      breatheGlow.setValue(0);
      return;
    }

    const dashLoop = Animated.loop(
      Animated.timing(dashFlow, {
        toValue: 1,
        duration: 850,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );

    const glowLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(breatheGlow, {
          toValue: 1,
          duration: 1100,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: false,
        }),
        Animated.timing(breatheGlow, {
          toValue: 0,
          duration: 1100,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: false,
        }),
      ]),
    );

    dashLoop.start();
    glowLoop.start();

    return () => {
      dashLoop.stop();
      glowLoop.stop();
    };
  }, [model.hasActiveFlow, dashFlow, breatheGlow]);

  // Staggered signal packet loops per running branch
  useEffect(() => {
    const entries = Object.entries(activePhases);
    if (entries.length === 0) return;

    const loops: Animated.CompositeAnimation[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    entries.forEach(([, phaseVal], index) => {
      phaseVal.stopAnimation();
      phaseVal.setValue(0);
      const staggerMs = (index % 4) * 340;
      const startLoop = () => {
        const loop = Animated.loop(
          Animated.timing(phaseVal, {
            toValue: 1,
            duration: 1900,
            easing: Easing.linear,
            useNativeDriver: false,
          }),
        );
        loops.push(loop);
        loop.start();
      };
      if (staggerMs === 0) {
        startLoop();
      } else {
        timers.push(setTimeout(startLoop, staggerMs));
      }
    });

    return () => {
      for (const timer of timers) clearTimeout(timer);
      for (const loop of loops) loop.stop();
      for (const [, phaseVal] of entries) {
        phaseVal.stopAnimation();
        phaseVal.setValue(0);
      }
    };
  }, [activePhases]);

  const junctionY = useMemo(() => {
    if (stackHeight > 0) return stackHeight / 2;
    const vals = Object.values(centers);
    if (vals.length === 0) return 36;
    return (Math.min(...vals) + Math.max(...vals)) / 2;
  }, [stackHeight, centers]);

  // Collect all unique real session IDs to subscribe via LiveStatusProbe
  const probeSessionIds = useMemo(() => {
    const ids = new Set<string>();
    if (model.root.sessionId) ids.add(model.root.sessionId);
    for (const b of model.branches) {
      if (b.sessionId) ids.add(b.sessionId);
    }
    return [...ids];
  }, [model.root.sessionId, model.branches]);

  if (model.branches.length === 0 && !model.root.sessionId && !workspace?.orchestratorModel) {
    return null;
  }

  const rootWidth = compact ? 156 : 194;
  const branchWidth = compact ? 205 : 244;
  const standbyLabel = t("dashboard.rosterStandby");
  const rootModelLabel = formatModelLabel(model.root.provider, model.root.model);

  return (
    <View style={{ gap: 8 }}>
      {/* Live status probes for instant client-side state animations */}
      {probeSessionIds.map((sid) => (
        <LiveStatusProbe key={sid} sessionId={sid} onStatus={handleLiveStatus} />
      ))}

      {/* Header row with live flow status pill */}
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

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
        </View>
      </View>

      {/* Live Topology Canvas */}
      <View
        style={{
          backgroundColor: theme.colors.surface0,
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
            paddingHorizontal: compact ? 10 : 14,
            paddingVertical: 14,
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
              theme={theme}
              glow={breatheGlow}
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
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                  <View
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      backgroundColor: withAlpha(theme.colors.accent, 0.16),
                      borderWidth: 1,
                      borderColor: withAlpha(theme.colors.accent, 0.4),
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="Cpu" size={12} color={theme.colors.accent} />
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 12.5,
                      fontWeight: "700",
                      flexShrink: 1,
                    }}
                  >
                    {model.root.title}
                  </Text>
                </View>

                <FlowStatusIndicator
                  status={model.root.status}
                  theme={theme}
                  standbyLabel={standbyLabel}
                />
              </View>

              {model.root.subtitle ? (
                <Text
                  numberOfLines={1}
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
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
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      maxWidth: "100%",
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 10,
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
            </AnimatedFlowCardShell>

            {/* Center Connector Bus + Right Column Specialist Stack */}
            {model.branches.length > 0 ? (
              <View
                style={{
                  position: "relative",
                  paddingLeft: FLOW_STEM + FLOW_BRANCH,
                }}
                onLayout={(event) => {
                  const h = event.nativeEvent.layout.height;
                  if (Math.abs(h - stackHeight) > 0.5) {
                    setStackHeight(h);
                  }
                }}
              >
                <FlowConnectors
                  theme={theme}
                  flow={dashFlow}
                  junctionY={junctionY}
                  branches={model.branches}
                  centers={centers}
                  phases={activePhases}
                  rootRunning={model.root.status === "running"}
                />

                <View style={{ gap: 9 }}>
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

                    return (
                      <View
                        key={branch.id}
                        onLayout={(event) => {
                          const { y, height } = event.nativeEvent.layout;
                          handleBranchLayout(branch.id, y, height);
                        }}
                      >
                        <AnimatedFlowCardShell
                          status={branch.status}
                          theme={theme}
                          glow={breatheGlow}
                          phase={activePhases[branch.id]}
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
                              gap: 6,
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
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: theme.colors.foreground,
                                  fontSize: 12,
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

                            <FlowStatusIndicator
                              status={branch.status}
                              theme={theme}
                              standbyLabel={standbyLabel}
                            />
                          </View>

                          {branch.taskTitle ? (
                            <Text
                              numberOfLines={1}
                              style={{
                                color: theme.colors.foregroundMuted,
                                fontSize: 11,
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
                                fontSize: 10.5,
                                flexShrink: 1,
                              }}
                            >
                              {modelLabel ?? "—"}
                            </Text>
                            <SourceBadge
                              label={badgeLabel}
                              variant={badgeVariant}
                              theme={theme}
                            />
                          </View>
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
}
