import path from "node:path";
import type { PaseoApi } from "./paseo-types";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { ProviderSelection, WorkspaceAgentSummary } from "../shared/rpc";
import type { EffectiveTeam } from "../shared/schema";
import { LOCALE_BY_CODE, type SupportedLocale } from "../shared/settings";
import {
  fetchProviderCatalog,
  resolveValidSelection,
  type ProviderCatalog,
} from "./providers";

type JsonPrimitive = string | number | boolean | null;

export const HANDOFF_METADATA_KEYS = {
  enabled: "teamForge.handoff.enabled",
  fromAgentId: "teamForge.handoff.fromAgentId",
  generation: "teamForge.handoff.generation",
  preserveTeamRoster: "teamForge.handoff.preserveTeamRoster",
  disablePromptInjection: "teamForge.disablePromptInjection",
  internalGenerator: "teamForge.internalGenerator",
} as const;

const SUMMARY_TIMEOUT_MS = 75_000;
const MAX_TRANSCRIPT_CHARS = 16_000;
const MAX_SINGLE_ENTRY_CHARS = 1_600;

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readGeneration(metadata: Record<string, unknown> | undefined): number {
  const raw = metadata?.[HANDOFF_METADATA_KEYS.generation];
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  return 1;
}

/**
 * Determines whether Orchestrator Handoff is enabled for a given agent session.
 * Per-agent metadata override (e.g. composer toggle) takes priority over team/workspace config.
 */
export function resolveHandoffEnabledForAgent(
  metadata: Record<string, unknown> | undefined,
  effectiveTeam: EffectiveTeam | null,
): boolean {
  const explicit = readBoolean(metadata?.[HANDOFF_METADATA_KEYS.enabled]);
  if (explicit !== undefined) {
    return explicit;
  }
  return effectiveTeam?.handoff.enabled ?? false;
}

/**
 * Computes a clean `[Handoff #N] ...` title without stacking repeated prefixes.
 */
export function buildHandoffTitle(
  sourceTitle: string | undefined,
  task: string | undefined,
  generation: number,
  mode: "auto" | "manual" | "reset" = "auto",
  teamName?: string,
): string {
  const rawBase =
    readString(task) ??
    readString(sourceTitle) ??
    (mode === "reset" ? readString(teamName) : undefined) ??
    "Orchestrator Session";
  const stripped = rawBase
    .replace(/^\[(?:Handoff|Fresh|Reset)(?:\s*#\d+)?\]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const base = stripped.length > 0 ? stripped : "Orchestrator Session";
  const clipped = base.length > 72 ? `${base.slice(0, 69)}...` : base;
  if (mode === "reset") {
    const tag = generation > 1 ? `[Fresh #${generation}]` : "[Fresh]";
    return `${tag} ${clipped}`;
  }
  const tag = generation > 2 ? `[Handoff #${generation}]` : "[Handoff]";
  return `${tag} ${clipped}`;
}

/**
 * Metadata attached to the newly spawned handoff orchestrator agent.
 */
export function buildHandoffAgentMetadata(options: {
  sourceAgentId?: string | null;
  previousMetadata?: Record<string, unknown>;
  teamId?: string;
  teamName?: string;
  preserveTeamRoster: boolean;
  handoffEnabled?: boolean;
}): { metadata: Record<string, JsonPrimitive>; generation: number } {
  const generation = options.sourceAgentId ? readGeneration(options.previousMetadata) + 1 : 1;
  const metadata: Record<string, JsonPrimitive> = {
    [HANDOFF_METADATA_KEYS.enabled]: options.handoffEnabled ?? true,
    [HANDOFF_METADATA_KEYS.generation]: generation,
    [HANDOFF_METADATA_KEYS.preserveTeamRoster]: options.preserveTeamRoster,
  };

  if (options.sourceAgentId) {
    metadata[HANDOFF_METADATA_KEYS.fromAgentId] = options.sourceAgentId;
  }
  if (options.teamId) {
    metadata["teamForge.teamId"] = options.teamId;
  }
  if (options.teamName) {
    metadata["teamForge.teamName"] = options.teamName;
  }
  if (!options.preserveTeamRoster) {
    metadata[HANDOFF_METADATA_KEYS.disablePromptInjection] = true;
  }

  return { metadata, generation };
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n... (truncated)`;
}

/**
 * Formats recent Paseo timeline entries into a bounded transcript for handoff summarization.
 */
export function formatTimelineForHandoff(
  entries: readonly { item?: Record<string, unknown> }[],
  maxChars = MAX_TRANSCRIPT_CHARS,
): string {
  const chunks: string[] = [];

  for (const entry of entries) {
    const item = entry.item;
    if (!item || typeof item !== "object") continue;

    const type = item.type;
    if (type === "user_message" && typeof item.text === "string" && item.text.trim()) {
      chunks.push(`### User\n${truncateText(item.text, MAX_SINGLE_ENTRY_CHARS)}`);
    } else if (type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      chunks.push(`### Assistant\n${truncateText(item.text, MAX_SINGLE_ENTRY_CHARS)}`);
    } else if (type === "tool_call") {
      const name = readString(item.name) ?? "tool";
      const status = readString(item.status) ?? "completed";
      const detail =
        typeof item.summary === "string"
          ? item.summary
          : typeof item.error === "string"
            ? `error: ${item.error}`
            : "";
      chunks.push(
        `- [Tool \`${name}\` (${status})]${detail ? ` ${truncateText(detail, 260)}` : ""}`,
      );
    } else if (type === "compaction" && typeof item.summary === "string" && item.summary.trim()) {
      chunks.push(`### Earlier Context Summary\n${truncateText(item.summary, MAX_SINGLE_ENTRY_CHARS)}`);
    }
  }

  if (chunks.length === 0) {
    return "";
  }

  // Keep the most recent items within maxChars budget.
  const kept: string[] = [];
  let total = 0;
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const piece = chunks[i];
    if (kept.length > 0 && total + piece.length + 2 > maxChars) {
      break;
    }
    kept.push(piece);
    total += piece.length + 2;
  }
  kept.reverse();
  return kept.join("\n\n");
}

