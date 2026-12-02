import {
  hasEffectiveAttention,
  type DashboardAgentSession,
  type DashboardRosterMember,
  type DashboardWorkspaceSummary,
  type SessionTreeNode,
  type StaleSubsessionCheckInput,
} from "./dashboard";

export type FlowNodeStatus = "running" | "attention" | "idle" | "closed" | "standby";

export interface FlowRootNode {
  id: string;
  sessionId: string | null;
  title: string;
  subtitle: string | null;
  provider: string | null;
  model: string | null;
  status: FlowNodeStatus;
  delegating: boolean;
  generation: number;
  runningCount: number;
  attentionCount: number;
  closedCount: number;
  contextUtilizationPct: number | null;
  turnCount: number;
}

export interface FlowBranchNode {
  id: string;
  sessionId: string | null;
  title: string;
  taskTitle: string | null;
  provider: string | null;
  model: string | null;
  status: FlowNodeStatus;
  source: "global" | "override" | "local" | "subagent" | "handoff";
  runningCount: number;
  activeCount: number;
  generation: number;
  pendingPermissions: number;
  contextUtilizationPct: number | null;
  turnCount: number;
}

export interface WorkspaceFlowModel {
  root: FlowRootNode;
  branches: FlowBranchNode[];
  hasActiveFlow: boolean;
}

/**
 * Safely applies alpha transparency to hex (#RGB, #RRGGBB, #RRGGBBAA) or rgb/rgba color strings.
 */
