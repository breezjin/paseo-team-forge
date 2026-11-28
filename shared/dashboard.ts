import { z } from "zod";

export const DashboardEventKindSchema = z.enum([
  "agent_created",
  "turn_started",
  "turn_completed",
  "turn_failed",
  "turn_canceled",
  "permission_requested",
  "permission_resolved",
  "handoff_executed",
  "agent_closed",
  "agent_archived",
]);
export type DashboardEventKind = z.infer<typeof DashboardEventKindSchema>;

export const DashboardEventSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  kind: DashboardEventKindSchema,
  workspaceId: z.string().nullable(),
  agentId: z.string(),
  agentTitle: z.string().nullable(),
  parentAgentId: z.string().nullable(),
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  detail: z.string().nullable(),
  durationMs: z.number().nullable(),
  generation: z.number().int().min(1).nullable(),
});
export type DashboardEvent = z.infer<typeof DashboardEventSchema>;

export const AgentUsageMetricsSchema = z.object({
  inputTokens: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalCostUsd: z.number().nullable(),
  contextWindowUsedTokens: z.number().nullable(),
  contextWindowMaxTokens: z.number().nullable(),
  contextUtilizationPct: z.number().min(0).max(100).nullable(),
});
export type AgentUsageMetrics = z.infer<typeof AgentUsageMetricsSchema>;

export const DashboardAgentSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  title: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  background: z.boolean(),
  backgroundWorkCount: z.number().int().min(0),
  parentAgentId: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  requiresAttention: z.boolean(),
  attentionReason: z.string().nullable(),
  pendingPermissionCount: z.number().int().min(0),
  lastError: z.string().nullable(),
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  memberCount: z.number().int().min(0).nullable(),
  matchedMemberId: z.string().nullable(),
  matchedMemberRole: z.string().nullable(),
  handoffEnabled: z.boolean(),
  handoffGeneration: z.number().int().min(1),
  handoffFromAgentId: z.string().nullable(),
  turnCount: z.number().int().min(0),
  activeTurnStartedAt: z.string().nullable(),
  lastTurnDurationMs: z.number().nullable(),
  lastTurnOutcome: z.string().nullable(),
  usage: AgentUsageMetricsSchema.nullable(),
});
export type DashboardAgentSession = z.infer<typeof DashboardAgentSessionSchema>;

export const DashboardRosterMemberSchema = z.object({
  id: z.string(),
  role: z.string(),
  provider: z.string(),
  model: z.string(),
  source: z.enum(["global", "override", "local"]),
  activeSessionCount: z.number().int().min(0),
  runningSessionCount: z.number().int().min(0),
  totalSessionCount: z.number().int().min(0),
});
export type DashboardRosterMember = z.infer<typeof DashboardRosterMemberSchema>;

export const DashboardWorkspaceSummarySchema = z.object({
  workspaceId: z.string(),
  name: z.string(),
  directory: z.string().nullable(),
  branch: z.string().nullable(),
  projectName: z.string().nullable(),
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  inheritanceChain: z.array(z.string()),
  orchestratorProvider: z.string().nullable(),
  orchestratorModel: z.string().nullable(),
  handoffEnabled: z.boolean(),
  roster: z.array(DashboardRosterMemberSchema),
  runningCount: z.number().int().min(0),
  attentionCount: z.number().int().min(0),
  totalSessionCount: z.number().int().min(0),
});
export type DashboardWorkspaceSummary = z.infer<typeof DashboardWorkspaceSummarySchema>;

export const DashboardSummaryCountsSchema = z.object({
  totalSessions: z.number().int().min(0),
  teamForgeSessions: z.number().int().min(0),
  runningSessions: z.number().int().min(0),
  attentionSessions: z.number().int().min(0),
  errorSessions: z.number().int().min(0),
  idleSessions: z.number().int().min(0),
  subagentSessions: z.number().int().min(0),
  handoffChains: z.number().int().min(0),
  totalTurns: z.number().int().min(0),
  totalTokens: z.number().min(0),
  totalCostUsd: z.number().min(0),
  activeWorkspaces: z.number().int().min(0),
});
export type DashboardSummaryCounts = z.infer<typeof DashboardSummaryCountsSchema>;