/**
 * Deterministic fallback handoff briefing (paseo-handoff format) used when
 * background LLM summarization is skipped or unavailable.
 */
/**
 * Ultra-lightweight initialization prompt for Force Reset Handoff (`briefingMode: "reset"`).
 * Replaces `/clear` by starting a fresh, zero-bloat team orchestrator without carrying
 * over stale conversation history or waiting on a background AI summarizer.
 */
export function buildResetHandoffBriefing(options: {
  effectiveTeam: EffectiveTeam | null;
  task?: string;
  instructions?: string;
  preferredLanguage?: SupportedLocale;
  archivedSubsessionsCount?: number;
}): string {
  const lang = options.preferredLanguage ?? "en";
  const teamName = options.effectiveTeam?.globalTeamName;
  const members = options.effectiveTeam?.members ?? [];
  const task = readString(options.task);
  const instructions = readString(options.instructions);
  const lines: string[] = [];

  if (lang === "ko") {
    lines.push(
      "## 기본 초기화 최적화 세션 (Force Reset Handoff)",
      "- 이전 대화 기록과 낡은 컨텍스트를 가져오지 않고, 팀 세션을 최소 상태로 최적화해 새로 시작했습니다.",
    );
    if (teamName) {
      lines.push(`- 활성 Team Forge 팀: **${teamName}** (전문가 ${members.length}명)`);
    }
    if (members.length > 0) {
      lines.push(
        `- 팀 구성: ${members.map((m) => `${m.role} (${m.id})`).join(", ")}`,
      );
    }
    if (task) {
      lines.push("", "## 현재 목표", task);
    } else {
      lines.push(
        "",
        "## 시작 지침",
        "초기화 준비가 완료되었음을 짧게 한 줄로 알리고, 필요한 경우에만 현재 워크스페이스 상태를 확인한 뒤 다음 지시를 기다리세요.",
      );
    }
    if (instructions) {
      lines.push("", "## 제약 사항", instructions);
    }
    return lines.join("\n");
  }

  lines.push(
    "## Optimized Team Reset (Force Reset Handoff)",
    "- Started with a clean, zero-bloat context window (previous session history was intentionally not carried over).",
  );
  if (teamName) {
    lines.push(`- Active Team Forge team: **${teamName}** (${members.length} specialist(s))`);
  }
  if (members.length > 0) {
    lines.push(`- Roster ready: ${members.map((m) => `${m.role} (${m.id})`).join(", ")}`);
  }
  if (task) {
    lines.push("", "## Current Focus", task);
  } else {
    lines.push(
      "",
      "## Startup Directive",
      "Briefly confirm in one concise line that the fresh optimized team session is ready, and wait for the next instruction without re-running previous work.",
    );
  }
  if (instructions) {
    lines.push("", "## Constraints", instructions);
  }
  return lines.join("\n");
}

