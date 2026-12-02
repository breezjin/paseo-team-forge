import { describe, expect, it } from "vitest";
import {
  buildSessionTrees,
  type DashboardAgentSession,
  type DashboardWorkspaceSummary,
} from "./dashboard";
import {
  buildWorkspaceFlowModel,
  classifyFlowSessionStatus,
  computeBranchConnectorLayout,
  filterWorkspaceFlowModel,
  isAcknowledgedCompletedFlowStatus,
  withAlpha,
} from "./flow-graph";

function makeSession(
  overrides: Partial<DashboardAgentSession> = {},
): DashboardAgentSession {
  return {
    id: overrides.id ?? "agent-1",
    workspaceId: overrides.workspaceId ?? "ws-1",
    workspaceName: overrides.workspaceName ?? "My Workspace",
    title: overrides.title ?? "Orchestrator Session",
    provider: overrides.provider ?? "claude",
    model: overrides.model ?? "claude-sonnet-4-6",
    status: overrides.status ?? "idle",
    background: overrides.background ?? false,
    backgroundWorkCount: overrides.backgroundWorkCount ?? 0,
    parentAgentId: overrides.parentAgentId ?? null,
    createdAt: overrides.createdAt ?? "2026-04-01T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-04-01T10:05:00.000Z",
    lastActivityAt: overrides.lastActivityAt ?? "2026-04-01T10:05:00.000Z",
    requiresAttention: overrides.requiresAttention ?? false,
    attentionReason: overrides.attentionReason ?? null,
    pendingPermissionCount: overrides.pendingPermissionCount ?? 0,
    lastError: overrides.lastError ?? null,
    teamId: overrides.teamId ?? "team-1",
    teamName: overrides.teamName ?? "Core Eng",
    memberCount: overrides.memberCount ?? 2,
    matchedMemberId: overrides.matchedMemberId ?? null,
    matchedMemberRole: overrides.matchedMemberRole ?? null,
    handoffEnabled: overrides.handoffEnabled ?? true,
    handoffGeneration: overrides.handoffGeneration ?? 1,
    handoffFromAgentId: overrides.handoffFromAgentId ?? null,
    turnCount: overrides.turnCount ?? 1,
    activeTurnStartedAt: overrides.activeTurnStartedAt ?? null,
    lastTurnDurationMs: overrides.lastTurnDurationMs ?? null,
    lastTurnOutcome: overrides.lastTurnOutcome ?? null,
    usage: overrides.usage ?? null,
  };
}

function makeWorkspace(
  overrides: Partial<DashboardWorkspaceSummary> = {},
): DashboardWorkspaceSummary {
  return {
    workspaceId: overrides.workspaceId ?? "ws-1",
    name: overrides.name ?? "My Workspace",
    directory: overrides.directory ?? "/repo",
    branch: overrides.branch ?? "main",
    projectName: overrides.projectName ?? "demo",
    teamId: overrides.teamId ?? "team-1",
    teamName: overrides.teamName ?? "Core Eng",
    inheritanceChain: overrides.inheritanceChain ?? ["Core Eng"],
    orchestratorProvider: overrides.orchestratorProvider ?? "claude",
    orchestratorModel: overrides.orchestratorModel ?? "claude-opus-4-6",
    handoffEnabled: overrides.handoffEnabled ?? true,
    roster: overrides.roster ?? [
      {
        id: "qa",
        role: "QA",
        provider: "gemini",
        model: "gemini-2.5-pro",
        source: "global",
        activeSessionCount: 0,
        runningSessionCount: 0,
        totalSessionCount: 0,
      },
      {
        id: "frontend",
        role: "Frontend Dev",
        provider: "claude",
        model: "claude-sonnet-4-6",
        source: "override",
        activeSessionCount: 0,
        runningSessionCount: 0,
        totalSessionCount: 0,
      },
    ],
    runningCount: overrides.runningCount ?? 0,
    attentionCount: overrides.attentionCount ?? 0,
    totalSessionCount: overrides.totalSessionCount ?? 0,
  };
}

