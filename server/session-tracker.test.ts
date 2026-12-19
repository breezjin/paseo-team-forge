import type { PaseoApi } from "./paseo-types";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { describe, expect, it } from "vitest";
import type { DashboardStreamMessage } from "../shared/dashboard";
import type { EffectiveTeam } from "../shared/schema";
import { HANDOFF_METADATA_KEYS } from "./handoff";
import { TeamForgeSessionTracker } from "./session-tracker";

function makeHookAgent(overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  return {
    id: overrides.id ?? "agent-orch-1",
    workspaceId: overrides.workspaceId ?? "ws-1",
    parentAgentId: overrides.parentAgentId ?? null,
    provider: overrides.provider ?? "claude",
    cwd: overrides.cwd ?? "/tmp/demo-ws",
    background: overrides.background ?? false,
    title: overrides.title ?? "Lead Orchestrator",
    metadata: overrides.metadata ?? {
      "teamForge.teamId": "core",
      "teamForge.teamName": "Core Team",
    },
  };
}

describe("TeamForgeSessionTracker", () => {
  it("tracks lifecycle hooks, ignores internal generators, and streams scoped events", () => {
    const tracker = new TeamForgeSessionTracker();
    const globalMessages: DashboardStreamMessage[] = [];
    const ws1Messages: DashboardStreamMessage[] = [];
    const ws2Messages: DashboardStreamMessage[] = [];

    const unsubGlobal = tracker.subscribe(undefined, (m) => globalMessages.push(m));
    const unsubWs1 = tracker.subscribe("ws-1", (m) => ws1Messages.push(m));
    const unsubWs2 = tracker.subscribe("ws-2", (m) => ws2Messages.push(m));

    const orch = makeHookAgent({ id: "orch-1", workspaceId: "ws-1" });
    tracker.onAgentCreated(orch);
    tracker.onTurnBefore(orch);
    tracker.onPermissionBefore(orch, { id: "perm-1", toolName: "bash" } as never);
    tracker.onPermissionAfter(
      orch,
      { id: "perm-1", toolName: "bash" } as never,
      { behavior: "allow" } as never,
    );
    tracker.onTurnAfter(orch, { kind: "completed" });

    // Internal generator agent should be silently excluded
    const internalGen = makeHookAgent({
      id: "gen-internal",
      workspaceId: "ws-1",
      metadata: { [HANDOFF_METADATA_KEYS.internalGenerator]: true },
    });
    tracker.onAgentCreated(internalGen);
    tracker.onTurnBefore(internalGen);

    expect(globalMessages.length).toBe(5);
    expect(ws1Messages.length).toBe(5);
    expect(ws2Messages.length).toBe(0);
    expect(tracker.getRecentEvents("ws-1").map((e) => e.kind)).toEqual([
      "turn_completed",
      "permission_resolved",
      "permission_requested",
      "turn_started",
      "agent_created",
    ]);

    unsubGlobal();
    unsubWs1();
    unsubWs2();

    tracker.onHandoffExecuted({
      workspaceId: "ws-1",
      sourceAgentId: "orch-1",
      newAgentId: "orch-2",
      title: "Lead Orchestrator (Handoff #2)",
      generation: 2,
      provider: "claude",
      model: "claude-opus-4-6",
      teamId: "core",
      teamName: "Core Team",
    });

    // No new messages delivered after unsubscribe, but event is recorded
    expect(globalMessages.length).toBe(5);
    expect(tracker.getRecentEvents("ws-1")[0].kind).toBe("handoff_executed");
    expect(tracker.getRecentEvents("ws-1")[0].generation).toBe(2);
  });

  it("builds rich visual dashboard snapshots with resolved rosters, usage, and summary counts", async () => {
    const wsDir = "/tmp/payments-api";
    const effectiveTeam: EffectiveTeam = {
      globalTeamId: "core",
      globalTeamName: "Core Engineering",
      inheritanceChain: ["core"],
      orchestrator: {
        provider: "claude",
        model: "claude-opus-4-6",
        basePrompt: "Coordinate the team.",
      },
      handoff: {
        enabled: true,
        preserveTeamRoster: true,
        source: "global",
      },
      members: [
        {
          id: "architect",
          role: "Software Architect",
          provider: "claude",
          model: "claude-opus-4-6",
          prompt: "Review architecture.",
          source: "global",
        },
        {
          id: "qa",
          role: "QA Engineer",
          provider: "codex",
          model: "gpt-5.3-codex",
          prompt: "Write tests.",
          source: "global",
        },
      ],
      excludedMemberIds: [],
      domainContext: {
        files: [],
        rules: [],
        loadedFiles: [],
      },
      warnings: [],
    };

    const tracker = new TeamForgeSessionTracker();
    tracker.onTurnBefore(makeHookAgent({ id: "orch-1", workspaceId: "ws-1" }));
    tracker.onTurnAfter(makeHookAgent({ id: "orch-1", workspaceId: "ws-1" }), { kind: "completed" });

    const mockPaseo = {
      workspaces: {
        list: async () => ({
          entries: [
            {
              id: "ws-1",
              name: "Payments API",
              directory: wsDir,
              branch: "feat/dashboard",
            },
          ],
        }),
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "orch-1",
                workspaceId: "ws-1",
                title: "Orchestrator",
                provider: "claude",
                model: "claude-opus-4-6",
                status: "running",
                requiresAttention: false,
                pendingPermissions: [],
                backgroundWork: { count: 1 },
                metadata: {
                  "teamForge.teamId": "core",
                  "teamForge.teamName": "Core Engineering",
                  [HANDOFF_METADATA_KEYS.enabled]: true,
                  [HANDOFF_METADATA_KEYS.generation]: 1,
                },
                lastUsage: {
                  inputTokens: 40_000,
                  outputTokens: 5_000,
                  cachedInputTokens: 15_000,
                  totalCostUsd: 0.35,
                  contextWindowUsedTokens: 120_000,
                  contextWindowMaxTokens: 200_000,
                },
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:05:00.000Z",
                lastActivityAt: "2026-01-01T00:05:00.000Z",
              },
            },
            {
              agent: {
                id: "sub-qa",
                workspaceId: "ws-1",
                parentAgentId: "orch-1",
                title: "QA Engineer — E2E suite",
                provider: "codex",
                model: "gpt-5.3-codex",
                status: "idle",
                requiresAttention: true,
                attentionReason: "permission",
                pendingPermissions: [{ id: "p-1" }],
                metadata: {},
                lastUsage: {
                  inputTokens: 10_000,
                  outputTokens: 2_000,
                  totalCostUsd: 0.05,
                },
                createdAt: "2026-01-01T00:02:00.000Z",
                updatedAt: "2026-01-01T00:04:00.000Z",
              },
            },
            {
              agent: {
                id: "internal-hidden",
                workspaceId: "ws-1",
                title: "Internal Summarizer",
                provider: "claude",
                status: "closed",
                metadata: { [HANDOFF_METADATA_KEYS.internalGenerator]: true },
              },
            },
          ],
        }),
      },
    } as unknown as PaseoApi;

    const snapshot = await tracker.buildSnapshot({
      paseo: mockPaseo,
      includeClosed: true,
      includeBackground: true,
      resolveTeam: async () => ({ effectiveTeam }),
    });

    expect(snapshot.workspaces).toHaveLength(1);
    expect(snapshot.workspaces[0].teamName).toBe("Core Engineering");
    expect(snapshot.workspaces[0].handoffEnabled).toBe(true);
    expect(snapshot.workspaces[0].roster).toHaveLength(2);

    // QA roster member should match sub-qa!
    const qaRoster = snapshot.workspaces[0].roster.find((m) => m.id === "qa");
    expect(qaRoster?.activeSessionCount).toBe(1);
    expect(qaRoster?.runningSessionCount).toBe(0);

    // Internal generator agent must be excluded
    expect(snapshot.sessions.map((s) => s.id)).toEqual(["orch-1", "sub-qa"]);

    const orchSession = snapshot.sessions.find((s) => s.id === "orch-1")!;
    expect(orchSession.turnCount).toBe(1);
    expect(orchSession.usage?.contextUtilizationPct).toBe(60);
    expect(orchSession.backgroundWorkCount).toBe(1);

    const qaSession = snapshot.sessions.find((s) => s.id === "sub-qa")!;
    expect(qaSession.matchedMemberId).toBe("qa");
    expect(qaSession.pendingPermissionCount).toBe(1);

    expect(snapshot.summary.totalSessions).toBe(2);
    expect(snapshot.summary.runningSessions).toBe(1);
    expect(snapshot.summary.attentionSessions).toBe(1);
    expect(snapshot.summary.subagentSessions).toBe(1);
    expect(snapshot.summary.totalTokens).toBe(72_000);
    expect(snapshot.summary.totalCostUsd).toBeCloseTo(0.4, 5);
  });

  it("extracts parentAgentId from Paseo labels['paseo.parent-agent-id'] and matches bilingual Korean specialist roles", async () => {
    const tracker = new TeamForgeSessionTracker();
    const workBoosterTeam: EffectiveTeam = {
      globalTeamId: "work-booster",
      globalTeamName: "Work Booster",
      inheritanceChain: ["work-booster"],
      orchestrator: {
        provider: "pi",
        model: "gemini-4-neon",
        basePrompt: "Coordinate",
      },
      handoff: {
        enabled: true,
        preserveTeamRoster: true,
        defaultTargetProvider: "pi",
        defaultTargetModel: "gemini-4-neon",
        source: "global",
      },
      domainContext: { summary: "", rules: [], files: [], loadedFiles: [] },
      excludedMemberIds: [],
      warnings: [],
      members: [
        {
          id: "deploy-manager",
          role: "배포관리자 (Deploy & Merge Manager)",
          provider: "pi",
          model: "gemini-4-neon",
          prompt: "Deploy",
          source: "global",
        },
        {
          id: "qa",
          role: "QA (Server Tests, Dev E2E & Docs Sync)",
          provider: "pi",
          model: "gemini-4-neon",
          prompt: "QA",
          source: "global",
        },
      ],
    };

    const mockPaseo = {
      workspaces: {
        list: async () => ({
          entries: [
            { id: "ws-wb", name: "워크부스터", directory: "/tmp/boostree-works" },
          ],
        }),
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "orch-wb",
                workspaceId: "ws-wb",
                title: "다음 업무 무엇을 진행할지 보고해",
                provider: "pi",
                model: "gemini-4-neon",
                status: "idle",
                labels: {},
              },
            },
            {
              agent: {
                id: "sub-deploy",
                workspaceId: "ws-wb",
                title: "[배포관리자] Track 10B (#953→#954→#860) works-dev 순차배포",
                provider: "pi",
                model: "gemini-4-neon",
                status: "running",
                // Real Paseo AgentSnapshot carries parent linkage in labels, not top-level parentAgentId
                labels: {
                  "paseo.parent-server-id": "srv_1",
                  "paseo.parent-agent-id": "orch-wb",
                },
              },
            },
          ],
        }),
      },
    } as unknown as PaseoApi;

    const snapshot = await tracker.buildSnapshot({
      paseo: mockPaseo,
      resolveTeam: async () => ({ effectiveTeam: workBoosterTeam }),
    });

    const orch = snapshot.sessions.find((s) => s.id === "orch-wb")!;
    const deploy = snapshot.sessions.find((s) => s.id === "sub-deploy")!;

    expect(orch.parentAgentId).toBeNull();
    expect(orch.matchedMemberId).toBeNull();
    expect(orch.status).toBe("idle");

    expect(deploy.parentAgentId).toBe("orch-wb");
    expect(deploy.matchedMemberId).toBe("deploy-manager");
    expect(deploy.matchedMemberRole).toBe("배포관리자 (Deploy & Merge Manager)");
    expect(deploy.status).toBe("running");

    const deployRoster = snapshot.workspaces[0].roster.find((m) => m.id === "deploy-manager");
    expect(deployRoster?.runningSessionCount).toBe(1);
    expect(snapshot.summary.subagentSessions).toBe(1);
  });

  it("clears finished attention on stale subsessions after TTL while preserving full session history", async () => {
    const tracker = new TeamForgeSessionTracker();
    const nowMs = Date.parse("2026-01-01T00:15:00.000Z");

    const mockPaseo = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "ws-ttl", name: "TTL Workspace", directory: "/tmp/ttl-ws" }],
        }),
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "orch-root",
                workspaceId: "ws-ttl",
                title: "Orchestrator",
                provider: "claude",
                model: "claude-opus-4-6",
                status: "idle",
                requiresAttention: true,
                attentionReason: "finished",
                lastActivityAt: "2026-01-01T00:00:00.000Z", // 15m ago, root -> stays attention
                labels: {},
              },
            },
            {
              agent: {
                id: "sub-stale",
                workspaceId: "ws-ttl",
                title: "Old Finished Specialist",
                provider: "codex",
                model: "gpt-5.3-codex",
                status: "idle",
                requiresAttention: true,
                attentionReason: "finished",
                attentionTimestamp: "2026-01-01T00:05:00.000Z", // 10m ago >= 5m -> cleared
                lastActivityAt: "2026-01-01T00:05:00.000Z",
                labels: { "paseo.parent-agent-id": "orch-root" },
              },
            },
            {
              agent: {
                id: "sub-fresh",
                workspaceId: "ws-ttl",
                title: "Just Finished Specialist",
                provider: "codex",
                model: "gpt-5.3-codex",
                status: "idle",
                requiresAttention: true,
                attentionReason: "finished",
                attentionTimestamp: "2026-01-01T00:13:00.000Z", // 2m ago < 5m -> stays attention
                lastActivityAt: "2026-01-01T00:13:00.000Z",
                labels: { "paseo.parent-agent-id": "orch-root" },
              },
            },
            {
              agent: {
                id: "sub-perm",
                workspaceId: "ws-ttl",
                title: "Permission Waiting Specialist",
                provider: "codex",
                model: "gpt-5.3-codex",
                status: "idle",
                requiresAttention: true,
                attentionReason: "permission",
                pendingPermissions: [{ id: "perm-1" }],
                lastActivityAt: "2026-01-01T00:00:00.000Z", // 15m ago, permission -> stays attention
                labels: { "paseo.parent-agent-id": "orch-root" },
              },
            },
          ],
        }),
      },
    } as unknown as PaseoApi;

    const snapshot = await tracker.buildSnapshot({
      paseo: mockPaseo,
      subsessionFinishedTtlMs: 5 * 60_000,
      nowMs,
      resolveTeam: async () => ({ effectiveTeam: null }),
    });

    // All 4 sessions remain in snapshot history
    expect(snapshot.sessions).toHaveLength(4);

    const orch = snapshot.sessions.find((s) => s.id === "orch-root")!;
    const stale = snapshot.sessions.find((s) => s.id === "sub-stale")!;
    const fresh = snapshot.sessions.find((s) => s.id === "sub-fresh")!;
    const perm = snapshot.sessions.find((s) => s.id === "sub-perm")!;

    expect(orch.requiresAttention).toBe(true);
    expect(stale.status).toBe("idle");
    expect(stale.requiresAttention).toBe(false);
    expect(stale.attentionReason).toBeNull();
    expect(fresh.requiresAttention).toBe(true);
    expect(fresh.attentionReason).toBe("finished");
    expect(perm.requiresAttention).toBe(true);

    expect(snapshot.summary.attentionSessions).toBe(3);
    expect(snapshot.workspaces[0].attentionCount).toBe(3);
  });

  it("evicts archived telemetry to bound memory while preserving parent lookup cache", () => {
    const tracker = new TeamForgeSessionTracker();

    tracker.onAgentCreated({
      id: "sub-archived",
      workspaceId: "ws-mem",
      parentAgentId: "orch-parent",
      provider: "claude",
      cwd: "/tmp/ws-mem",
      title: "[Reviewer] Check PR",
      background: false,
      metadata: { "teamForge.teamId": "core" },
    });
    expect(tracker.getTrackedTelemetryCount()).toBe(1);
    expect(tracker.getKnownParentAgentId("sub-archived")).toBe("orch-parent");

    tracker.onAgentArchived({
      id: "sub-archived",
      workspaceId: "ws-mem",
      parentAgentId: "orch-parent",
      provider: "claude",
      cwd: "/tmp/ws-mem",
      title: "[Reviewer] Check PR",
      background: false,
      metadata: { "teamForge.teamId": "core" },
    });

    // Heavy telemetry entry is released, lightweight parent cache is kept
    expect(tracker.getTrackedTelemetryCount()).toBe(0);
    expect(tracker.getKnownParentAgentId("sub-archived")).toBe("orch-parent");

    // Verify LRU cap (<= 500) protects active turns from eviction
    tracker.onTurnBefore({
      id: "active-agent",
      workspaceId: "ws-mem",
      parentAgentId: null,
      provider: "claude",
      cwd: "/tmp/ws-mem",
      title: "Active Orchestrator",
      background: false,
      metadata: {},
    });

    for (let i = 0; i < 550; i += 1) {
      tracker.onAgentCreated({
        id: `idle-agent-${i}`,
        workspaceId: "ws-mem",
        parentAgentId: "active-agent",
        provider: "claude",
        cwd: "/tmp/ws-mem",
        title: `Sub ${i}`,
        background: false,
        metadata: {},
      });
    }

    expect(tracker.getTrackedTelemetryCount()).toBeLessThanOrEqual(500);
    expect(tracker.getKnownParentAgentId("idle-agent-0")).toBe("active-agent");
  });

  it("paginates agents.list across multiple pages via nextCursor and deduplicates IDs", async () => {
    const tracker = new TeamForgeSessionTracker();
    const calls: Array<string | undefined> = [];

    const mockPaseo = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "ws-page", title: "Paged Repo", workspaceDirectory: "/tmp/ws-page" }],
        }),
      },
      agents: {
        list: async (params: { page?: { cursor?: string; limit?: number } }) => {
          const cursor = params?.page?.cursor;
          calls.push(cursor);
          if (!cursor) {
            return {
              entries: [
                {
                  agent: {
                    id: "agent-1",
                    workspaceId: "ws-page",
                    title: "Orchestrator",
                    provider: "claude",
                    model: "claude-sonnet-4-6",
                    status: "idle",
                  },
                },
              ],
              pageInfo: { nextCursor: "cursor-page-2" },
            };
          }
          return {
            entries: [
              // Duplicate from page 1 should be skipped
              {
                agent: {
                  id: "agent-1",
                  workspaceId: "ws-page",
                  title: "Orchestrator",
                  provider: "claude",
                  model: "claude-sonnet-4-6",
                  status: "idle",
                },
              },
              {
                agent: {
                  id: "agent-2",
                  workspaceId: "ws-page",
                  title: "[Engineer] Page 2 Task",
                  provider: "codex",
                  model: "gpt-5.3-codex",
                  status: "running",
                  labels: { "paseo.parent-agent-id": "agent-1" },
                },
              },
            ],
            pageInfo: { nextCursor: null },
          };
        },
      },
    } as unknown as PaseoApi;

    const snapshot = await tracker.buildSnapshot({
      paseo: mockPaseo,
      resolveTeam: async () => ({ effectiveTeam: null }),
    });

    expect(calls).toEqual([undefined, "cursor-page-2"]);
    expect(snapshot.sessions.map((s) => s.id).sort()).toEqual(["agent-1", "agent-2"]);
  });
});
