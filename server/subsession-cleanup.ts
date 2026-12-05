import type { PaseoApi } from "./paseo-types";
import type { CleanupSubsessionCandidate, CleanupSubsessionsResult } from "../shared/rpc";
import type { ResolvedAutoCleanupSettings } from "../shared/settings";
import { HANDOFF_METADATA_KEYS } from "./handoff";

const MAX_LIST_PAGES = 4;
const LIST_PAGE_LIMIT = 250;
const DEFAULT_MAX_BATCH_SIZE = 50;
const MAX_PREVIEW_CANDIDATES = 30;

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readTimestampMs(value: unknown): number | null {
  const text = readString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function extractParentId(
  agent: Record<string, unknown>,
  knownParentById?: (agentId: string) => string | null,
): string | null {
  const labels = readRecord(agent.labels);
  const metadata = readRecord(agent.metadata);
  const id = readString(agent.id);
  return (
    readString(agent.parentAgentId) ??
    readString(readRecord(agent.parentAgent)?.id) ??
    readString(labels?.["paseo.parent-agent-id"]) ??
    readString(labels?.["parentAgentId"]) ??
    readString(metadata?.["paseo.parent-agent-id"]) ??
    (id && knownParentById ? knownParentById(id) : null) ??
    null
  );
}

function extractHandoffFromAgentId(agent: Record<string, unknown>): string | null {
  const labels = readRecord(agent.labels);
  const metadata = readRecord(agent.metadata);
  return (
    readString(metadata?.[HANDOFF_METADATA_KEYS.fromAgentId]) ??
    readString(labels?.[HANDOFF_METADATA_KEYS.fromAgentId]) ??
    null
  );
}

function hasPendingPermissions(agent: Record<string, unknown>): boolean {
  if (Array.isArray(agent.pendingPermissions) && agent.pendingPermissions.length > 0) {
    return true;
  }
  if (typeof agent.pendingPermissionCount === "number" && agent.pendingPermissionCount > 0) {
    return true;
  }
  return false;
}

function hasActiveBackgroundWork(agent: Record<string, unknown>): boolean {
  if (Array.isArray(agent.backgroundWork) && agent.backgroundWork.length > 0) {
    return true;
  }
  if (agent.activeTurn != null) {
    return true;
  }
  return false;
}

export interface SelectCleanupCandidatesOptions {
  maxAgeMs: number;
  keepRecentPerWorkspace: number;
  nowMs?: number;
  workspaceId?: string;
  maxBatchSize?: number;
  getKnownParentId?: (agentId: string) => string | null;
}

/**
 * Pure, deterministic selector for safe periodic archiving of stale, inactive subsessions.
 *
 * Protected sessions (NEVER selected):
 * - Root / orchestrator sessions (no parentAgentId)
 * - Handoff continuation orchestrators (handoffFromAgentId set)
 * - Already-archived sessions (archivedAt set)
 * - Background helper / internal Team Forge generator agents
 * - Running, initializing, or error sessions (only "idle" or "closed" are eligible)
 * - Sessions with pending permission prompts, active turns/background work, or error/permission attention
 * - Subsessions that currently have any non-archived child subagents
 * - The newest N non-archived subsessions in each workspace (keepRecentPerWorkspace)
 */
export function selectCleanupCandidateSubsessions(
  rawAgents: readonly Record<string, unknown>[],
  options: SelectCleanupCandidatesOptions,
): CleanupSubsessionCandidate[] {
  const {
    maxAgeMs,
    keepRecentPerWorkspace,
    nowMs = Date.now(),
    workspaceId: scopedWorkspaceId,
    maxBatchSize = DEFAULT_MAX_BATCH_SIZE,
    getKnownParentId,
  } = options;

  if (maxAgeMs <= 0) {
    return [];
  }

  // First pass: index parent relationships among all non-archived agents so we never
  // archive a subsession that itself has non-archived child subagents.
  const parentsWithActiveChildren = new Set<string>();
  const parsedAgents: Array<{
    agent: Record<string, unknown>;
    id: string;
    parentAgentId: string | null;
    workspaceId: string | null;
    lastActivityIso: string | null;
    lastActivityMs: number | null;
  }> = [];

  for (const agent of rawAgents) {
    const id = readString(agent.id);
    if (!id) continue;
    if (readString(agent.archivedAt)) continue;

    const parentAgentId = extractParentId(agent, getKnownParentId);
    if (parentAgentId) {
      parentsWithActiveChildren.add(parentAgentId);
    }

    const workspaceId = readString(agent.workspaceId);
    const lastActivityIso =
      readString(agent.lastActivityAt) ??
      readString(agent.updatedAt) ??
      readString(agent.createdAt);
    const lastActivityMs = readTimestampMs(lastActivityIso);

    parsedAgents.push({
      agent,
      id,
      parentAgentId,
      workspaceId,
      lastActivityIso,
      lastActivityMs,
    });
  }

  // Build per-workspace recency protection set across ALL non-archived subsessions
  // (excluding background helpers and handoffs) so fresh subsessions naturally fill
  // the newest-N buffer while workspaces with only a few old subsessions keep them.
  const protectedRecentIds = new Set<string>();
  if (keepRecentPerWorkspace > 0) {
    const subsessionsByWorkspace = new Map<
      string,
      Array<{ id: string; sortMs: number }>
    >();
    for (const item of parsedAgents) {
      if (!item.parentAgentId) continue;
      if (item.agent.background === true) continue;
      const metadata = readRecord(item.agent.metadata);
      if (metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) continue;
      if (extractHandoffFromAgentId(item.agent)) continue;

      const bucketKey = item.workspaceId ?? "__global__";
      const list = subsessionsByWorkspace.get(bucketKey) ?? [];
      list.push({ id: item.id, sortMs: item.lastActivityMs ?? nowMs });
      subsessionsByWorkspace.set(bucketKey, list);
    }

    for (const list of subsessionsByWorkspace.values()) {
      list.sort((a, b) => b.sortMs - a.sortMs);
      for (let i = 0; i < Math.min(keepRecentPerWorkspace, list.length); i++) {
        protectedRecentIds.add(list[i].id);
      }
    }
  }

  const candidates: CleanupSubsessionCandidate[] = [];

  for (const item of parsedAgents) {
    const { agent, id, parentAgentId, workspaceId, lastActivityIso, lastActivityMs } = item;

    // 1. Strictly subsessions only
    if (!parentAgentId) continue;
    // 2. Optional workspace filter
    if (scopedWorkspaceId && workspaceId !== scopedWorkspaceId) continue;
    // 3. Never archive background helpers or internal generator agents
    if (agent.background === true) continue;
    const metadata = readRecord(agent.metadata);
    if (metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) continue;
    // 4. Never archive handoff continuations
    if (extractHandoffFromAgentId(agent)) continue;
    // 5. Only clean inactive statuses
    const rawStatus = readString(agent.status);
    if (rawStatus !== "idle" && rawStatus !== "closed") continue;
    // 6. Never archive sessions awaiting permissions or errored
    if (hasPendingPermissions(agent)) continue;
    const attentionReason = readString(agent.attentionReason);
    if (attentionReason === "permission" || attentionReason === "error") continue;
    // 7. Never archive sessions with active turns or background work
    if (hasActiveBackgroundWork(agent)) continue;
    // 8. Never archive a subsession that itself has non-archived children
    if (parentsWithActiveChildren.has(id)) continue;
    // 9. Respect per-workspace newest-N retention buffer
    if (protectedRecentIds.has(id)) continue;
    // 10. Must have a valid timestamp strictly older than maxAgeMs
    if (!lastActivityIso || lastActivityMs === null) continue;
    const ageMs = nowMs - lastActivityMs;
    if (ageMs < maxAgeMs) continue;

    candidates.push({
      id,
      title: readString(agent.title) ?? `Subsession ${id.slice(0, 8)}`,
      workspaceId,
      parentAgentId,
      status: rawStatus,
      lastActivityAt: lastActivityIso,
      ageMs,
    });
  }

  // Archive oldest candidates first, capped per sweep for daemon safety
  candidates.sort((a, b) => b.ageMs - a.ageMs);
  return candidates.slice(0, Math.max(1, maxBatchSize));
}

async function listNonArchivedAgents(paseo: PaseoApi): Promise<Record<string, unknown>[]> {
  const agents: Record<string, unknown>[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const result = await paseo.agents.list({
      filter: {
        includeArchived: false,
        includeBackground: false,
      },
      page: cursor ? { limit: LIST_PAGE_LIMIT, cursor } : { limit: LIST_PAGE_LIMIT },
      sort: [{ key: "updated_at", direction: "desc" }],
    });

    const entries = Array.isArray(result?.entries) ? result.entries : [];
    for (const entry of entries) {
      const rec = readRecord(entry);
      const agent = readRecord(rec?.agent) ?? rec;
      if (agent) agents.push(agent);
    }

    const nextCursor = readString(readRecord(result?.pageInfo)?.nextCursor);
    if (!nextCursor || entries.length === 0) break;
    cursor = nextCursor;
  }

  return agents;
}

export interface SubsessionAutoCleanerOptions {
  readConfig: () => Promise<ResolvedAutoCleanupSettings>;
  getKnownParentId?: (agentId: string) => string | null;
  onArchived?: (archivedIds: string[]) => void;
  now?: () => number;
}

/**
 * Coordinates opt-in periodic and manual archiving of stale, inactive subsessions.
 */
export class SubsessionAutoCleaner {
  private latestPaseo: PaseoApi | null = null;
  private lastAutoRunAtMs: number | null = null;
  private lastAutoArchivedCount = 0;
  private inFlight: Promise<CleanupSubsessionsResult> | null = null;

  private readonly readConfig: () => Promise<ResolvedAutoCleanupSettings>;
  private readonly getKnownParentId?: (agentId: string) => string | null;
  private readonly onArchived?: (archivedIds: string[]) => void;
  private readonly now: () => number;

  constructor(options: SubsessionAutoCleanerOptions) {
    this.readConfig = options.readConfig;
    this.getKnownParentId = options.getKnownParentId;
    this.onArchived = options.onArchived;
    this.now = options.now ?? (() => Date.now());
  }

  attach(paseo: PaseoApi | null | undefined): void {
    if (paseo) {
      this.latestPaseo = paseo;
    }
  }

  async run(options: {
    paseo: PaseoApi;
    dryRun?: boolean;
    workspaceId?: string;
    trigger?: "manual" | "auto";
  }): Promise<CleanupSubsessionsResult> {
    this.attach(options.paseo);

    if (this.inFlight) {
      return this.inFlight;
    }

    const task = this.executeRun(options).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  private async executeRun(options: {
    paseo: PaseoApi;
    dryRun?: boolean;
    workspaceId?: string;
    trigger?: "manual" | "auto";
  }): Promise<CleanupSubsessionsResult> {
    const config = await this.readConfig();
    const nowMs = this.now();
    const dryRun = options.dryRun === true;
    const trigger = options.trigger ?? "manual";

    const rawAgents = await listNonArchivedAgents(options.paseo);
    const candidates = selectCleanupCandidateSubsessions(rawAgents, {
      maxAgeMs: config.maxAgeMs,
      keepRecentPerWorkspace: config.keepRecentPerWorkspace,
      nowMs,
      workspaceId: options.workspaceId,
      getKnownParentId: this.getKnownParentId,
    });

    const archivedIds: string[] = [];
    const failedIds: string[] = [];

    if (!dryRun) {
      for (const candidate of candidates) {
        try {
          await options.paseo.agents.ref(candidate.id).archive();
          archivedIds.push(candidate.id);
        } catch (error) {
          failedIds.push(candidate.id);
          console.warn(
            `[team-forge] Failed to archive stale subsession ${candidate.id}:`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }

      if (archivedIds.length > 0) {
        this.onArchived?.(archivedIds);
      }

      if (trigger === "auto") {
        this.lastAutoRunAtMs = nowMs;
        this.lastAutoArchivedCount = archivedIds.length;
      }
    }

    const nextAutoRunAt =
      config.enabled
        ? new Date(
            (this.lastAutoRunAtMs ?? nowMs) + config.intervalMs,
          ).toISOString()
        : null;

    return {
      dryRun,
      scannedCount: rawAgents.length,
      candidateCount: candidates.length,
      archivedCount: archivedIds.length,
      archivedIds,
      failedIds,
      candidates: candidates.slice(0, MAX_PREVIEW_CANDIDATES),
      ranAt: new Date(nowMs).toISOString(),
      autoEnabled: config.enabled,
      lastAutoRunAt:
        this.lastAutoRunAtMs !== null ? new Date(this.lastAutoRunAtMs).toISOString() : null,
      lastAutoArchivedCount: this.lastAutoArchivedCount,
      nextAutoRunAt,
    };
  }

  /**
   * Periodic lightweight check driven by a server interval.
   * Does zero daemon work when auto-cleanup is disabled or interval has not elapsed.
   */
  async tick(): Promise<CleanupSubsessionsResult | null> {
    if (!this.latestPaseo || this.inFlight) {
      return null;
    }

    const config = await this.readConfig();
    if (!config.enabled) {
      return null;
    }

    const nowMs = this.now();
    if (
      this.lastAutoRunAtMs !== null &&
      nowMs - this.lastAutoRunAtMs < config.intervalMs
    ) {
      return null;
    }

    return this.run({
      paseo: this.latestPaseo,
      dryRun: false,
      trigger: "auto",
    });
  }
}
