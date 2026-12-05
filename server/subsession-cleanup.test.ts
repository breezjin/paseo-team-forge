import { describe, expect, it, vi } from "vitest";
import type { PaseoApi } from "./paseo-types";
import { HANDOFF_METADATA_KEYS } from "./handoff";
import {
  SubsessionAutoCleaner,
  selectCleanupCandidateSubsessions,
} from "./subsession-cleanup";

describe("server/subsession-cleanup", () => {
  const nowMs = Date.parse("2026-06-10T12:00:00.000Z");
  const hoursAgo = (h: number) => new Date(nowMs - h * 3_600_000).toISOString();

  it("selects only stale idle/closed subsessions and protects all critical agent types", () => {
    const rawAgents: Record<string, unknown>[] = [
      // Protected: root orchestrator (no parent)
      {
        id: "orch-root",
        workspaceId: "ws-1",
        title: "Main Orchestrator",
        status: "idle",
        lastActivityAt: hoursAgo(72),
      },
      // Protected: handoff continuation orchestrator
      {
        id: "orch-handoff",
        workspaceId: "ws-1",
        title: "Handoff Orchestrator",
        parentAgentId: "orch-root",
        status: "idle",
        metadata: { [HANDOFF_METADATA_KEYS.fromAgentId]: "orch-root" },
        lastActivityAt: hoursAgo(72),
      },
      // Protected: running subsession
      {
        id: "sub-running",
        workspaceId: "ws-1",
        title: "Running Specialist",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "running",
        lastActivityAt: hoursAgo(48),
      },
      // Protected: permission waiting subsession
      {
        id: "sub-permission",
        workspaceId: "ws-1",
        title: "Permission Waiting",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "idle",
        attentionReason: "permission",
        pendingPermissions: [{ id: "p-1" }],
        lastActivityAt: hoursAgo(48),
      },
      // Protected: error subsession
      {
        id: "sub-error",
        workspaceId: "ws-1",
        title: "Errored Specialist",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "error",
        attentionReason: "error",
        lastActivityAt: hoursAgo(48),
      },
      // Protected: active background work
      {
        id: "sub-bg-work",
        workspaceId: "ws-1",
        title: "Has Background Work",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "idle",
        backgroundWork: [{ id: "bg-1" }],
        lastActivityAt: hoursAgo(48),
      },
      // Protected: already archived
      {
        id: "sub-archived",
        workspaceId: "ws-1",
        title: "Already Archived",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "closed",
        archivedAt: hoursAgo(10),
        lastActivityAt: hoursAgo(48),
      },
      // Protected: background helper
      {
        id: "sub-helper",
        workspaceId: "ws-1",
        title: "Helper",
        labels: { "paseo.parent-agent-id": "orch-root" },
        background: true,
        status: "idle",
        lastActivityAt: hoursAgo(48),
      },
      // Protected: subsession that still has a non-archived child
      {
        id: "sub-mid-parent",
        workspaceId: "ws-1",
        title: "Sub-lead With Child",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "idle",
        lastActivityAt: hoursAgo(48),
      },
      // Eligible child of sub-mid-parent (old & closed)
      {
        id: "sub-leaf-old",
        workspaceId: "ws-1",
        title: "Old Leaf Subsession",
        labels: { "paseo.parent-agent-id": "sub-mid-parent" },
        status: "closed",
        lastActivityAt: hoursAgo(60),
      },
      // Protected: too fresh (2 hours ago < 24h)
      {
        id: "sub-fresh",
        workspaceId: "ws-1",
        title: "Fresh Specialist",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "idle",
        lastActivityAt: hoursAgo(2),
      },
      // Eligible: old idle finished subsession
      {
        id: "sub-old-idle",
        workspaceId: "ws-1",
        title: "Old Finished Specialist",
        labels: { "paseo.parent-agent-id": "orch-root" },
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        lastActivityAt: hoursAgo(30),
      },
    ];

    const candidates = selectCleanupCandidateSubsessions(rawAgents, {
      maxAgeMs: 24 * 3_600_000,
      keepRecentPerWorkspace: 0,
      nowMs,
    });

    // Sorted oldest-first: sub-leaf-old (60h) then sub-old-idle (30h)
    expect(candidates.map((c) => c.id)).toEqual(["sub-leaf-old", "sub-old-idle"]);
  });

  it("respects per-workspace newest-N retention buffer", () => {
    const rawAgents: Record<string, unknown>[] = [
      // Workspace 1: 2 fresh + 3 old -> keepRecent=2 protects the 2 fresh ones, so all 3 old are eligible
      {
        id: "w1-fresh-1",
        workspaceId: "ws-1",
        parentAgentId: "orch-1",
        status: "idle",
        lastActivityAt: hoursAgo(1),
      },
      {
        id: "w1-fresh-2",
        workspaceId: "ws-1",
        parentAgentId: "orch-1",
        status: "idle",
        lastActivityAt: hoursAgo(2),
      },
      {
        id: "w1-old-1",
        workspaceId: "ws-1",
        parentAgentId: "orch-1",
        status: "idle",
        lastActivityAt: hoursAgo(30),
      },
      {
        id: "w1-old-2",
        workspaceId: "ws-1",
        parentAgentId: "orch-1",
        status: "closed",
        lastActivityAt: hoursAgo(50),
      },
      // Workspace 2: ONLY 2 old subsessions -> keepRecent=2 protects BOTH
      {
        id: "w2-old-1",
        workspaceId: "ws-2",
        parentAgentId: "orch-2",
        status: "idle",
        lastActivityAt: hoursAgo(40),
      },
      {
        id: "w2-old-2",
        workspaceId: "ws-2",
        parentAgentId: "orch-2",
        status: "closed",
        lastActivityAt: hoursAgo(60),
      },
    ];

    const candidates = selectCleanupCandidateSubsessions(rawAgents, {
      maxAgeMs: 24 * 3_600_000,
      keepRecentPerWorkspace: 2,
      nowMs,
    });

    expect(candidates.map((c) => c.id)).toEqual(["w1-old-2", "w1-old-1"]);
  });

  it("supports dryRun preview, live archiving, partial error tolerance, and periodic tick gating", async () => {
    let currentNow = nowMs;
    let enabled = false;
    const archivedCalls: string[] = [];
    const onArchived = vi.fn();

    const mockPaseo = {
      agents: {
        list: vi.fn(async () => ({
          entries: [
            {
              agent: {
                id: "sub-ok",
                workspaceId: "ws-1",
                title: "Stale OK",
                labels: { "paseo.parent-agent-id": "orch-1" },
                status: "idle",
                lastActivityAt: hoursAgo(48),
              },
            },
            {
              agent: {
                id: "sub-fail",
                workspaceId: "ws-1",
                title: "Stale Flaky",
                labels: { "paseo.parent-agent-id": "orch-1" },
                status: "closed",
                lastActivityAt: hoursAgo(36),
              },
            },
          ],
          pageInfo: { nextCursor: null },
        })),
        ref: vi.fn((id: string) => ({
          archive: vi.fn(async () => {
            if (id === "sub-fail") {
              throw new Error("Transient daemon busy");
            }
            archivedCalls.push(id);
            return { archivedAt: new Date(currentNow).toISOString() };
          }),
        })),
      },
    } as unknown as PaseoApi;

    const cleaner = new SubsessionAutoCleaner({
      readConfig: async () => ({
        enabled,
        maxAgeHours: 24,
        maxAgeMs: 24 * 3_600_000,
        intervalMinutes: 60,
        intervalMs: 60 * 60_000,
        keepRecentPerWorkspace: 0,
      }),
      onArchived,
      now: () => currentNow,
    });

    // Disabled -> tick does zero work
    cleaner.attach(mockPaseo);
    expect(await cleaner.tick()).toBeNull();
    expect(mockPaseo.agents.list).not.toHaveBeenCalled();

    // Manual dryRun preview archives nothing
    const preview = await cleaner.run({ paseo: mockPaseo, dryRun: true, trigger: "manual" });
    expect(preview.dryRun).toBe(true);
    expect(preview.candidateCount).toBe(2);
    expect(preview.archivedCount).toBe(0);
    expect(archivedCalls).toEqual([]);

    // Enable auto-cleanup -> first tick runs immediately
    enabled = true;
    const autoRun1 = await cleaner.tick();
    expect(autoRun1).not.toBeNull();
    expect(autoRun1?.archivedIds).toEqual(["sub-ok"]);
    expect(autoRun1?.failedIds).toEqual(["sub-fail"]);
    expect(autoRun1?.lastAutoArchivedCount).toBe(1);
    expect(onArchived).toHaveBeenCalledWith(["sub-ok"]);

    // 30 minutes later (< 60m interval) -> tick skips
    currentNow += 30 * 60_000;
    expect(await cleaner.tick()).toBeNull();

    // 61 minutes after first auto run -> tick runs again
    currentNow += 31 * 60_000;
    const autoRun2 = await cleaner.tick();
    expect(autoRun2).not.toBeNull();
    expect(autoRun2?.archivedIds).toEqual(["sub-ok"]);
  });
});