describe("withAlpha", () => {
  it("converts 6-digit and 3-digit hex colors to rgba", () => {
    expect(withAlpha("#ff8800", 0.5)).toBe("rgba(255, 136, 0, 0.5)");
    expect(withAlpha("#0f8", 0.25)).toBe("rgba(0, 255, 136, 0.25)");
    expect(withAlpha("#112233ff", 0.4)).toBe("rgba(17, 34, 51, 0.4)");
  });

  it("converts rgb/rgba strings and clamps out-of-range alpha", () => {
    expect(withAlpha("rgb(10, 20, 30)", 1.5)).toBe("rgba(10, 20, 30, 1)");
    expect(withAlpha("rgba(10, 20, 30, 0.9)", -0.2)).toBe("rgba(10, 20, 30, 0)");
  });
});

describe("classifyFlowSessionStatus", () => {
  it("maps Paseo statuses into flow states cleanly", () => {
    expect(classifyFlowSessionStatus({ status: "running" })).toBe("running");
    expect(classifyFlowSessionStatus({ status: "initializing" })).toBe("running");
    expect(classifyFlowSessionStatus({ status: "error" })).toBe("attention");
    expect(
      classifyFlowSessionStatus({ status: "idle", requiresAttention: true }),
    ).toBe("attention");
    expect(
      classifyFlowSessionStatus({ status: "idle", pendingPermissionCount: 1 }),
    ).toBe("attention");
    expect(classifyFlowSessionStatus({ status: "idle" })).toBe("idle");
    expect(classifyFlowSessionStatus({ status: "closed" })).toBe("closed");
  });
});