function readAgentRecordParentId(
  agent: Record<string, unknown>,
  getKnownParentId?: (agentId: string) => string | null,
): string | null {
  const labels =
    agent.labels && typeof agent.labels === "object" && !Array.isArray(agent.labels)
      ? (agent.labels as Record<string, unknown>)
      : undefined;
  const metadata =
    agent.metadata && typeof agent.metadata === "object" && !Array.isArray(agent.metadata)
      ? (agent.metadata as Record<string, unknown>)
      : undefined;
  const parentObj =
    agent.parentAgent && typeof agent.parentAgent === "object"
      ? (agent.parentAgent as Record<string, unknown>)
      : undefined;

  const direct =
    readString(labels?.["paseo.parent-agent-id"]) ??
    readString(labels?.["parentAgentId"]) ??
    readString(metadata?.["paseo.parent-agent-id"]) ??
    readString(metadata?.["parentAgentId"]) ??
    readString(agent.parentAgentId) ??
    readString(parentObj?.id);
  if (direct) return direct;

  const id = readString(agent.id);
  return id && getKnownParentId ? getKnownParentId(id) : null;
}

/**
 * Pure selector identifying non-archived team subsessions in a workspace that should be
 * archived during a Force Reset Handoff.
 * - Archives all descendants of `sourceAgentId` (direct children, grandchildren, etc.).
 * - Archives other idle/closed subsessions in the same workspace that have no pending permissions.
 * - Never archives `newAgentId`, `sourceAgentId` (handled separately), handoff orchestrators,
 *   internal helpers, or agents in other workspaces.
 */
export function selectSubsessionsToArchiveForReset(
  rawAgents: readonly Record<string, unknown>[],
  options: {
    workspaceId: string;
    workspaceDir?: string;
    sourceAgentId?: string | null;
    newAgentId?: string | null;
    getKnownParentId?: (agentId: string) => string | null;
  },
): string[] {
  const normalizedDir = options.workspaceDir ? path.resolve(options.workspaceDir) : null;
  const parentById = new Map<string, string | null>();
  const workspaceAgents: Record<string, unknown>[] = [];

  for (const agent of rawAgents) {
    const id = readString(agent.id);
    if (!id) continue;
    if (readString(agent.archivedAt)) continue;

    const agentWorkspaceId = readString(agent.workspaceId);
    const agentCwd = readString(agent.cwd);
    const matchesWorkspace =
      agentWorkspaceId === options.workspaceId ||
      (!agentWorkspaceId &&
        normalizedDir !== null &&
        agentCwd !== undefined &&
        path.resolve(agentCwd) === normalizedDir);
    if (!matchesWorkspace) continue;

    workspaceAgents.push(agent);
    parentById.set(id, readAgentRecordParentId(agent, options.getKnownParentId));
  }

  const isDescendantOfSource = (agentId: string): boolean => {
    if (!options.sourceAgentId) return false;
    const seen = new Set<string>();
    let cur = parentById.get(agentId) ?? null;
    while (cur && !seen.has(cur)) {
      if (cur === options.sourceAgentId) return true;
      seen.add(cur);
      cur = parentById.get(cur) ?? null;
    }
    return false;
  };

  const toArchive: string[] = [];

  for (const agent of workspaceAgents) {
    const id = readString(agent.id);
    if (!id) continue;
    if ((options.newAgentId && id === options.newAgentId) || id === options.sourceAgentId) continue;

    const metadata =
      agent.metadata && typeof agent.metadata === "object"
        ? (agent.metadata as Record<string, unknown>)
        : undefined;
    if (metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) continue;
    if (agent.background === true) continue;

    // Never touch handoff continuation orchestrators belonging to another chain
    if (readString(metadata?.[HANDOFF_METADATA_KEYS.fromAgentId])) continue;

    const parentId = parentById.get(id) ?? null;
    if (!parentId) continue;

    if (isDescendantOfSource(id)) {
      toArchive.push(id);
      continue;
    }

    const status = readString(agent.status) ?? "idle";
    const pendingPermissions = Array.isArray(agent.pendingPermissions)
      ? agent.pendingPermissions.length
      : 0;
    const backgroundWork = Array.isArray(agent.backgroundWork)
      ? agent.backgroundWork.length
      : 0;

    if (
      (status === "idle" || status === "closed") &&
      pendingPermissions === 0 &&
      backgroundWork === 0
    ) {
      toArchive.push(id);
    }
  }

  return toArchive;
}