export function withAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const trimmed = color.trim();

  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${clamped})`;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${clamped})`;
      }
    }
  }

  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${clamped})`;
  }

  return trimmed;
}

export function classifyFlowSessionStatus(
  session: StaleSubsessionCheckInput,
  options?: { subsessionFinishedTtlMs?: number; nowMs?: number },
): FlowNodeStatus {
  if (session.status === "running" || session.status === "initializing") {
    return "running";
  }
  if (session.status === "closed") {
    return "closed";
  }
  const ttlMs = options?.subsessionFinishedTtlMs ?? 0;
  const nowMs = options?.nowMs ?? Date.now();
  if (hasEffectiveAttention(session, ttlMs, nowMs)) {
    return "attention";
  }
  return "idle";
}

/**
 * True when a node represents a completed session already acknowledged by the user
 * (idle without attention/permission/error flags, or closed).
 */
export function isAcknowledgedCompletedFlowStatus(status: FlowNodeStatus): boolean {
  return status === "idle" || status === "closed";
}

/**
 * Filters acknowledged completed nodes ("idle" and "closed") out of a workspace flow model
 * when `showCompleted` is false, while preserving running, attention (unacknowledged finished/
 * permission/error), and standby roster nodes.
 */
export function filterWorkspaceFlowModel(
  model: WorkspaceFlowModel,
  options: { showCompleted: boolean },
): {
  model: WorkspaceFlowModel;
  hiddenCompletedCount: number;
} {
  if (options.showCompleted) {
    return { model, hiddenCompletedCount: 0 };
  }

  let hiddenCompletedCount = 0;
  const visibleBranches = model.branches.filter((branch) => {
    if (isAcknowledgedCompletedFlowStatus(branch.status)) {
      hiddenCompletedCount += 1;
      return false;
    }
    return true;
  });

  if (model.root.sessionId && isAcknowledgedCompletedFlowStatus(model.root.status)) {
    hiddenCompletedCount += 1;
  }

  const runningBranches = visibleBranches.filter((b) => b.status === "running").length;
  const attentionBranches = visibleBranches.filter((b) => b.status === "attention").length;
  const closedBranches = visibleBranches.filter((b) => b.status === "closed").length;

  return {
    model: {
      root: {
        ...model.root,
        delegating: runningBranches > 0,
        runningCount: (model.root.status === "running" ? 1 : 0) + runningBranches,
        attentionCount: (model.root.status === "attention" ? 1 : 0) + attentionBranches,
        closedCount: (model.root.status === "closed" ? 1 : 0) + closedBranches,
      },
      branches: visibleBranches,
      hasActiveFlow:
        model.root.status === "running" ||
        model.root.status === "attention" ||
        runningBranches > 0 ||
        attentionBranches > 0,
    },
    hiddenCompletedCount,
  };
}

function statusPriority(status: FlowNodeStatus): number {
  switch (status) {
    case "running":
      return 5;
    case "attention":
      return 4;
    case "idle":
      return 3;
    case "closed":
      return 2;
    case "standby":
      return 1;
  }
}

function branchDisplayPriority(status: FlowNodeStatus): number {
  switch (status) {
    case "running":
      return 5;
    case "attention":
      return 4;
    case "idle":
      return 3;
    case "standby":
      return 2;
    case "closed":
      return 1;
  }
}

function pickBestSession(
  sessions: DashboardAgentSession[],
  classifyOptions?: { subsessionFinishedTtlMs?: number; nowMs?: number },
): DashboardAgentSession | null {
  if (sessions.length === 0) return null;
  const sorted = [...sessions].sort((a, b) => {
    const statusDiff =
      statusPriority(classifyFlowSessionStatus(b, classifyOptions)) -
      statusPriority(classifyFlowSessionStatus(a, classifyOptions));
    if (statusDiff !== 0) return statusDiff;
    const genDiff = b.handoffGeneration - a.handoffGeneration;
    if (genDiff !== 0) return genDiff;
    const aTime = Date.parse(a.lastActivityAt ?? a.updatedAt ?? a.createdAt ?? "") || 0;
    const bTime = Date.parse(b.lastActivityAt ?? b.updatedAt ?? b.createdAt ?? "") || 0;
    return bTime - aTime;
  });
  return sorted[0] ?? null;
}

function flattenTreeChildren(nodes: SessionTreeNode[]): DashboardAgentSession[] {
  const out: DashboardAgentSession[] = [];
  const visit = (list: SessionTreeNode[]) => {
    for (const n of list) {
      out.push(n.session);
      if (n.children.length > 0) {
        visit(n.children);
      }
    }
  };
  visit(nodes);
  return out;
}

export interface BranchConnectorLayout {
  centers: Record<string, number>;
  totalHeight: number;
  junctionY: number;
}

/**
 * Computes exact deterministic vertical center coordinates for each branch row
 * from measured row heights + rowGap (avoiding stale `onLayout.y` coordinates when
 * siblings reorder, filter, or toggle density in React Native Web).
 */
export function computeBranchConnectorLayout(
  branchIds: string[],
  measuredHeights: Record<string, number>,
  rowGap: number,
  defaultRowHeight: number,
): BranchConnectorLayout {
  const centers: Record<string, number> = {};
  let cursorY = 0;

  for (let i = 0; i < branchIds.length; i++) {
    const id = branchIds[i]!;
    const rawH = measuredHeights[id];
    const height = rawH && rawH > 0 ? rawH : defaultRowHeight;
    centers[id] = cursorY + height / 2;
    cursorY += height;
    if (i < branchIds.length - 1) {
      cursorY += rowGap;
    }
  }

  const totalHeight = cursorY;
  const junctionY = totalHeight > 0 ? totalHeight / 2 : defaultRowHeight / 2;

  return { centers, totalHeight, junctionY };
}

/**
 * Pure builder converting workspace roster + live session trees into an Orchestrator -> Specialists flow model.
 */
export function buildWorkspaceFlowModel(options: {
  workspace: DashboardWorkspaceSummary | null;
  sessions: DashboardAgentSession[];
  trees: SessionTreeNode[];
  orchestratorLabel: string;
  subsessionFinishedTtlMs?: number;
  nowMs?: number;
}): WorkspaceFlowModel {
  const {
    workspace,
    sessions,
    trees,
    orchestratorLabel,
    subsessionFinishedTtlMs,
    nowMs,
  } = options;
  const classifyOptions = { subsessionFinishedTtlMs, nowMs };

  const allTreeSessions = trees.length > 0 ? flattenTreeChildren(trees) : sessions;

  // Orchestrator candidates are top-level non-specialist sessions (never promote a matched specialist!)
  const orchestratorCandidates = allTreeSessions.filter(
    (s) => !s.parentAgentId && !s.matchedMemberId,
  );
  // If any active (running/attention) subagent references an orchestrator candidate as its parent,
  // prefer that delegating parent over arbitrary idle root sessions.
  const activeParentIds = new Set(
    allTreeSessions
      .filter((s) => {
        if (!s.parentAgentId) return false;
        const st = classifyFlowSessionStatus(s, classifyOptions);
        return st === "running" || st === "attention";
      })
      .map((s) => s.parentAgentId!),
  );
  const delegatingCandidates = orchestratorCandidates.filter((s) =>
    activeParentIds.has(s.id),
  );
  const rootSession = pickBestSession(
    delegatingCandidates.length > 0 ? delegatingCandidates : orchestratorCandidates,
    classifyOptions,
  );

  const rootSessionId = rootSession?.id ?? null;

  const branchSessions = allTreeSessions.filter((s) => s.id !== rootSessionId);

  const usedSessionIds = new Set<string>();
  const branches: FlowBranchNode[] = [];

  // 1. Configured Team Forge roster members
  const roster: DashboardRosterMember[] = workspace?.roster ?? [];
  for (const member of roster) {
    const matchedSessions = branchSessions.filter(
      (s) => s.matchedMemberId === member.id,
    );
    const best = pickBestSession(matchedSessions, classifyOptions);
    // Mark the primary matched session AND historical idle/closed runs for this member as represented,
    // while allowing additional concurrently running/attention parallel sessions to appear separately.
    for (const s of matchedSessions) {
      const st = classifyFlowSessionStatus(s, classifyOptions);
      if (s.id === best?.id || (st !== "running" && st !== "attention")) {
        usedSessionIds.add(s.id);
      }
    }

    let status: FlowNodeStatus = "standby";
    if (best) {
      status = classifyFlowSessionStatus(best, classifyOptions);
    } else if (member.runningSessionCount > 0) {
      status = "running";
    } else if (member.activeSessionCount > 0) {
      status = "idle";
    }

    const runningCount = Math.max(
      member.runningSessionCount,
      matchedSessions.filter(
        (s) => s.status === "running" || s.status === "initializing",
      ).length,
    );

    const taskTitle =
      best &&
      best.title.trim().length > 0 &&
      best.title.trim().toLowerCase() !== member.role.trim().toLowerCase()
        ? best.title.trim()
        : null;

    branches.push({
      id: `member:${member.id}`,
      sessionId: best?.id ?? null,
      title: member.role,
      taskTitle,
      provider: best?.provider ?? member.provider,
      model: best?.model ?? member.model,
      status,
      source: member.source,
      runningCount,
      activeCount: Math.max(member.activeSessionCount, matchedSessions.length),
      generation: best?.handoffGeneration ?? 1,
      pendingPermissions: best?.pendingPermissionCount ?? 0,
      contextUtilizationPct: best?.usage?.contextUtilizationPct ?? null,
      turnCount: best?.turnCount ?? 0,
    });
  }

  // 2. Remaining delegated subagents or handoff continuations not mapped to a static roster slot
  const unmatchedSessions = branchSessions
    .filter((s) => !usedSessionIds.has(s.id))
    .sort((a, b) => {
      const statusDiff =
        statusPriority(classifyFlowSessionStatus(b, classifyOptions)) -
        statusPriority(classifyFlowSessionStatus(a, classifyOptions));
      if (statusDiff !== 0) return statusDiff;
      return (
        (Date.parse(b.lastActivityAt ?? b.updatedAt ?? "") || 0) -
        (Date.parse(a.lastActivityAt ?? a.updatedAt ?? "") || 0)
      );
    });

  for (const session of unmatchedSessions) {
    const isHandoff = Boolean(session.handoffFromAgentId) || session.handoffGeneration > 1;
    branches.push({
      id: `session:${session.id}`,
      sessionId: session.id,
      title: session.matchedMemberRole ?? session.title,
      taskTitle:
        session.matchedMemberRole && session.title !== session.matchedMemberRole
          ? session.title
          : null,
      provider: session.provider,
      model: session.model,
      status: classifyFlowSessionStatus(session, classifyOptions),
      source: isHandoff ? "handoff" : "subagent",
      runningCount:
        session.status === "running" || session.status === "initializing" ? 1 : 0,
      activeCount: session.status === "closed" ? 0 : 1,
      generation: session.handoffGeneration,
      pendingPermissions: session.pendingPermissionCount,
      contextUtilizationPct: session.usage?.contextUtilizationPct ?? null,
      turnCount: session.turnCount,
    });
  }

  // Order branches cleanly: running -> attention -> idle -> standby roster -> closed history
  branches.sort((a, b) => branchDisplayPriority(b.status) - branchDisplayPriority(a.status));

  const runningBranches = branches.filter((b) => b.status === "running").length;
  const attentionBranches = branches.filter((b) => b.status === "attention").length;
  const closedBranches = branches.filter((b) => b.status === "closed").length;
  const rootStatus: FlowNodeStatus = rootSession
    ? classifyFlowSessionStatus(rootSession, classifyOptions)
    : runningBranches > 0 || (workspace?.totalSessionCount ?? 0) > 0
      ? "idle"
      : "standby";

  const root: FlowRootNode = {
    id: rootSessionId ?? `orchestrator:${workspace?.workspaceId ?? "default"}`,
    sessionId: rootSessionId,
    title: orchestratorLabel,
    subtitle:
      rootSession && rootSession.title.trim().length > 0
        ? rootSession.title.trim()
        : workspace?.teamName ?? null,
    provider: rootSession?.provider ?? workspace?.orchestratorProvider ?? null,
    model: rootSession?.model ?? workspace?.orchestratorModel ?? null,
    status: rootStatus,
    delegating: runningBranches > 0,
    generation: rootSession?.handoffGeneration ?? 1,
    runningCount: (rootStatus === "running" ? 1 : 0) + runningBranches,
    attentionCount: (rootStatus === "attention" ? 1 : 0) + attentionBranches,
    closedCount: (rootStatus === "closed" ? 1 : 0) + closedBranches,
    contextUtilizationPct: rootSession?.usage?.contextUtilizationPct ?? null,
    turnCount: rootSession?.turnCount ?? 0,
  };

  const hasActiveFlow =
    root.status === "running" ||
    root.status === "attention" ||
    runningBranches > 0 ||
    attentionBranches > 0;

  return {
    root,
    branches,
    hasActiveFlow,
  };
}