describe("buildWorkspaceFlowModel", () => {
  it("builds a standby topology from configured roster when no sessions exist", () => {
    const workspace = makeWorkspace();
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions: [],
      trees: [],
      orchestratorLabel: "Orchestrator",
    });

    expect(model.root.title).toBe("Orchestrator");
    expect(model.root.status).toBe("standby");
    expect(model.root.sessionId).toBeNull();
    expect(model.root.provider).toBe("claude");
    expect(model.root.model).toBe("claude-opus-4-6");
    expect(model.branches).toHaveLength(2);
    expect(model.branches.every((b) => b.status === "standby")).toBe(true);
    expect(model.hasActiveFlow).toBe(false);
  });

  it("maps active orchestrator delegating to a running specialist and standby peers", () => {
    const workspace = makeWorkspace({
      runningCount: 1,
      totalSessionCount: 2,
      roster: [
        {
          id: "qa",
          role: "QA",
          provider: "gemini",
          model: "gemini-2.5-pro",
          source: "global",
          activeSessionCount: 1,
          runningSessionCount: 1,
          totalSessionCount: 1,
        },
        {
          id: "frontend",
          role: "Frontend Dev",
          provider: "claude",
          model: "claude-sonnet-4-6",
          source: "override",
          activeSessionCount: 0,
          runningSessionCount: 0,
          totalSessionCount: 0,
        },
      ],
    });

    const sessions = [
      makeSession({
        id: "orch-1",
        title: "Release Coordination",
        status: "idle",
      }),
      makeSession({
        id: "sub-qa",
        parentAgentId: "orch-1",
        title: "QA: Verify checkout flow",
        provider: "gemini",
        model: "gemini-2.5-pro",
        status: "running",
        matchedMemberId: "qa",
        matchedMemberRole: "QA",
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "Orchestrator",
    });

    expect(model.root.sessionId).toBe("orch-1");
    expect(model.root.status).toBe("idle");
    expect(model.root.delegating).toBe(true);
    expect(model.root.runningCount).toBe(1);
    expect(model.hasActiveFlow).toBe(true);

    expect(model.branches[0]).toMatchObject({
      id: "member:qa",
      sessionId: "sub-qa",
      title: "QA",
      taskTitle: "QA: Verify checkout flow",
      status: "running",
      runningCount: 1,
    });
    expect(model.branches[1]).toMatchObject({
      id: "member:frontend",
      sessionId: null,
      status: "standby",
    });
  });

  it("appends unmatched subagents and handoff continuations cleanly", () => {
    const workspace = makeWorkspace({ roster: [] });
    const sessions = [
      makeSession({ id: "orch-1", title: "Root Gen 1", status: "idle" }),
      makeSession({
        id: "orch-2",
        title: "Root Gen 2",
        handoffFromAgentId: "orch-1",
        handoffGeneration: 2,
        status: "running",
      }),
      makeSession({
        id: "sub-adhoc",
        parentAgentId: "orch-2",
        title: "Security Audit",
        status: "idle",
        requiresAttention: true,
        pendingPermissionCount: 1,
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "Orchestrator",
    });

    expect(model.root.sessionId).toBe("orch-2");
    expect(model.root.status).toBe("running");
    expect(model.root.generation).toBe(2);
    expect(model.root.attentionCount).toBe(1);
    expect(model.hasActiveFlow).toBe(true);

    const auditBranch = model.branches.find((b) => b.sessionId === "sub-adhoc");
    expect(auditBranch).toMatchObject({
      title: "Security Audit",
      status: "attention",
      source: "subagent",
      pendingPermissions: 1,
    });
  });

  it("propagates contextUtilizationPct and turnCount to root and branch nodes", () => {
    const workspace = makeWorkspace();
    const sessions = [
      makeSession({
        id: "orch-1",
        status: "running",
        turnCount: 7,
        usage: {
          inputTokens: 80000,
          outputTokens: 5000,
          cachedInputTokens: 0,
          contextWindowUsedTokens: 80000,
          contextWindowMaxTokens: 100000,
          contextUtilizationPct: 80,
          totalCostUsd: 0.42,
        },
      }),
      makeSession({
        id: "sub-qa",
        parentAgentId: "orch-1",
        matchedMemberId: "qa",
        matchedMemberRole: "QA",
        status: "idle",
        turnCount: 3,
        usage: {
          inputTokens: 25000,
          outputTokens: 2000,
          cachedInputTokens: 0,
          contextWindowUsedTokens: 25000,
          contextWindowMaxTokens: 100000,
          contextUtilizationPct: 25,
          totalCostUsd: 0.08,
        },
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "Orchestrator",
    });

    expect(model.root.contextUtilizationPct).toBe(80);
    expect(model.root.turnCount).toBe(7);
    expect(model.branches[0]).toMatchObject({
      id: "member:qa",
      contextUtilizationPct: 25,
      turnCount: 3,
    });
    expect(model.branches[1]).toMatchObject({
      id: "member:frontend",
      contextUtilizationPct: null,
      turnCount: 0,
    });
  });

  it("distinguishes closed sessions from standby roster slots and orders closed last", () => {
    const workspace = makeWorkspace();
    const sessions = [
      makeSession({ id: "orch-1", status: "idle" }),
      makeSession({
        id: "sub-qa-closed",
        parentAgentId: "orch-1",
        matchedMemberId: "qa",
        matchedMemberRole: "QA",
        status: "closed",
      }),
      makeSession({
        id: "sub-running",
        parentAgentId: "orch-1",
        title: "Hotfix Worker",
        status: "running",
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "Orchestrator",
    });

    expect(model.root.closedCount).toBe(1);
    expect(model.branches.map((b) => b.status)).toEqual(["running", "standby", "closed"]);
    expect(model.branches[2]).toMatchObject({
      id: "member:qa",
      sessionId: "sub-qa-closed",
      status: "closed",
    });
  });

  it("hides acknowledged completed (idle/closed) branches while keeping running, unacknowledged finished (attention), and standby", () => {
    const workspace = makeWorkspace();
    const sessions = [
      makeSession({ id: "orch-1", status: "idle", requiresAttention: false }),
      makeSession({
        id: "sub-running",
        parentAgentId: "orch-1",
        title: "Active Runner",
        status: "running",
      }),
      makeSession({
        id: "sub-finished-unread",
        parentAgentId: "orch-1",
        title: "Unchecked Done",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
      }),
      makeSession({
        id: "sub-qa-checked",
        parentAgentId: "orch-1",
        matchedMemberId: "qa",
        matchedMemberRole: "QA",
        status: "idle",
        requiresAttention: false,
      }),
      makeSession({
        id: "sub-closed",
        parentAgentId: "orch-1",
        title: "Old Closed Task",
        status: "closed",
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const fullModel = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "Orchestrator",
    });

    expect(isAcknowledgedCompletedFlowStatus("idle")).toBe(true);
    expect(isAcknowledgedCompletedFlowStatus("closed")).toBe(true);
    expect(isAcknowledgedCompletedFlowStatus("running")).toBe(false);
    expect(isAcknowledgedCompletedFlowStatus("attention")).toBe(false);
    expect(isAcknowledgedCompletedFlowStatus("standby")).toBe(false);

    const hidden = filterWorkspaceFlowModel(fullModel, { showCompleted: false });
    // Hidden: root (idle) + sub-qa-checked (idle) + sub-closed (closed) = 3
    expect(hidden.hiddenCompletedCount).toBe(3);
    expect(hidden.model.branches.map((b) => b.status)).toEqual([
      "running",
      "attention",
      "standby",
    ]);
    expect(hidden.model.branches.find((b) => b.sessionId === "sub-finished-unread")).toBeTruthy();
    expect(hidden.model.branches.find((b) => b.sessionId === "sub-qa-checked")).toBeUndefined();
    expect(hidden.model.branches.find((b) => b.sessionId === "sub-closed")).toBeUndefined();
    expect(hidden.model.hasActiveFlow).toBe(true);

    const shown = filterWorkspaceFlowModel(fullModel, { showCompleted: true });
    expect(shown.hiddenCompletedCount).toBe(0);
    expect(shown.model.branches.length).toBe(fullModel.branches.length);
  });

  it("computes deterministic branch connector centers without stale coordinates on reorder or filter", () => {
    const heights = { a: 36, b: 50, c: 36 };
    const first = computeBranchConnectorLayout(["a", "b", "c"], heights, 6, 36);
    expect(first.centers).toEqual({
      a: 18,
      b: 36 + 6 + 25,
      c: 36 + 6 + 50 + 6 + 18,
    });
    expect(first.totalHeight).toBe(36 + 6 + 50 + 6 + 36);
    expect(first.junctionY).toBe(first.totalHeight / 2);

    // Reordering and removing "b" immediately recalculates "c" center without stale y
    const filtered = computeBranchConnectorLayout(["c", "a"], heights, 6, 36);
    expect(filtered.centers).toEqual({
      c: 18,
      a: 36 + 6 + 18,
    });
    expect(filtered.centers["b"]).toBeUndefined();

    // Unmeasured new branch "d" falls back to defaultRowHeight immediately (never omitted)
    const withNew = computeBranchConnectorLayout(["a", "d"], heights, 6, 34);
    expect(withNew.centers["d"]).toBe(36 + 6 + 17);
  });

  it("keeps idle orchestrator as idle (delegating) while running specialist stays in its own branch", () => {
    const workspace = makeWorkspace({
      roster: [
        {
          id: "deploy-manager",
          role: "배포관리자 (Deploy & Merge Manager)",
          provider: "pi",
          model: "gemini-4-neon",
          source: "global",
          activeSessionCount: 1,
          runningSessionCount: 1,
          totalSessionCount: 1,
        },
        {
          id: "frontend-dev",
          role: "프론트개발자 (React/shadcn Frontend)",
          provider: "pi",
          model: "gemini-4-neon",
          source: "global",
          activeSessionCount: 2,
          runningSessionCount: 0,
          totalSessionCount: 2,
        },
      ],
    });

    const sessions = [
      makeSession({
        id: "orch-wb",
        title: "다음 업무 무엇을 진행할지 보고해",
        status: "idle",
        requiresAttention: false,
      }),
      makeSession({
        id: "sub-deploy",
        parentAgentId: "orch-wb",
        title: "[배포관리자] Track 10B works-dev 순차배포",
        matchedMemberId: "deploy-manager",
        matchedMemberRole: "배포관리자 (Deploy & Merge Manager)",
        status: "running",
      }),
      // Historical idle runs for frontend-dev should roll up into its single roster slot
      makeSession({
        id: "sub-fe-1",
        parentAgentId: "orch-wb",
        title: "[프론트개발자] UI 1차",
        matchedMemberId: "frontend-dev",
        matchedMemberRole: "프론트개발자 (React/shadcn Frontend)",
        status: "idle",
      }),
      makeSession({
        id: "sub-fe-2",
        parentAgentId: "orch-wb",
        title: "[프론트개발자] UI 2차",
        matchedMemberId: "frontend-dev",
        matchedMemberRole: "프론트개발자 (React/shadcn Frontend)",
        status: "idle",
      }),
    ];

    const trees = buildSessionTrees(sessions);
    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees,
      orchestratorLabel: "오케스트레이터",
    });

    // Orchestrator stays idle (not falsely running!), with delegating=true and runningCount=1
    expect(model.root.sessionId).toBe("orch-wb");
    expect(model.root.status).toBe("idle");
    expect(model.root.delegating).toBe(true);
    expect(model.root.runningCount).toBe(1);

    // Deploy manager is the running branch with its task title
    const deployBranch = model.branches.find((b) => b.id === "member:deploy-manager");
    expect(deployBranch?.status).toBe("running");
    expect(deployBranch?.sessionId).toBe("sub-deploy");
    expect(deployBranch?.taskTitle).toBe("[배포관리자] Track 10B works-dev 순차배포");

    // Duplicate historical idle sessions for frontend-dev are NOT duplicated into unmatched branches
    expect(model.branches.filter((b) => b.id.startsWith("session:sub-fe"))).toHaveLength(0);
    expect(model.branches).toHaveLength(2);
  });

  it("never promotes a running matched specialist into the orchestrator root when no orchestrator session exists", () => {
    const workspace = makeWorkspace({
      roster: [
        {
          id: "deploy-manager",
          role: "배포관리자 (Deploy & Merge Manager)",
          provider: "pi",
          model: "gemini-4-neon",
          source: "global",
          activeSessionCount: 1,
          runningSessionCount: 1,
          totalSessionCount: 1,
        },
      ],
    });

    const sessions = [
      makeSession({
        id: "standalone-deploy",
        parentAgentId: null,
        title: "[배포관리자] 단독 배포",
        matchedMemberId: "deploy-manager",
        matchedMemberRole: "배포관리자 (Deploy & Merge Manager)",
        status: "running",
      }),
    ];

    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees: buildSessionTrees(sessions),
      orchestratorLabel: "오케스트레이터",
    });

    expect(model.root.sessionId).toBeNull();
    expect(model.root.status).toBe("idle");
    expect(model.root.delegating).toBe(true);
    expect(model.root.runningCount).toBe(1);

    const deployBranch = model.branches.find((b) => b.id === "member:deploy-manager");
    expect(deployBranch?.status).toBe("running");
    expect(deployBranch?.sessionId).toBe("standalone-deploy");
  });

  it("hides stale unacknowledged finished subsessions in Live Flow after TTL while keeping them in completed/history view", () => {
    const nowMs = Date.parse("2026-01-01T00:10:00.000Z");
    const workspace = makeWorkspace();
    const sessions = [
      makeSession({ id: "orch-1", status: "running", requiresAttention: false }),
      makeSession({
        id: "sub-stale",
        parentAgentId: "orch-1",
        title: "Stale Done Subagent",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        lastActivityAt: "2026-01-01T00:01:00.000Z", // 9m ago
      }),
      makeSession({
        id: "sub-fresh",
        parentAgentId: "orch-1",
        title: "Fresh Done Subagent",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        lastActivityAt: "2026-01-01T00:08:00.000Z", // 2m ago
      }),
    ];

    const model = buildWorkspaceFlowModel({
      workspace,
      sessions,
      trees: buildSessionTrees(sessions),
      orchestratorLabel: "Orchestrator",
      subsessionFinishedTtlMs: 5 * 60_000,
      nowMs,
    });

    const staleBranch = model.branches.find((b) => b.sessionId === "sub-stale");
    const freshBranch = model.branches.find((b) => b.sessionId === "sub-fresh");
    expect(staleBranch?.status).toBe("idle");
    expect(freshBranch?.status).toBe("attention");

    const filteredLive = filterWorkspaceFlowModel(model, { showCompleted: false });
    expect(filteredLive.model.branches.some((b) => b.sessionId === "sub-stale")).toBe(false);
    expect(filteredLive.model.branches.some((b) => b.sessionId === "sub-fresh")).toBe(true);
    expect(filteredLive.hiddenCompletedCount).toBe(1);

    const withHistory = filterWorkspaceFlowModel(model, { showCompleted: true });
    expect(withHistory.model.branches.some((b) => b.sessionId === "sub-stale")).toBe(true);
  });
});