async function archiveWorkspaceTeamSubsessions(options: {
  paseo: PaseoApi;
  workspaceId: string;
  workspaceDir: string;
  sourceAgentId?: string | null;
  newAgentId?: string | null;
  getKnownParentId?: (agentId: string) => string | null;
}): Promise<number> {
  const rawAgents: Record<string, unknown>[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 10; page += 1) {
    const response = await options.paseo.agents.list({
      filter: {
        includeArchived: false,
        includeBackground: false,
      },
      page: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    for (const entry of response.entries) {
      if (entry?.agent && typeof entry.agent === "object") {
        rawAgents.push(entry.agent as Record<string, unknown>);
      }
    }
    const nextCursor = response.pageInfo?.nextCursor ?? null;
    if (!nextCursor) break;
    cursor = nextCursor;
  }

  const ids = selectSubsessionsToArchiveForReset(rawAgents, {
    workspaceId: options.workspaceId,
    workspaceDir: options.workspaceDir,
    sourceAgentId: options.sourceAgentId,
    newAgentId: options.newAgentId,
    getKnownParentId: options.getKnownParentId,
  });

  let archivedCount = 0;
  for (const id of ids) {
    try {
      await options.paseo.agents.ref(id).archive();
      archivedCount += 1;
    } catch (error) {
      console.warn(`[team-forge] Failed to archive subsession ${id} during force reset:`, error);
    }
  }
  return archivedCount;
}

export function buildFallbackHandoffBriefing(options: {
  sourceTitle?: string;
  sourceAgentId: string;
  task?: string;
  transcript: string;
  teamName?: string;
  instructions?: string;
  generation: number;
}): string {
  const lines: string[] = [
    "## Task",
    readString(options.task) ??
      `Continue and complete the work handed off from orchestrator "${options.sourceTitle ?? options.sourceAgentId}".`,
    "",
    "## Context",
    `- Handed off from running orchestrator agent \`${options.sourceAgentId}\`${options.sourceTitle ? ` ("${options.sourceTitle}")` : ""} (Handoff generation #${options.generation}).`,
    ...(options.teamName ? [`- Active Team Forge team: **${options.teamName}**.`] : []),
    "- You are starting with a fresh context window. Review the state below and continue smoothly without redoing completed work.",
    "",
    "## Current state",
    options.transcript
      ? "Recent transcript from the previous orchestrator session is attached below."
      : "No recent transcript messages were available from the previous session; inspect the workspace state and git status first.",
  ];

  if (options.instructions && options.instructions.trim().length > 0) {
    lines.push("", "## Constraints", options.instructions.trim());
  }

  if (options.transcript) {
    lines.push("", "## Recent Session Transcript", options.transcript);
  }

  return lines.join("\n");
}

function buildSummarizerPrompt(options: {
  sourceTitle?: string;
  sourceAgentId: string;
  task?: string;
  transcript: string;
  teamName?: string;
  instructions?: string;
  preferredLanguage?: SupportedLocale;
}): string {
  const langInfo =
    options.preferredLanguage && options.preferredLanguage !== "en"
      ? LOCALE_BY_CODE[options.preferredLanguage]
      : undefined;
  return [
    "You are preparing a self-contained Paseo orchestrator handoff briefing for a fresh agent that starts with ZERO prior conversation history.",
    "Write concise, concrete Markdown using these sections (omit only truly empty sections):",
    "## Task",
    "## Context",
    "## Relevant files",
    "## Current state",
    "## What was tried",
    "## Decisions",
    "## Acceptance criteria",
    "## Constraints",
    "",
    "Rules:",
    "- Output ONLY the Markdown handoff briefing (no meta-commentary or outer code fences).",
    "- Preserve exact file paths, symbol names, commands, test results, and pending next steps from the transcript.",
    "- Do NOT invent facts not present in the transcript.",
    ...(langInfo
      ? [
          `- Write the briefing prose in ${langInfo.nativeName} (${langInfo.englishName}, ${langInfo.code}), preserving exact code identifiers, file paths, and shell commands verbatim.`,
        ]
      : []),
    "",
    `Source orchestrator: ${options.sourceTitle ?? options.sourceAgentId} (${options.sourceAgentId})`,
    ...(options.teamName ? [`Active Team Forge team: ${options.teamName}`] : []),
    ...(options.task?.trim() ? [`User handoff focus / task override: ${options.task.trim()}`] : []),
    ...(options.instructions?.trim()
      ? [`Team handoff instructions: ${options.instructions.trim()}`]
      : []),
    "",
    "Recent orchestrator transcript:",
    options.transcript,
  ].join("\n");
}

async function summarizeTimelineToBriefing(options: {
  paseo: PaseoApi;
  workspaceId: string;
  workspaceDir: string;
  selection: ProviderSelection;
  sourceTitle?: string;
  sourceAgentId: string;
  task?: string;
  transcript: string;
  teamName?: string;
  instructions?: string;
  preferredLanguage?: SupportedLocale;
}): Promise<string> {
  const prompt = buildSummarizerPrompt(options);
  const agent = await options.paseo.workspaces.ref(options.workspaceId).agents.create({
    config: {
      provider: `${options.selection.provider}/${options.selection.model}`,
    },
    title: "Team Forge: Handoff Summarizer",
    background: true,
    autoArchive: true,
    metadata: {
      [HANDOFF_METADATA_KEYS.internalGenerator]: true,
    },
    prompt,
  });

  try {
    const result = await agent.waitForFinish(SUMMARY_TIMEOUT_MS);
    let text = result.lastMessage?.trim() ?? "";

    if (!text) {
      const timeline = await agent.timeline.refetch({ direction: "tail", limit: 10 });
      for (let i = timeline.entries.length - 1; i >= 0; i -= 1) {
        const item = timeline.entries[i]?.item as { type?: string; text?: string } | undefined;
        if (item?.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
          text = item.text.trim();
          break;
        }
      }
    }

    if (result.status === "error") {
      throw new Error(result.error ?? "Background handoff summarizer failed.");
    }
    if (!text) {
      throw new Error("Background handoff summarizer returned an empty briefing.");
    }
    return text;
  } finally {
    await agent.archive().catch(() => {});
  }
}

/**
 * Lists non-background, non-archived orchestrator/interactive agents belonging to a workspace.
 */
export async function listWorkspaceOrchestratorAgents(
  paseo: PaseoApi,
  workspaceId: string,
  workspaceDir: string,
): Promise<WorkspaceAgentSummary[]> {
  const response = await paseo.agents.list({
    filter: {
      includeArchived: false,
      includeBackground: false,
    },
    page: { limit: 100 },
    sort: [{ key: "updated_at", direction: "desc" }],
  });

  const normalizedDir = path.resolve(workspaceDir);
  const summaries: WorkspaceAgentSummary[] = [];

  for (const entry of response.entries) {
    const agent = entry.agent as Record<string, unknown>;
    const id = readString(agent.id);
    if (!id) continue;

    const agentWorkspaceId = readString(agent.workspaceId);
    const agentCwd = readString(agent.cwd);
    const matchesWorkspace =
      agentWorkspaceId === workspaceId ||
      (!agentWorkspaceId && agentCwd !== undefined && path.resolve(agentCwd) === normalizedDir);
    if (!matchesWorkspace) continue;

    const metadata =
      agent.metadata && typeof agent.metadata === "object"
        ? (agent.metadata as Record<string, unknown>)
        : undefined;
    if (metadata?.[HANDOFF_METADATA_KEYS.internalGenerator] === true) {
      continue;
    }

    const explicitEnabled = readBoolean(metadata?.[HANDOFF_METADATA_KEYS.enabled]);
    summaries.push({
      id,
      title: readString(agent.title) ?? `Agent ${id.slice(0, 8)}`,
      provider: readString(agent.provider) ?? "unknown",
      model: readString(agent.model) ?? null,
      status: readString(agent.status) ?? "idle",
      updatedAt: readString(agent.updatedAt),
      handoffEnabled: explicitEnabled ?? null,
      handoffGeneration: readGeneration(metadata),
      handoffFromAgentId: readString(metadata?.[HANDOFF_METADATA_KEYS.fromAgentId]) ?? null,
    });
  }

  return summaries;
}

function resolveHandoffTargetSelection(options: {
  catalog: ProviderCatalog;
  explicitProvider?: string;
  explicitModel?: string;
  effectiveTeam: EffectiveTeam | null;
  sourceProvider?: string;
  sourceModel?: string | null;
}): ProviderSelection {
  const candidates: Array<{ provider?: string; model?: string }> = [
    { provider: options.explicitProvider, model: options.explicitModel },
    {
      provider: options.effectiveTeam?.handoff.defaultTargetProvider,
      model: options.effectiveTeam?.handoff.defaultTargetModel,
    },
    {
      provider: options.effectiveTeam?.orchestrator.provider,
      model: options.effectiveTeam?.orchestrator.model,
    },
    {
      provider: options.sourceProvider,
      model: options.sourceModel ?? undefined,
    },
  ];

  for (const candidate of candidates) {
    if (!candidate.provider) continue;
    const resolved = resolveValidSelection(options.catalog, candidate.provider, candidate.model);
    if (resolved) return resolved;
  }

  const fallback = resolveValidSelection(options.catalog);
  if (!fallback) {
    throw new Error("No available Paseo providers/models found on this host for orchestrator handoff.");
  }
  return fallback;
}

export interface ExecuteHandoffOptions {
  paseo: PaseoApi;
  workspaceId: string;
  workspaceDir: string;
  sourceAgentId?: string | null;
  effectiveTeam: EffectiveTeam | null;
  task?: string;
  provider?: string;
  model?: string;
  briefingMode?: "auto" | "manual" | "reset";
  customBriefing?: string;
  archiveSource?: boolean;
  archiveSubsessions?: boolean;
  preferredLanguage?: SupportedLocale;
  getKnownParentId?: (agentId: string) => string | null;
}

export interface ExecuteHandoffResult {
  newAgentId: string;
  sourceAgentId: string | null;
  title: string;
  provider: string;
  model: string;
  briefing: string;
  generation: number;
  usedFallbackSummary: boolean;
  briefingMode: "auto" | "manual" | "reset";
  archivedSource: boolean;
  archivedSubsessionsCount: number;
}

/**
 * Executes a live Orchestrator Handoff (or lightweight Force Reset Handoff)
 * to a fresh interactive Paseo agent in the same workspace.
 */
export async function executeOrchestratorHandoff(
  options: ExecuteHandoffOptions,
): Promise<ExecuteHandoffResult> {
  const mode = options.briefingMode ?? "auto";
  const sourceAgentId = readString(options.sourceAgentId) ?? null;

  if (!sourceAgentId && mode !== "reset") {
    throw new Error("A source orchestrator agent is required for auto or manual handoff.");
  }

  const sourceHandle = sourceAgentId ? options.paseo.agents.ref(sourceAgentId) : null;
  const sourceSnapshot = sourceHandle
    ? ((sourceHandle.current() ?? (await sourceHandle.refresh().catch(() => null))) as
        | Record<string, unknown>
        | null)
    : null;

  const sourceTitle = readString(sourceSnapshot?.title);
  const sourceProvider = readString(sourceSnapshot?.provider);
  const sourceModel = readString(sourceSnapshot?.model) ?? null;
  const sourceMetadata =
    sourceSnapshot?.metadata && typeof sourceSnapshot.metadata === "object"
      ? (sourceSnapshot.metadata as Record<string, unknown>)
      : undefined;

  const catalog = await fetchProviderCatalog(options.paseo, options.workspaceDir);
  const selection = resolveHandoffTargetSelection({
    catalog,
    explicitProvider: options.provider,
    explicitModel: options.model,
    effectiveTeam: options.effectiveTeam,
    sourceProvider,
    sourceModel,
  });

  const preserveTeamRoster = options.effectiveTeam?.handoff.preserveTeamRoster ?? true;
  const { metadata, generation } = buildHandoffAgentMetadata({
    sourceAgentId,
    previousMetadata: sourceMetadata,
    teamId: options.effectiveTeam?.globalTeamId,
    teamName: options.effectiveTeam?.globalTeamName,
    preserveTeamRoster,
    handoffEnabled:
      mode === "reset"
        ? resolveHandoffEnabledForAgent(sourceMetadata, options.effectiveTeam)
        : true,
  });

  const title = buildHandoffTitle(
    sourceTitle,
    options.task,
    generation,
    mode,
    options.effectiveTeam?.globalTeamName,
  );
  let briefing = "";
  let usedFallbackSummary = false;

  if (mode === "reset") {
    briefing = buildResetHandoffBriefing({
      effectiveTeam: options.effectiveTeam,
      task: options.task,
      instructions: options.effectiveTeam?.handoff.instructions,
      preferredLanguage: options.preferredLanguage,
    });
  } else if (mode === "manual" && readString(options.customBriefing)) {
    briefing = options.customBriefing!.trim();
  } else {
    let transcript = "";
    try {
      const timeline = await sourceHandle!.timeline.refetch({ direction: "tail", limit: 40 });
      transcript = formatTimelineForHandoff(
        timeline.entries as unknown as { item?: Record<string, unknown> }[],
      );
    } catch {
      transcript = "";
    }

    if (transcript.length > 0) {
      try {
        briefing = await summarizeTimelineToBriefing({
          paseo: options.paseo,
          workspaceId: options.workspaceId,
          workspaceDir: options.workspaceDir,
          selection,
          sourceTitle,
          sourceAgentId: sourceAgentId!,
          task: options.task,
          transcript,
          teamName: options.effectiveTeam?.globalTeamName,
          instructions: options.effectiveTeam?.handoff.instructions,
          preferredLanguage: options.preferredLanguage,
        });
      } catch (error) {
        console.warn("[team-forge] Handoff summarizer failed; using structured fallback:", error);
        usedFallbackSummary = true;
        briefing = buildFallbackHandoffBriefing({
          sourceTitle,
          sourceAgentId: sourceAgentId!,
          task: options.task,
          transcript,
          teamName: options.effectiveTeam?.globalTeamName,
          instructions: options.effectiveTeam?.handoff.instructions,
          generation,
        });
      }
    } else {
      usedFallbackSummary = true;
      briefing = buildFallbackHandoffBriefing({
        sourceTitle,
        sourceAgentId: sourceAgentId!,
        task: options.task,
        transcript: "",
        teamName: options.effectiveTeam?.globalTeamName,
        instructions: options.effectiveTeam?.handoff.instructions,
        generation,
      });
    }
  }

  const shouldArchiveSource = options.archiveSource ?? mode === "reset";
  const shouldArchiveSubsessions = options.archiveSubsessions ?? mode === "reset";

  let archivedSource = false;
  let archivedSubsessionsCount = 0;

  const archivePreviousSessions = async (excludeAgentId?: string | null) => {
    // Archive child/stale subsessions before archiving the parent source agent so
    // Paseo's parent-cascade shutdown never races with individual subsession archives.
    if (shouldArchiveSubsessions) {
      archivedSubsessionsCount = await archiveWorkspaceTeamSubsessions({
        paseo: options.paseo,
        workspaceId: options.workspaceId,
        workspaceDir: options.workspaceDir,
        sourceAgentId,
        newAgentId: excludeAgentId ?? null,
        getKnownParentId: options.getKnownParentId,
      }).catch((error) => {
        console.warn("[team-forge] Failed to archive team subsessions during force reset:", error);
        return 0;
      });
    }

    if (shouldArchiveSource && sourceHandle) {
      try {
        await sourceHandle.archive();
        archivedSource = true;
      } catch (error) {
        console.warn("[team-forge] Failed to archive source agent after handoff:", error);
      }
    }
  };

  // For Force Reset Handoff, archive previous team sessions BEFORE spawning the fresh
  // root orchestrator so old RPC processes shut down cleanly first and Paseo's archive
  // cascade can never terminate the newly created agent.
  if (mode === "reset") {
    await archivePreviousSessions(null);
  }

  // Create the fresh orchestrator as an independent root agent (no `parent` link).
  // Handoff lineage is preserved via `metadata["teamForge.handoff.fromAgentId"]`, avoiding
  // Paseo's parent-archive cascade that otherwise kills a newly spawned handoff process.
  const workspaceHandle = options.paseo.workspaces.ref(options.workspaceId);
  const newAgent = await workspaceHandle.agents.create({
    title,
    config: {
      provider: `${selection.provider}/${selection.model}`,
    },
    prompt: briefing,
    metadata,
  });

  if (mode !== "reset") {
    await archivePreviousSessions(newAgent.id);
  }

  return {
    newAgentId: newAgent.id,
    sourceAgentId,
    title,
    provider: selection.provider,
    model: selection.model,
    briefing,
    generation,
    usedFallbackSummary,
    briefingMode: mode,
    archivedSource,
    archivedSubsessionsCount,
  };
}

const HandoffToolParamsSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .describe("Short title describing the task being handed off to the fresh orchestrator."),
  briefing: z
    .string()
    .trim()
    .min(20)
    .describe(
      "Self-contained Markdown handoff briefing (Task, Context, Relevant files, Current state, What was tried, Decisions, Acceptance criteria, Constraints).",
    ),
  provider: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional target Paseo provider ID. Omit to use the configured handoff/team default."),
  model: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional target Paseo model ID for the selected provider."),
});

