import path from "node:path";
import type { AgentPermissionRequest, AgentPermissionResponse, PaseoApi } from "./paseo-types";
import type {
  PluginHookAgent,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import {
  computeContextUtilizationPct,
  hasEffectiveAttention,
  isStaleFinishedSubsession,
  matchAgentToRosterMember,
  type AgentUsageMetrics,
  type DashboardAgentSession,
  type DashboardEvent,
  type DashboardEventKind,
  type DashboardRosterMember,
  type DashboardStreamMessage,
  type DashboardWorkspaceSummary,
  type SessionDashboardSnapshot,
} from "../shared/dashboard";
import type { EffectiveTeam } from "../shared/schema";
import { HANDOFF_METADATA_KEYS } from "./handoff";
import { resolveWorkspaceTeam } from "./store";

const MAX_RETAINED_EVENTS = 150;
const SNAPSHOT_EVENTS_LIMIT = 60;
const MAX_TELEMETRY_ENTRIES = 500;
const MAX_ARCHIVED_PARENT_CACHE = 500;
const SNAPSHOT_AGENT_PAGE_LIMIT = 200;
const SNAPSHOT_MAX_AGENT_PAGES = 5;

interface AgentLiveTelemetry {
  turnCount: number;
  activeTurnStartedAt: string | null;
  lastTurnDurationMs: number | null;
  lastTurnOutcome: string | null;
  pendingPermissionIds: Set<string>;
  lastKnownTitle: string | null;
  lastKnownWorkspaceId: string | null;
  lastKnownParentAgentId: string | null;
  lastKnownTeamId: string | null;
  lastKnownTeamName: string | null;
  lastKnownProvider: string | null;
  lastKnownModel: string | null;
}

interface DashboardSubscriber {
  workspaceId: string | null;
  send: (message: DashboardStreamMessage) => void;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function extractUsageMetrics(rawUsage: unknown): AgentUsageMetrics | null {
  const usage = readRecord(rawUsage);
  if (!usage) return null;

  const inputTokens = readNumber(usage.inputTokens);
  const cachedInputTokens = readNumber(usage.cachedInputTokens);
  const outputTokens = readNumber(usage.outputTokens);
  const totalCostUsd = readNumber(usage.totalCostUsd);
  const contextWindowUsedTokens = readNumber(usage.contextWindowUsedTokens);
  const contextWindowMaxTokens = readNumber(usage.contextWindowMaxTokens);
  const contextUtilizationPct = computeContextUtilizationPct(
    contextWindowUsedTokens,
    contextWindowMaxTokens,
  );

  if (
    inputTokens === null &&
    cachedInputTokens === null &&
    outputTokens === null &&
    totalCostUsd === null &&
    contextWindowUsedTokens === null &&
    contextWindowMaxTokens === null
  ) {
    return null;
  }

  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalCostUsd,
    contextWindowUsedTokens,
    contextWindowMaxTokens,
    contextUtilizationPct,
  };
}

function extractLastError(rawError: unknown): string | null {
  if (typeof rawError === "string" && rawError.trim().length > 0) {
    return rawError.trim();
  }
  const obj = readRecord(rawError);
  if (!obj) return null;
  return readString(obj.message) ?? readString(obj.error);
}

function extractPermissionDetail(request: AgentPermissionRequest): string | null {
  const rec = readRecord(request);
  if (!rec) return null;
  const toolName = readString(rec.toolName) ?? readString(rec.name) ?? readString(rec.kind);
  const title = readString(rec.title) ?? readString(rec.description);
  if (toolName && title && title !== toolName) {
    return `${toolName}: ${title}`.slice(0, 140);
  }
  return (title ?? toolName)?.slice(0, 140) ?? null;
}

function isInternalTeamForgeAgent(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true;
}

function parseGeneration(metadata: Record<string, unknown> | undefined): number {
  const raw = metadata?.[HANDOFF_METADATA_KEYS.generation];
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  return 1;
}

/**
 * Extracts parent agent linkage across Paseo runtime surfaces:
 * - `PluginHookAgent.parentAgentId` (lifecycle hook payloads)
 * - `AgentSnapshot.labels["paseo.parent-agent-id"]` (listAgents RPC snapshots)
 * - metadata / nested `parentAgent.id` / hook telemetry cache fallbacks
 */
function extractParentAgentId(
  agent: Record<string, unknown>,
  labels: Record<string, unknown> | undefined,
  metadata: Record<string, unknown> | undefined,
  tracked: AgentLiveTelemetry | undefined,
): string | null {
  return (
    readString(agent.parentAgentId) ??
    readString(readRecord(agent.parentAgent)?.id) ??
    readString(labels?.["paseo.parent-agent-id"]) ??
    readString(labels?.["parentAgentId"]) ??
    readString(metadata?.["paseo.parent-agent-id"]) ??
    tracked?.lastKnownParentAgentId ??
    null
  );
}

export interface BuildDashboardSnapshotOptions {
  paseo: PaseoApi;
  workspaceId?: string;
  includeClosed?: boolean;
  includeBackground?: boolean;
  /**
   * Milliseconds after which an unacknowledged finished subsession automatically settles into idle
   * (clearing its finished-attention indicator while keeping full session history intact).
   * 0 or omitted disables auto-dismiss.
   */
  subsessionFinishedTtlMs?: number;
  nowMs?: number;
  resolveTeam?: (cwd: string) => Promise<{ effectiveTeam: EffectiveTeam | null }>;
}

/**
 * Tracks real-time Team Forge & Paseo agent session telemetry via lifecycle hooks,
 * emits live events to subscribed clients, and assembles rich visual dashboard snapshots.
 */
export class TeamForgeSessionTracker {
  private readonly telemetry = new Map<string, AgentLiveTelemetry>();
  private readonly archivedParentById = new Map<string, string>();
  private readonly events: DashboardEvent[] = [];
  private readonly subscribers = new Set<DashboardSubscriber>();
  private eventSeq = 0;

  getKnownParentAgentId(agentId: string): string | null {
    return (
      this.telemetry.get(agentId)?.lastKnownParentAgentId ??
      this.archivedParentById.get(agentId) ??
      null
    );
  }

  getKnownModel(agentId: string): string | null {
    return this.telemetry.get(agentId)?.lastKnownModel ?? null;
  }

  getTrackedTelemetryCount(): number {
    return this.telemetry.size;
  }

  subscribe(
    workspaceId: string | undefined,
    send: (message: DashboardStreamMessage) => void,
  ): () => void {
    const subscriber: DashboardSubscriber = {
      workspaceId: workspaceId ?? null,
      send,
    };
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  notifyRefresh(workspaceId?: string | null): void {
    const message: DashboardStreamMessage = {
      type: "refresh",
      timestamp: new Date().toISOString(),
    };
    this.broadcast(message, workspaceId ?? null);
  }

  getRecentEvents(workspaceId?: string | null, limit = SNAPSHOT_EVENTS_LIMIT): DashboardEvent[] {
    const filtered = workspaceId
      ? this.events.filter((e) => e.workspaceId === workspaceId)
      : this.events;
    return filtered.slice(0, limit);
  }

  private recordArchivedParent(agentId: string, parentId: string | null | undefined): void {
    if (!parentId) return;
    if (this.archivedParentById.has(agentId)) {
      this.archivedParentById.delete(agentId);
    }
    this.archivedParentById.set(agentId, parentId);
    while (this.archivedParentById.size > MAX_ARCHIVED_PARENT_CACHE) {
      const oldestKey = this.archivedParentById.keys().next().value;
      if (oldestKey === undefined) break;
      this.archivedParentById.delete(oldestKey);
    }
  }

  private evictTelemetryIfNeeded(): void {
    if (this.telemetry.size <= MAX_TELEMETRY_ENTRIES) return;
    for (const [id, entry] of this.telemetry.entries()) {
      if (this.telemetry.size <= MAX_TELEMETRY_ENTRIES) break;
      if (entry.activeTurnStartedAt !== null || entry.pendingPermissionIds.size > 0) {
        continue;
      }
      if (entry.lastKnownParentAgentId) {
        this.recordArchivedParent(id, entry.lastKnownParentAgentId);
      }
      this.telemetry.delete(id);
    }
  }

  private getOrCreateTelemetry(agentId: string): AgentLiveTelemetry {
    let entry = this.telemetry.get(agentId);
    if (entry) {
      // Refresh LRU insertion order
      this.telemetry.delete(agentId);
      this.telemetry.set(agentId, entry);
      return entry;
    }
    entry = {
      turnCount: 0,
      activeTurnStartedAt: null,
      lastTurnDurationMs: null,
      lastTurnOutcome: null,
      pendingPermissionIds: new Set<string>(),
      lastKnownTitle: null,
      lastKnownWorkspaceId: null,
      lastKnownParentAgentId: this.archivedParentById.get(agentId) ?? null,
      lastKnownTeamId: null,
      lastKnownTeamName: null,
      lastKnownProvider: null,
      lastKnownModel: null,
    };
    this.telemetry.set(agentId, entry);
    this.evictTelemetryIfNeeded();
    return entry;
  }

  private syncMetadata(entry: AgentLiveTelemetry, agent: PluginHookAgent): void {
    const metadata = readRecord(agent.metadata);
    const labels = readRecord((agent as unknown as Record<string, unknown>).labels);
    if (agent.title) entry.lastKnownTitle = agent.title;
    if (agent.workspaceId) entry.lastKnownWorkspaceId = agent.workspaceId;
    if (agent.provider) entry.lastKnownProvider = agent.provider;
    const parentId =
      readString(agent.parentAgentId) ??
      readString(labels?.["paseo.parent-agent-id"]) ??
      readString(metadata?.["paseo.parent-agent-id"]);
    if (parentId) entry.lastKnownParentAgentId = parentId;
    const teamId = readString(metadata?.["teamForge.teamId"]);
    const teamName = readString(metadata?.["teamForge.teamName"]);
    if (teamId) entry.lastKnownTeamId = teamId;
    if (teamName) entry.lastKnownTeamName = teamName;
  }

  private recordEvent(input: {
    kind: DashboardEventKind;
    workspaceId: string | null;
    agentId: string;
    agentTitle?: string | null;
    parentAgentId?: string | null;
    teamId?: string | null;
    teamName?: string | null;
    provider?: string | null;
    model?: string | null;
    detail?: string | null;
    durationMs?: number | null;
    generation?: number | null;
  }): DashboardEvent {
    const timestamp = new Date().toISOString();
    this.eventSeq += 1;
    const event: DashboardEvent = {
      id: `evt_${Date.now()}_${this.eventSeq}`,
      timestamp,
      kind: input.kind,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      agentTitle: input.agentTitle ?? null,
      parentAgentId: input.parentAgentId ?? null,
      teamId: input.teamId ?? null,
      teamName: input.teamName ?? null,
      provider: input.provider ?? null,
      model: input.model ?? null,
      detail: input.detail ?? null,
      durationMs: input.durationMs ?? null,
      generation: input.generation ?? null,
    };

    this.events.unshift(event);
    if (this.events.length > MAX_RETAINED_EVENTS) {
      this.events.length = MAX_RETAINED_EVENTS;
    }

    this.broadcast(
      {
        type: "event",
        timestamp,
        event,
      },
      event.workspaceId,
    );

    return event;
  }

  private broadcast(message: DashboardStreamMessage, eventWorkspaceId: string | null): void {
    for (const sub of this.subscribers) {
      if (sub.workspaceId && eventWorkspaceId && sub.workspaceId !== eventWorkspaceId) {
        continue;
      }
      try {
        sub.send(message);
      } catch {
        // Subscriber stream closed; will be cleaned up on signal abort
      }
    }
  }

  onAgentCreated(agent: PluginHookAgent): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);

    const generation = parseGeneration(metadata);
    const isHandoffChild = Boolean(readString(metadata?.[HANDOFF_METADATA_KEYS.fromAgentId]));
    const detail = isHandoffChild
      ? `Gen #${generation}`
      : agent.parentAgentId
        ? "Subagent"
        : null;

    this.recordEvent({
      kind: "agent_created",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
      detail,
      generation: isHandoffChild ? generation : null,
    });
  }

  onTurnBefore(agent: PluginHookAgent): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);
    entry.turnCount += 1;
    entry.activeTurnStartedAt = new Date().toISOString();

    this.recordEvent({
      kind: "turn_started",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
      detail: `Turn #${entry.turnCount}`,
    });
  }

  onTurnAfter(agent: PluginHookAgent, outcome: PluginTurnOutcome): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);

    let durationMs: number | null = null;
    if (entry.activeTurnStartedAt) {
      const startedMs = Date.parse(entry.activeTurnStartedAt);
      if (Number.isFinite(startedMs)) {
        durationMs = Math.max(0, Date.now() - startedMs);
      }
    }
    entry.activeTurnStartedAt = null;
    entry.lastTurnDurationMs = durationMs;
    entry.lastTurnOutcome = outcome.kind;

    const kind: DashboardEventKind =
      outcome.kind === "completed"
        ? "turn_completed"
        : outcome.kind === "failed"
          ? "turn_failed"
          : "turn_canceled";

    const detail =
      outcome.kind === "failed"
        ? outcome.error.message.slice(0, 160)
        : outcome.kind === "canceled"
          ? outcome.reason.slice(0, 120)
          : entry.turnCount > 0
            ? `Turn #${entry.turnCount}`
            : null;

    this.recordEvent({
      kind,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
      detail,
      durationMs,
    });
  }

  onPermissionBefore(agent: PluginHookAgent, request: AgentPermissionRequest): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);
    const reqRec = readRecord(request);
    const reqId = readString(reqRec?.id) ?? readString(reqRec?.requestId);
    if (reqId) {
      entry.pendingPermissionIds.add(reqId);
    }

    this.recordEvent({
      kind: "permission_requested",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
      detail: extractPermissionDetail(request),
    });
  }

  onPermissionAfter(
    agent: PluginHookAgent,
    requestId: string,
    resolution: AgentPermissionResponse,
  ): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);
    entry.pendingPermissionIds.delete(requestId);

    const resRec = readRecord(resolution);
    const decision =
      readString(resRec?.behavior) ??
      readString(resRec?.decision) ??
      readString(resRec?.status) ??
      null;

    this.recordEvent({
      kind: "permission_resolved",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
      detail: decision,
    });
  }

  onAgentClosed(agent: PluginHookAgent): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const entry = this.getOrCreateTelemetry(agent.id);
    this.syncMetadata(entry, agent);
    entry.activeTurnStartedAt = null;
    entry.pendingPermissionIds.clear();

    this.recordEvent({
      kind: "agent_closed",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: agent.title ?? entry.lastKnownTitle,
      parentAgentId: agent.parentAgentId,
      teamId: entry.lastKnownTeamId,
      teamName: entry.lastKnownTeamName,
      provider: agent.provider,
      model: entry.lastKnownModel,
    });
  }

  onAgentArchived(agent: PluginHookAgent): void {
    const metadata = readRecord(agent.metadata);
    if (isInternalTeamForgeAgent(metadata)) return;

    const existing = this.telemetry.get(agent.id);
    const parentId =
      readString(agent.parentAgentId) ??
      readString(readRecord((agent as unknown as Record<string, unknown>).labels)?.["paseo.parent-agent-id"]) ??
      readString(metadata?.["paseo.parent-agent-id"]) ??
      existing?.lastKnownParentAgentId ??
      this.archivedParentById.get(agent.id) ??
      null;
    const teamId = readString(metadata?.["teamForge.teamId"]) ?? existing?.lastKnownTeamId ?? null;
    const teamName =
      readString(metadata?.["teamForge.teamName"]) ?? existing?.lastKnownTeamName ?? null;
    const title = agent.title ?? existing?.lastKnownTitle ?? null;
    const model = existing?.lastKnownModel ?? null;

    // Release full telemetry for archived agents so long-running daemons keep bounded memory,
    // retaining only a compact bounded parent lookup cache.
    this.telemetry.delete(agent.id);
    this.recordArchivedParent(agent.id, parentId);

    this.recordEvent({
      kind: "agent_archived",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      agentTitle: title,
      parentAgentId: parentId,
      teamId,
      teamName,
      provider: agent.provider,
      model,
    });
  }

  onHandoffExecuted(input: {
    workspaceId: string;
    sourceAgentId: string;
    newAgentId: string;
    title: string;
    provider: string;
    model: string;
    generation: number;
    teamId?: string | null;
    teamName?: string | null;
  }): void {
    const entry = this.getOrCreateTelemetry(input.newAgentId);
    entry.lastKnownTitle = input.title;
    entry.lastKnownWorkspaceId = input.workspaceId;
    entry.lastKnownProvider = input.provider;
    entry.lastKnownModel = input.model;
    if (input.teamId) entry.lastKnownTeamId = input.teamId;
    if (input.teamName) entry.lastKnownTeamName = input.teamName;

    this.recordEvent({
      kind: "handoff_executed",
      workspaceId: input.workspaceId,
      agentId: input.newAgentId,
      agentTitle: input.title,
      parentAgentId: input.sourceAgentId,
      teamId: input.teamId ?? null,
      teamName: input.teamName ?? null,
      provider: input.provider,
      model: input.model,
      detail: `${input.provider}/${input.model} • Gen #${input.generation}`,
      generation: input.generation,
    });
  }

  async buildSnapshot(
    options: BuildDashboardSnapshotOptions,
  ): Promise<SessionDashboardSnapshot> {
    const {
      paseo,
      workspaceId: scopedWorkspaceId,
      includeClosed = true,
      includeBackground = true,
      subsessionFinishedTtlMs = 0,
      nowMs = Date.now(),
      resolveTeam = (cwd: string) => resolveWorkspaceTeam(cwd),
    } = options;

    const listActiveAgents = async (): Promise<Array<{ agent: Record<string, unknown> }>> => {
      const entries: Array<{ agent: Record<string, unknown> }> = [];
      const seenIds = new Set<string>();
      let cursor: string | undefined;

      for (let page = 0; page < SNAPSHOT_MAX_AGENT_PAGES; page += 1) {
        const response = (await paseo.agents
          .list({
            filter: {
              includeArchived: false,
              includeBackground,
            },
            page: cursor
              ? { limit: SNAPSHOT_AGENT_PAGE_LIMIT, cursor }
              : { limit: SNAPSHOT_AGENT_PAGE_LIMIT },
            sort: [{ key: "updated_at", direction: "desc" }],
          })
          .catch(() => null)) as {
          entries?: Array<{ agent: Record<string, unknown> }>;
          pageInfo?: { nextCursor?: string | null };
          nextCursor?: string | null;
        } | null;

        if (!response || !Array.isArray(response.entries) || response.entries.length === 0) {
          break;
        }

        for (const item of response.entries) {
          const agentRec = readRecord(item?.agent);
          const id = readString(agentRec?.id);
          if (id) {
            if (seenIds.has(id)) continue;
            seenIds.add(id);
          }
          entries.push(item);
        }

        const next = readString(response.pageInfo?.nextCursor) ?? readString(response.nextCursor);
        if (!next || next === cursor) {
          break;
        }
        cursor = next;
      }

      return entries;
    };

    const [workspacesResult, agentEntries] = await Promise.all([
      paseo.workspaces
        .list({ page: { limit: 100 } })
        .catch(() => ({ entries: [] as Array<Record<string, unknown>> })),
      listActiveAgents(),
    ]);
    const agentsResult = { entries: agentEntries };

    // Map workspaces by id & normalized directory
    const workspaceById = new Map<
      string,
      {
        id: string;
        name: string;
        directory: string | null;
        branch: string | null;
        projectName: string | null;
      }
    >();
    const workspaceIdByDir = new Map<string, string>();

    for (const rawWs of workspacesResult.entries as Array<Record<string, unknown>>) {
      const id = readString(rawWs.id);
      if (!id) continue;
      if (scopedWorkspaceId && id !== scopedWorkspaceId) continue;

      const directory =
        readString(rawWs.workspaceDirectory) ??
        readString(rawWs.directory) ??
        readString(rawWs.cwd);
      const name =
        readString(rawWs.title) ??
        readString(rawWs.name) ??
        (directory ? path.basename(directory) : `Workspace ${id.slice(0, 8)}`);
      const branch = readString(rawWs.branch) ?? readString(rawWs.gitBranch);
      const projectName = readString(rawWs.projectDisplayName) ?? readString(rawWs.projectName);

      workspaceById.set(id, { id, name, directory, branch, projectName });
      if (directory) {
        workspaceIdByDir.set(path.resolve(directory), id);
      }
    }

    // If scopedWorkspaceId wasn't returned by workspaces.list(), try resolving it directly via ref()
    if (scopedWorkspaceId && !workspaceById.has(scopedWorkspaceId)) {
      try {
        const handle = paseo.workspaces.ref(scopedWorkspaceId);
        const current = (handle.current() ?? (await handle.refresh())) as Record<
          string,
          unknown
        > | null;
        const directory =
          readString(current?.workspaceDirectory) ??
          readString(current?.directory) ??
          readString(handle.directory);
        const name =
          readString(current?.title) ??
          readString(current?.name) ??
          readString(handle.name) ??
          (directory ? path.basename(directory) : `Workspace ${scopedWorkspaceId.slice(0, 8)}`);
        workspaceById.set(scopedWorkspaceId, {
          id: scopedWorkspaceId,
          name,
          directory,
          branch: readString(current?.branch),
          projectName: readString(current?.projectDisplayName),
        });
        if (directory) {
          workspaceIdByDir.set(path.resolve(directory), scopedWorkspaceId);
        }
      } catch {
        // Ignore missing workspace ref
      }
    }

    // Resolve Team Forge effective teams per workspace in parallel
    const effectiveTeamByWorkspaceId = new Map<string, EffectiveTeam>();
    await Promise.all(
      [...workspaceById.values()].map(async (ws) => {
        if (!ws.directory) return;
        try {
          const resolved = await resolveTeam(ws.directory);
          if (resolved.effectiveTeam) {
            effectiveTeamByWorkspaceId.set(ws.id, resolved.effectiveTeam);
          }
        } catch {
          // Non-Team-Forge workspace or unreadable overlay; ignore gracefully
        }
      }),
    );

    const sessions: DashboardAgentSession[] = [];

    for (const entry of agentsResult.entries as Array<{ agent: Record<string, unknown> }>) {
      const agent = readRecord(entry?.agent);
      if (!agent) continue;

      const id = readString(agent.id);
      if (!id) continue;

      const metadata = readRecord(agent.metadata);
      if (isInternalTeamForgeAgent(metadata)) continue;

      const status = readString(agent.status) ?? "idle";
      if (!includeClosed && status === "closed") continue;

      const background = readBoolean(agent.background) ?? false;
      const agentCwd = readString(agent.cwd);
      const rawWorkspaceId = readString(agent.workspaceId);
      const resolvedWorkspaceId =
        rawWorkspaceId ??
        (agentCwd ? workspaceIdByDir.get(path.resolve(agentCwd)) ?? null : null);

      if (scopedWorkspaceId) {
        const scopedWs = workspaceById.get(scopedWorkspaceId);
        const matchesById = resolvedWorkspaceId === scopedWorkspaceId;
        const matchesByDir =
          !rawWorkspaceId &&
          scopedWs?.directory &&
          agentCwd &&
          path.resolve(agentCwd) === path.resolve(scopedWs.directory);
        if (!matchesById && !matchesByDir) continue;
      }

      const wsInfo = resolvedWorkspaceId ? workspaceById.get(resolvedWorkspaceId) : undefined;
      const effectiveTeam = resolvedWorkspaceId
        ? effectiveTeamByWorkspaceId.get(resolvedWorkspaceId) ?? null
        : null;

      const tracked = this.telemetry.get(id);
      const labels = readRecord(agent.labels);
      const parentAgentId = extractParentAgentId(agent, labels, metadata, tracked);
      const handoffFromAgentId = readString(metadata?.[HANDOFF_METADATA_KEYS.fromAgentId]);
      const handoffGeneration = parseGeneration(metadata);
      const explicitHandoffEnabled = readBoolean(metadata?.[HANDOFF_METADATA_KEYS.enabled]);
      const handoffEnabled =
        explicitHandoffEnabled !== null
          ? explicitHandoffEnabled
          : effectiveTeam?.handoff.enabled ?? false;

      const title = readString(agent.title) ?? `Agent ${id.slice(0, 8)}`;
      const provider = readString(agent.provider) ?? "unknown";
      const model = readString(agent.model);

      const teamId =
        readString(metadata?.["teamForge.teamId"]) ?? effectiveTeam?.globalTeamId ?? null;
      const teamName =
        readString(metadata?.["teamForge.teamName"]) ?? effectiveTeam?.globalTeamName ?? null;
      const memberCount =
        readNumber(metadata?.["teamForge.memberCount"]) ??
        (effectiveTeam ? effectiveTeam.members.length : null);

      const isSubagent = Boolean(parentAgentId) && !handoffFromAgentId;
      const explicitMemberId = readString(metadata?.["teamForge.memberId"]);
      const matchedMember = effectiveTeam
        ? isSubagent || explicitMemberId
          ? matchAgentToRosterMember({
              title,
              provider,
              model,
              explicitMemberId,
              members: effectiveTeam.members,
            })
          : !handoffFromAgentId
            ? matchAgentToRosterMember({
                title,
                provider,
                model,
                members: effectiveTeam.members,
                requireLeadingTag: true,
              })
            : null
        : null;

      const pendingPermissionsRaw = Array.isArray(agent.pendingPermissions)
        ? agent.pendingPermissions
        : [];
      if (tracked && model) {
        tracked.lastKnownModel = model;
      }

      const pendingPermissionCount = Math.max(
        pendingPermissionsRaw.length,
        tracked?.pendingPermissionIds.size ?? 0,
      );

      const activeTurnObj = readRecord(agent.activeTurn);
      const activeTurnStartedAt =
        tracked?.activeTurnStartedAt ??
        readString(activeTurnObj?.startedAt) ??
        (status === "running"
          ? readString(agent.lastActivityAt) ?? readString(agent.updatedAt)
          : null);

      const rawAttentionReason =
        readString(agent.attentionReason) ??
        (pendingPermissionCount > 0 ? "permission" : status === "error" ? "error" : null);
      const attentionTimestamp = readString(agent.attentionTimestamp);
      const rawRequiresAttention =
        readBoolean(agent.requiresAttention) === true ||
        pendingPermissionCount > 0 ||
        status === "error";

      const updatedAt = readString(agent.updatedAt);
      const lastActivityAt = readString(agent.lastActivityAt) ?? updatedAt;

      const attentionInput = {
        status,
        requiresAttention: rawRequiresAttention,
        attentionReason: rawAttentionReason,
        attentionTimestamp,
        pendingPermissionCount,
        parentAgentId,
        matchedMemberId: matchedMember?.id ?? null,
        handoffFromAgentId,
        lastActivityAt,
        updatedAt,
      };
      const isStaleFinished = isStaleFinishedSubsession(
        attentionInput,
        subsessionFinishedTtlMs,
        nowMs,
      );
      const requiresAttention = hasEffectiveAttention(
        attentionInput,
        subsessionFinishedTtlMs,
        nowMs,
      );
      const attentionReason = isStaleFinished ? null : rawAttentionReason;

      const backgroundWork = readRecord(agent.backgroundWork);
      const backgroundWorkCount = Math.max(0, Math.floor(readNumber(backgroundWork?.count) ?? 0));

      const usage = extractUsageMetrics(agent.lastUsage);

      sessions.push({
        id,
        workspaceId: resolvedWorkspaceId,
        workspaceName: wsInfo?.name ?? null,
        title,
        provider,
        model,
        status,
        background,
        backgroundWorkCount,
        parentAgentId,
        createdAt: readString(agent.createdAt),
        updatedAt,
        lastActivityAt,
        requiresAttention,
        attentionReason,
        attentionTimestamp,
        pendingPermissionCount,
        lastError: extractLastError(agent.lastError),
        teamId,
        teamName,
        memberCount: memberCount !== null ? Math.max(0, Math.floor(memberCount)) : null,
        matchedMemberId: matchedMember?.id ?? null,
        matchedMemberRole: matchedMember?.role ?? null,
        handoffEnabled,
        handoffGeneration,
        handoffFromAgentId,
        turnCount: tracked?.turnCount ?? (activeTurnObj ? 1 : 0),
        activeTurnStartedAt,
        lastTurnDurationMs: tracked?.lastTurnDurationMs ?? null,
        lastTurnOutcome: tracked?.lastTurnOutcome ?? null,
        usage,
      });
    }

    // Group sessions by workspace for workspace summaries & roster coverage
    const sessionsByWorkspace = new Map<string, DashboardAgentSession[]>();
    for (const session of sessions) {
      if (!session.workspaceId) continue;
      const list = sessionsByWorkspace.get(session.workspaceId) ?? [];
      list.push(session);
      sessionsByWorkspace.set(session.workspaceId, list);
    }

    const workspaces: DashboardWorkspaceSummary[] = [];
    for (const ws of workspaceById.values()) {
      const wsSessions = sessionsByWorkspace.get(ws.id) ?? [];
      const effectiveTeam = effectiveTeamByWorkspaceId.get(ws.id) ?? null;

      // In global view, include workspaces that either have a Team Forge team or have live sessions
      if (!scopedWorkspaceId && !effectiveTeam && wsSessions.length === 0) {
        continue;
      }

      const roster: DashboardRosterMember[] = (effectiveTeam?.members ?? []).map((member) => {
        const matched = wsSessions.filter((s) => s.matchedMemberId === member.id);
        const runningCount = matched.filter(
          (s) => s.status === "running" || s.status === "initializing",
        ).length;
        const activeCount = matched.filter((s) => s.status !== "closed").length;

        return {
          id: member.id,
          role: member.role,
          provider: member.provider,
          model: member.model,
          source: member.source,
          activeSessionCount: activeCount,
          runningSessionCount: runningCount,
          totalSessionCount: matched.length,
        };
      });

      const runningCount = wsSessions.filter(
        (s) => s.status === "running" || s.status === "initializing",
      ).length;
      const attentionCount = wsSessions.filter(
        (s) => s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error",
      ).length;

      workspaces.push({
        workspaceId: ws.id,
        name: ws.name,
        directory: ws.directory,
        branch: ws.branch,
        projectName: ws.projectName,
        teamId: effectiveTeam?.globalTeamId ?? null,
        teamName: effectiveTeam?.globalTeamName ?? null,
        inheritanceChain: effectiveTeam?.inheritanceChain ?? [],
        orchestratorProvider: effectiveTeam?.orchestrator.provider ?? null,
        orchestratorModel: effectiveTeam?.orchestrator.model ?? null,
        handoffEnabled: effectiveTeam?.handoff.enabled ?? false,
        roster,
        runningCount,
        attentionCount,
        totalSessionCount: wsSessions.length,
      });
    }

    // Sort workspaces: active running first, then attention, then Team Forge configured, then name
    workspaces.sort((a, b) => {
      if (b.runningCount !== a.runningCount) return b.runningCount - a.runningCount;
      if (b.attentionCount !== a.attentionCount) return b.attentionCount - a.attentionCount;
      if (b.totalSessionCount !== a.totalSessionCount) {
        return b.totalSessionCount - a.totalSessionCount;
      }
      if (Boolean(b.teamId) !== Boolean(a.teamId)) return b.teamId ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

    // Aggregate KPI summary counts
    let teamForgeSessions = 0;
    let runningSessions = 0;
    let attentionSessions = 0;
    let errorSessions = 0;
    let idleSessions = 0;
    let subagentSessions = 0;
    let handoffChains = 0;
    let totalTurns = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;

    for (const s of sessions) {
      if (s.teamId) teamForgeSessions += 1;
      if (s.status === "running" || s.status === "initializing") runningSessions += 1;
      else if (s.status === "error") errorSessions += 1;
      else if (s.status === "idle") idleSessions += 1;

      if (s.requiresAttention || s.pendingPermissionCount > 0 || s.status === "error") {
        attentionSessions += 1;
      }
      if (s.parentAgentId && !s.handoffFromAgentId) {
        subagentSessions += 1;
      }
      if (s.handoffGeneration > 1 || s.handoffFromAgentId) {
        handoffChains += 1;
      }
      totalTurns += s.turnCount;

      if (s.usage) {
        const sessionTokens =
          (s.usage.inputTokens ?? 0) +
          (s.usage.outputTokens ?? 0) +
          (s.usage.cachedInputTokens ?? 0);
        if (sessionTokens > 0) {
          totalTokens += sessionTokens;
        } else if (s.usage.contextWindowUsedTokens) {
          totalTokens += s.usage.contextWindowUsedTokens;
        }
        if (s.usage.totalCostUsd && s.usage.totalCostUsd > 0) {
          totalCostUsd += s.usage.totalCostUsd;
        }
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      scopedWorkspaceId: scopedWorkspaceId ?? null,
      summary: {
        totalSessions: sessions.length,
        teamForgeSessions,
        runningSessions,
        attentionSessions,
        errorSessions,
        idleSessions,
        subagentSessions,
        handoffChains,
        totalTurns,
        totalTokens,
        totalCostUsd,
        activeWorkspaces: workspaces.filter(
          (w) => w.totalSessionCount > 0 || Boolean(w.teamId),
        ).length,
      },
      workspaces,
      sessions,
      events: this.getRecentEvents(scopedWorkspaceId ?? null, SNAPSHOT_EVENTS_LIMIT),
    };
  }
}
