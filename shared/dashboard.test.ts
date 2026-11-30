import { describe, expect, it } from "vitest";
import {
  buildSessionTrees,
  computeContextUtilizationPct,
  formatCompactTokens,
  formatCostUsd,
  formatDurationMs,
  matchAgentToRosterMember,
  type DashboardAgentSession,
} from "./dashboard";

function makeSession(overrides: Partial<DashboardAgentSession> = {}): DashboardAgentSession {
  return {
    id: overrides.id ?? "agent-1",
    title: overrides.title ?? "Orchestrator",
    workspaceId: overrides.workspaceId ?? "ws-1",
    workspaceName: overrides.workspaceName ?? "demo-ws",
    parentAgentId: overrides.parentAgentId ?? null,
    provider: overrides.provider ?? "claude",
    model: overrides.model ?? "claude-sonnet-4-6",
    status: overrides.status ?? "idle",
    background: overrides.background ?? false,
    requiresAttention: overrides.requiresAttention ?? false,
    attentionReason: overrides.attentionReason ?? null,
    pendingPermissionCount: overrides.pendingPermissionCount ?? 0,
    backgroundWorkCount: overrides.backgroundWorkCount ?? 0,
    teamId: overrides.teamId ?? "core",
    teamName: overrides.teamName ?? "Core Engineering",
    memberCount: overrides.memberCount ?? 2,
    matchedMemberId: overrides.matchedMemberId ?? null,
    matchedMemberRole: overrides.matchedMemberRole ?? null,
    handoffEnabled: overrides.handoffEnabled ?? true,
    handoffGeneration: overrides.handoffGeneration ?? 1,
    handoffFromAgentId: overrides.handoffFromAgentId ?? null,
    turnCount: overrides.turnCount ?? 0,
    activeTurnStartedAt: overrides.activeTurnStartedAt ?? null,
    lastTurnDurationMs: overrides.lastTurnDurationMs ?? null,
    lastTurnOutcome: overrides.lastTurnOutcome ?? null,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:01:00.000Z",
    lastActivityAt: overrides.lastActivityAt ?? "2026-01-01T00:01:00.000Z",
    lastError: overrides.lastError ?? null,
    usage: overrides.usage ?? null,
  };
}