export const SessionDashboardSnapshotSchema = z.object({
  generatedAt: z.string(),
  scopedWorkspaceId: z.string().nullable(),
  summary: DashboardSummaryCountsSchema,
  workspaces: z.array(DashboardWorkspaceSummarySchema),
  sessions: z.array(DashboardAgentSessionSchema),
  events: z.array(DashboardEventSchema),
});
export type SessionDashboardSnapshot = z.infer<typeof SessionDashboardSnapshotSchema>;

export const DashboardStreamMessageSchema = z.object({
  type: z.enum(["event", "refresh"]),
  timestamp: z.string(),
  event: DashboardEventSchema.optional(),
});
export type DashboardStreamMessage = z.infer<typeof DashboardStreamMessageSchema>;

export interface RosterMatchCandidate {
  id: string;
  role: string;
  provider: string;
  model: string;
}

export type SessionNodeRelation = "root" | "subagent" | "handoff";

export interface SessionTreeNode {
  session: DashboardAgentSession;
  relation: SessionNodeRelation;
  depth: number;
  children: SessionTreeNode[];
}

/**
 * Computes context window utilization percentage clamped to [0, 100].
 */
export function computeContextUtilizationPct(
  usedTokens: number | null | undefined,
  maxTokens: number | null | undefined,
): number | null {
  if (
    typeof usedTokens !== "number" ||
    typeof maxTokens !== "number" ||
    !Number.isFinite(usedTokens) ||
    !Number.isFinite(maxTokens) ||
    maxTokens <= 0 ||
    usedTokens < 0
  ) {
    return null;
  }
  const pct = Math.round((usedTokens / maxTokens) * 100);
  return Math.max(0, Math.min(100, pct));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matches a delegated subagent to a Team Forge specialist roster member by title/metadata hints.
 */
export function matchAgentToRosterMember(options: {
  title: string;
  provider?: string | null;
  model?: string | null;
  explicitMemberId?: string | null;
  members: readonly RosterMatchCandidate[];
}): { id: string; role: string } | null {
  const { title, provider, model, explicitMemberId, members } = options;
  if (members.length === 0) return null;

  if (explicitMemberId) {
    const exact = members.find(
      (m) => m.id.toLowerCase() === explicitMemberId.trim().toLowerCase(),
    );
    if (exact) return { id: exact.id, role: exact.role };
  }

  const normalizedTitle = title.trim().toLowerCase();
  if (!normalizedTitle) return null;

  let best: { member: RosterMatchCandidate; score: number } | null = null;

  for (const member of members) {
    const idLower = member.id.trim().toLowerCase();
    const roleLower = member.role.trim().toLowerCase();
    let score = 0;

    if (roleLower.length >= 2 && normalizedTitle.includes(roleLower)) {
      score += 100 + roleLower.length;
    }

    if (idLower.length >= 2) {
      const idBoundary = new RegExp(`(^|[^a-z0-9])${escapeRegExp(idLower)}($|[^a-z0-9])`, "i");
      if (idBoundary.test(normalizedTitle)) {
        score += 80 + idLower.length;
      }
    }

    // Partial significant word match on role name (e.g. "QA Reviewer" vs "QA & Code Reviewer")
    if (score === 0 && roleLower.length >= 3) {
      const roleWords = roleLower
        .split(/[^a-z0-9\u00c0-\u024f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/i)
        .filter((w) => w.length >= 3 && !["and", "the", "for", "with", "senior", "lead"].includes(w));
      if (roleWords.length > 0) {
        const matchedWords = roleWords.filter((w) => normalizedTitle.includes(w));
        if (matchedWords.length > 0 && matchedWords.length >= Math.ceil(roleWords.length * 0.6)) {
          score += 40 + matchedWords.length * 10;
        }
      }
    }

    if (score > 0) {
      if (provider && member.provider.toLowerCase() === provider.toLowerCase()) {
        score += 6;
      }
      if (model && member.model.toLowerCase() === model.toLowerCase()) {
        score += 6;
      }

      if (!best || score > best.score) {
        best = { member, score };
      }
    }
  }

  return best ? { id: best.member.id, role: best.member.role } : null;
}

function getSessionPriority(session: DashboardAgentSession): number {
  if (session.status === "running" || session.status === "initializing") return 0;
  if (session.requiresAttention || session.pendingPermissionCount > 0 || session.status === "error") {
    return 1;
  }
  if (session.status === "idle") return 2;
  return 3;
}

function getSessionTimestampMs(session: DashboardAgentSession): number {
  const raw = session.lastActivityAt ?? session.updatedAt ?? session.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareSessions(a: DashboardAgentSession, b: DashboardAgentSession): number {
  const prioDiff = getSessionPriority(a) - getSessionPriority(b);
  if (prioDiff !== 0) return prioDiff;
  const timeDiff = getSessionTimestampMs(b) - getSessionTimestampMs(a);
  if (timeDiff !== 0) return timeDiff;
  return a.title.localeCompare(b.title);
}

/**
 * Organizes flat sessions into hierarchical visual trees connecting:
 * - delegated subagents via `parentAgentId`
 * - orchestrator handoff lineages via `handoffFromAgentId`
 * Guarded against malformed cycles.
 */
export function buildSessionTrees(sessions: readonly DashboardAgentSession[]): SessionTreeNode[] {
  const byId = new Map<string, DashboardAgentSession>();
  for (const session of sessions) {
    byId.set(session.id, session);
  }

  const childrenMap = new Map<
    string,
    Array<{ session: DashboardAgentSession; relation: SessionNodeRelation }>
  >();
  const parentEdge = new Map<string, { parentId: string; relation: SessionNodeRelation }>();

  for (const session of sessions) {
    let parentId: string | null = null;
    let relation: SessionNodeRelation = "root";

    if (
      session.handoffFromAgentId &&
      session.handoffFromAgentId !== session.id &&
      byId.has(session.handoffFromAgentId)
    ) {
      parentId = session.handoffFromAgentId;
      relation = "handoff";
    } else if (
      session.parentAgentId &&
      session.parentAgentId !== session.id &&
      byId.has(session.parentAgentId)
    ) {
      parentId = session.parentAgentId;
      relation = "subagent";
    }

    if (parentId) {
      parentEdge.set(session.id, { parentId, relation });
    }
  }

  // Break any accidental cycles by promoting a cycle member back to root
  for (const session of sessions) {
    const visited = new Set<string>([session.id]);
    let cursor = parentEdge.get(session.id)?.parentId;
    while (cursor) {
      if (visited.has(cursor)) {
        parentEdge.delete(session.id);
        break;
      }
      visited.add(cursor);
      cursor = parentEdge.get(cursor)?.parentId;
    }
  }

  const roots: DashboardAgentSession[] = [];
  for (const session of sessions) {
    const edge = parentEdge.get(session.id);
    if (!edge) {
      roots.push(session);
    } else {
      const list = childrenMap.get(edge.parentId) ?? [];
      list.push({ session, relation: edge.relation });
      childrenMap.set(edge.parentId, list);
    }
  }

  roots.sort(compareSessions);

  const buildNode = (
    session: DashboardAgentSession,
    relation: SessionNodeRelation,
    depth: number,
  ): SessionTreeNode => {
    const childEntries = childrenMap.get(session.id) ?? [];
    childEntries.sort((a, b) => {
      // Show handoff continuations before subagents or by live priority
      if (a.relation !== b.relation && a.relation === "handoff") return -1;
      if (a.relation !== b.relation && b.relation === "handoff") return 1;
      return compareSessions(a.session, b.session);
    });

    return {
      session,
      relation,
      depth,
      children: childEntries.map((entry) => buildNode(entry.session, entry.relation, depth + 1)),
    };
  };

  return roots.map((root) => buildNode(root, "root", 0));
}

export function formatCompactTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatCostUsd(cost: number | null | undefined): string {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${String(remMinutes).padStart(2, "0")}m`;
}