/**
 * Creates the optional `team_forge_handoff` Paseo agent tool injected into
 * interactive orchestrator sessions when Orchestrator Handoff is enabled.
 */
export function createHandoffAgentTool(options: {
  effectiveTeam: EffectiveTeam | null;
  sourceMetadata?: Record<string, unknown>;
  onHandoffComplete?: (result: {
    workspaceId: string;
    sourceAgentId: string;
    newAgentId: string;
    title: string;
    provider: string;
    model: string;
    generation: number;
    teamId?: string | null;
    teamName?: string | null;
  }) => void;
}) {
  return defineAgentTool({
    name: "team_forge_handoff",
    title: "Team Forge Orchestrator Handoff",
    description:
      "Hand off this running orchestrator session to a fresh Paseo agent in the same workspace with a self-contained briefing. Does not wait for the new agent to finish.",
    input: HandoffToolParamsSchema,
    async execute(args, context) {
      const workspaceId = context.agent.workspaceId;
      if (!workspaceId) {
        return {
          content: [
            {
              type: "text",
              text: "Cannot perform Team Forge orchestrator handoff because this agent is not attached to a Paseo workspace.",
            },
          ],
          isError: true,
        };
      }

      const sourceHandle = context.paseo.agents.ref(context.agent.id);
      const sourceSnapshot = (sourceHandle.current() ??
        (await sourceHandle.refresh().catch(() => null))) as
        | { model?: string | null; metadata?: Record<string, unknown> }
        | null;
      const effectiveSourceMetadata =
        sourceSnapshot?.metadata && typeof sourceSnapshot.metadata === "object"
          ? sourceSnapshot.metadata
          : options.sourceMetadata;
      const catalog = await fetchProviderCatalog(context.paseo, context.agent.cwd);
      const selection = resolveHandoffTargetSelection({
        catalog,
        explicitProvider: args.provider,
        explicitModel: args.model,
        effectiveTeam: options.effectiveTeam,
        sourceProvider: context.agent.provider,
        sourceModel: sourceSnapshot?.model ?? null,
      });

      const preserveTeamRoster = options.effectiveTeam?.handoff.preserveTeamRoster ?? true;
      const { metadata, generation } = buildHandoffAgentMetadata({
        sourceAgentId: context.agent.id,
        previousMetadata: effectiveSourceMetadata,
        teamId: options.effectiveTeam?.globalTeamId,
        teamName: options.effectiveTeam?.globalTeamName,
        preserveTeamRoster,
      });

      const title = buildHandoffTitle(args.title, args.title, generation);
      const newAgent = await context.paseo.workspaces.ref(workspaceId).agents.create({
        title,
        config: {
          provider: `${selection.provider}/${selection.model}`,
        },
        prompt: args.briefing,
        metadata,
      });

      options.onHandoffComplete?.({
        workspaceId,
        sourceAgentId: context.agent.id,
        newAgentId: newAgent.id,
        title,
        provider: selection.provider,
        model: selection.model,
        generation,
        teamId: options.effectiveTeam?.globalTeamId ?? null,
        teamName: options.effectiveTeam?.globalTeamName ?? null,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "handed_off",
                newAgentId: newAgent.id,
                sourceAgentId: context.agent.id,
                title,
                provider: selection.provider,
                model: selection.model,
                generation,
                preserveTeamRoster,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  });
}