describe("dashboard helpers", () => {
  it("computes clamped context utilization percentages", () => {
    expect(computeContextUtilizationPct(50_000, 200_000)).toBe(25);
    expect(computeContextUtilizationPct(250_000, 200_000)).toBe(100);
    expect(computeContextUtilizationPct(-5, 200_000)).toBeNull();
    expect(computeContextUtilizationPct(100, 0)).toBeNull();
    expect(computeContextUtilizationPct(null, 200_000)).toBeNull();
  });

  it("matches subagents to roster members by metadata, title, or provider/model", () => {
    const members = [
      { id: "architect", role: "Software Architect", provider: "claude", model: "claude-opus-4-6" },
      { id: "qa", role: "QA Reviewer", provider: "codex", model: "gpt-5.3-codex" },
    ];

    expect(
      matchAgentToRosterMember({
        title: "Any",
        provider: "claude",
        model: "x",
        explicitMemberId: "qa",
        members,
      })?.id,
    ).toBe("qa");

    expect(
      matchAgentToRosterMember({
        title: "Software Architect — API Review",
        provider: "claude",
        model: "claude-sonnet-4-6",
        members,
      })?.id,
    ).toBe("architect");

    expect(
      matchAgentToRosterMember({
        title: "Delegate qa tests",
        provider: "codex",
        model: "gpt-5.3-codex",
        members,
      })?.id,
    ).toBe("qa");

    expect(
      matchAgentToRosterMember({
        title: "Unrelated task",
        provider: "gemini",
        model: "gemini-2.5-pro",
        members,
      }),
    ).toBeNull();
  });

  it("builds session trees prioritizing handoff edges over parentAgentId", () => {
    const root = makeSession({
      id: "orch-1",
      title: "Orchestrator",
      status: "idle",
      lastActivityAt: "2026-01-01T00:05:00.000Z",
    });
    const sub = makeSession({
      id: "sub-1",
      title: "QA Reviewer",
      parentAgentId: "orch-1",
      status: "running",
      lastActivityAt: "2026-01-01T00:06:00.000Z",
    });
    const handoffChild = makeSession({
      id: "orch-2",
      title: "Orchestrator (Handoff #2)",
      parentAgentId: "orch-1",
      handoffFromAgentId: "orch-1",
      handoffGeneration: 2,
      status: "running",
      lastActivityAt: "2026-01-01T00:07:00.000Z",
    });
    const handoffSub = makeSession({
      id: "sub-2",
      title: "Senior Engineer",
      parentAgentId: "orch-2",
      status: "idle",
      lastActivityAt: "2026-01-01T00:08:00.000Z",
    });

    const trees = buildSessionTrees([sub, handoffSub, root, handoffChild]);
    expect(trees).toHaveLength(1);
    expect(trees[0].session.id).toBe("orch-1");
    expect(trees[0].relation).toBe("root");
    expect(trees[0].depth).toBe(0);

    const childrenById = Object.fromEntries(trees[0].children.map((c) => [c.session.id, c]));
    expect(childrenById["orch-2"].relation).toBe("handoff");
    expect(childrenById["orch-2"].depth).toBe(1);
    expect(childrenById["orch-2"].children[0].session.id).toBe("sub-2");
    expect(childrenById["orch-2"].children[0].relation).toBe("subagent");
    expect(childrenById["orch-2"].children[0].depth).toBe(2);

    expect(childrenById["sub-1"].relation).toBe("subagent");
    expect(childrenById["sub-1"].depth).toBe(1);
  });

  it("handles cyclical parent references safely without infinite recursion", () => {
    const a = makeSession({ id: "a", parentAgentId: "b" });
    const b = makeSession({ id: "b", parentAgentId: "a" });
    const trees = buildSessionTrees([a, b]);
    const visited = new Set<string>();
    const walk = (nodes: typeof trees) => {
      for (const n of nodes) {
        visited.add(n.session.id);
        walk(n.children);
      }
    };
    walk(trees);
    expect(visited.size).toBe(2);
  });

  it("formats compact tokens, USD cost, and durations", () => {
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(1_240)).toBe("1.2k");
    expect(formatCompactTokens(12_400)).toBe("12k");
    expect(formatCompactTokens(250_000)).toBe("250k");
    expect(formatCompactTokens(1_500_000)).toBe("1.5M");

    expect(formatCostUsd(0.0023)).toBe("$0.0023");
    expect(formatCostUsd(0.42)).toBe("$0.42");
    expect(formatCostUsd(12.5)).toBe("$12.50");

    expect(formatDurationMs(450)).toBe("450ms");
    expect(formatDurationMs(4_200)).toBe("4s");
    expect(formatDurationMs(125_000)).toBe("2m 05s");
    expect(formatDurationMs(3_720_000)).toBe("1h 02m");
  });

  it("matches bilingual parenthesized roles and bracketed tags ([배포관리자], [QA], [아키텍트])", () => {
    const members = [
      {
        id: "deploy-manager",
        role: "배포관리자 (Deploy & Merge Manager)",
        provider: "pi",
        model: "gemini-4-neon",
      },
      {
        id: "qa",
        role: "QA (Server Tests, Dev E2E & Docs Sync)",
        provider: "pi",
        model: "gemini-4-neon",
      },
      {
        id: "architect",
        role: "시스템 아키텍트 (Work Booster Architecture)",
        provider: "pi",
        model: "gemini-4-neon",
      },
      {
        id: "frontend-dev",
        role: "프론트개발자 (React/shadcn Frontend)",
        provider: "pi",
        model: "gemini-4-neon",
      },
    ];

    expect(
      matchAgentToRosterMember({
        title: "[배포관리자] Track 10B (#953→#954→#860) works-dev 순차배포",
        members,
      })?.id,
    ).toBe("deploy-manager");

    expect(
      matchAgentToRosterMember({
        title: "[QA] Track 10B-DOCS 사업자·사업장 한국어 도움말 갱신",
        members,
      })?.id,
    ).toBe("qa");

    expect(
      matchAgentToRosterMember({
        title: "[아키텍트] Track 10B Option A 아키텍처·스키마 설계",
        members,
      })?.id,
    ).toBe("architect");

    // requireLeadingTag only matches explicit leading [Role] tags, never ordinary orchestrator titles
    expect(
      matchAgentToRosterMember({
        title: "다음 업무 무엇을 진행할지 보고해 (배포관리자 확인 필요)",
        members,
        requireLeadingTag: true,
      }),
    ).toBeNull();

    expect(
      matchAgentToRosterMember({
        title: "[프론트개발자] 단독 실행 UI 수정",
        members,
        requireLeadingTag: true,
      })?.id,
    ).toBe("frontend-dev");
  });
});
