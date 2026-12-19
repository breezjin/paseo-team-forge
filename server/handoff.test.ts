import { describe, expect, it } from "vitest";
import { handoffOrchestratorRpc, listWorkspaceAgentsRpc } from "../shared/rpc";
import type { GlobalTeam, ProjectOverlay } from "../shared/schema";
import {
  buildFallbackHandoffBriefing,
  buildHandoffAgentMetadata,
  buildHandoffTitle,
  buildResetHandoffBriefing,
  createHandoffAgentTool,
  executeOrchestratorHandoff,
  formatTimelineForHandoff,
  HANDOFF_METADATA_KEYS,
  resolveHandoffEnabledForAgent,
  selectSubsessionsToArchiveForReset,
} from "./handoff";
import { mergeTeam } from "./merger";
import { buildHandoffProtocolMarkdown, buildOrchestratorPrompt } from "./prompt-builder";

const BASE_TEAM: GlobalTeam = {
  id: "core-engineering",
  name: "Core Engineering",
  orchestrator: {
    provider: "claude",
    model: "claude-sonnet-5-5",
    basePrompt: "Coordinate the roster.",
  },
  members: [
    {
      id: "engineer",
      role: "Engineer",
      provider: "codex",
      model: "gpt-6-sol",
      prompt: "Write clean code.",
    },
  ],
};

describe("Orchestrator Handoff configuration & merging", () => {
  it("defaults handoff to disabled (opt-in) when not configured", () => {
    const effective = mergeTeam(BASE_TEAM, null);
    expect(effective.handoff).toEqual({
      enabled: false,
      preserveTeamRoster: true,
      source: "default",
    });

    const prompt = buildOrchestratorPrompt(effective);
    expect(prompt).not.toContain("Orchestrator Handoff Protocol");
    expect(prompt).not.toContain("team_forge_handoff");
  });

  it("inherits global handoff config and injects handoff protocol when enabled", () => {
    const teamWithHandoff: GlobalTeam = {
      ...BASE_TEAM,
      orchestrator: {
        ...BASE_TEAM.orchestrator,
        handoff: {
          enabled: true,
          preserveTeamRoster: true,
          defaultTargetProvider: "codex",
          defaultTargetModel: "gpt-6-sol",
          instructions: "Include test results and pending PR checks.",
        },
      },
    };

    const effective = mergeTeam(teamWithHandoff, null);
    expect(effective.handoff).toEqual({
      enabled: true,
      preserveTeamRoster: true,
      defaultTargetProvider: "codex",
      defaultTargetModel: "gpt-6-sol",
      instructions: "Include test results and pending PR checks.",
      source: "global",
    });

    const prompt = buildOrchestratorPrompt(effective);
    expect(prompt).toContain("## Orchestrator Handoff Protocol (Optional — Enabled)");
    expect(prompt).toContain("team_forge_handoff");
    expect(prompt).toContain("`codex/gpt-6-sol`");
    expect(prompt).toContain("Include test results and pending PR checks.");
  });

  it("allows workspace overlay to override global handoff enablement and target", () => {
    const teamWithHandoff: GlobalTeam = {
      ...BASE_TEAM,
      orchestrator: {
        ...BASE_TEAM.orchestrator,
        handoff: {
          enabled: true,
          preserveTeamRoster: true,
        },
      },
    };

    const disableOverlay: ProjectOverlay = {
      extends: "core-engineering",
      handoff: {
        enabled: false,
      },
    };
    const disabled = mergeTeam(teamWithHandoff, disableOverlay);
    expect(disabled.handoff.enabled).toBe(false);
    expect(disabled.handoff.source).toBe("override");
    expect(buildOrchestratorPrompt(disabled)).not.toContain("team_forge_handoff");

    const enableOverlay: ProjectOverlay = {
      extends: "core-engineering",
      handoff: {
        enabled: true,
        preserveTeamRoster: false,
        defaultTargetProvider: "claude",
        defaultTargetModel: "claude-opus-5-5",
      },
    };
    const enabled = mergeTeam(BASE_TEAM, enableOverlay);
    expect(enabled.handoff).toEqual({
      enabled: true,
      preserveTeamRoster: false,
      defaultTargetProvider: "claude",
      defaultTargetModel: "claude-opus-5-5",
      source: "override",
    });
  });
});

describe("Orchestrator Handoff runtime helpers", () => {
  it("resolves per-agent metadata override ahead of effective team config", () => {
    const teamEnabled = mergeTeam(BASE_TEAM, {
      extends: "core-engineering",
      handoff: { enabled: true },
    });
    const teamDisabled = mergeTeam(BASE_TEAM, null);

    expect(resolveHandoffEnabledForAgent(undefined, null)).toBe(false);
    expect(resolveHandoffEnabledForAgent(undefined, teamDisabled)).toBe(false);
    expect(resolveHandoffEnabledForAgent(undefined, teamEnabled)).toBe(true);
    expect(
      resolveHandoffEnabledForAgent({ [HANDOFF_METADATA_KEYS.enabled]: true }, teamDisabled),
    ).toBe(true);
    expect(
      resolveHandoffEnabledForAgent({ [HANDOFF_METADATA_KEYS.enabled]: false }, teamEnabled),
    ).toBe(false);
  });

  it("formats handoff titles without stacking repeated prefixes", () => {
    expect(buildHandoffTitle("Refactor auth", undefined, 2)).toBe("[Handoff] Refactor auth");
    expect(buildHandoffTitle("[Handoff] Refactor auth", undefined, 3)).toBe(
      "[Handoff #3] Refactor auth",
    );
    expect(buildHandoffTitle("[Handoff #3] Refactor auth", "Ship tests", 4)).toBe(
      "[Handoff #4] Ship tests",
    );
  });

  it("builds handoff metadata with incremented generation and optional roster suppression", () => {
    const first = buildHandoffAgentMetadata({
      sourceAgentId: "agent-1",
      previousMetadata: {},
      teamId: "core-engineering",
      teamName: "Core Engineering",
      preserveTeamRoster: true,
    });
    expect(first.generation).toBe(2);
    expect(first.metadata[HANDOFF_METADATA_KEYS.fromAgentId]).toBe("agent-1");
    expect(first.metadata[HANDOFF_METADATA_KEYS.enabled]).toBe(true);
    expect(first.metadata[HANDOFF_METADATA_KEYS.disablePromptInjection]).toBeUndefined();

    const second = buildHandoffAgentMetadata({
      sourceAgentId: "agent-2",
      previousMetadata: first.metadata,
      preserveTeamRoster: false,
    });
    expect(second.generation).toBe(3);
    expect(second.metadata[HANDOFF_METADATA_KEYS.disablePromptInjection]).toBe(true);
  });

  it("formats timeline entries and generates a structured fallback briefing", () => {
    const transcript = formatTimelineForHandoff([
      { item: { type: "user_message", text: "Fix the failing merge test" } },
      { item: { type: "tool_call", name: "bash", status: "completed", summary: "vitest run" } },
      { item: { type: "assistant_message", text: "Found a bug in server/merger.ts:42" } },
    ]);

    expect(transcript).toContain("### User");
    expect(transcript).toContain("Fix the failing merge test");
    expect(transcript).toContain("[Tool `bash` (completed)] vitest run");
    expect(transcript).toContain("server/merger.ts:42");

    const briefing = buildFallbackHandoffBriefing({
      sourceTitle: "Auth fix",
      sourceAgentId: "agent-42",
      task: "Finish the remaining unit tests",
      transcript,
      teamName: "Core Engineering",
      instructions: "Keep changes minimal.",
      generation: 2,
    });

    expect(briefing).toContain("## Task");
    expect(briefing).toContain("Finish the remaining unit tests");
    expect(briefing).toContain("## Context");
    expect(briefing).toContain("Core Engineering");
    expect(briefing).toContain("## Constraints");
    expect(briefing).toContain("Keep changes minimal.");
    expect(briefing).toContain("## Recent Session Transcript");
  });

  it("renders standalone handoff protocol markdown cleanly", () => {
    const md = buildHandoffProtocolMarkdown(
      { preserveTeamRoster: true },
      { provider: "claude", model: "claude-sonnet-5-5" },
    );
    expect(md).toContain("team_forge_handoff");
    expect(md).toContain("`claude/claude-sonnet-5-5`");
  });

  it("uses valid lowercase Paseo RPC method names", () => {
    const pattern = /^[a-z][a-z0-9._-]*$/;
    expect(pattern.test(listWorkspaceAgentsRpc.name)).toBe(true);
    expect(pattern.test(handoffOrchestratorRpc.name)).toBe(true);
  });

  it("formats Force Reset Handoff titles and minimal initialization briefings without transcript bloat", () => {
    expect(buildHandoffTitle("[Handoff #3] Auth flow", undefined, 4, "reset")).toBe(
      "[Fresh #4] Auth flow",
    );
    expect(buildHandoffTitle(undefined, undefined, 1, "reset", "Core Engineering")).toBe(
      "[Fresh] Core Engineering",
    );
    expect(buildHandoffTitle("[Fresh #2] Auth flow", "Polish UI", 3, "reset")).toBe(
      "[Fresh #3] Polish UI",
    );

    const effective = mergeTeam(BASE_TEAM, null);
    const koBriefing = buildResetHandoffBriefing({
      effectiveTeam: effective,
      preferredLanguage: "ko",
      task: "대시보드 최적화",
      instructions: "불필요한 로그를 남기지 마세요.",
    });
    expect(koBriefing).toContain("기본 초기화 최적화 세션");
    expect(koBriefing).toContain("Core Engineering");
    expect(koBriefing).toContain("대시보드 최적화");
    expect(koBriefing).toContain("불필요한 로그를 남기지 마세요.");
    expect(koBriefing).not.toContain("Recent Session Transcript");

    const enBriefing = buildResetHandoffBriefing({
      effectiveTeam: effective,
      preferredLanguage: "en",
    });
    expect(enBriefing).toContain("Optimized Team Reset");
    expect(enBriefing).toContain("Core Engineering");
    expect(enBriefing).toContain("Startup Directive");
  });

  it("selects only safe workspace team subsessions to archive during Force Reset Handoff", () => {
    const rawAgents = [
      // Source orchestrator & new orchestrator (never selected here)
      { id: "orch-old", workspaceId: "ws-1", status: "running" },
      { id: "orch-new", workspaceId: "ws-1", status: "initializing" },
      // Direct child & grandchild of source orchestrator -> MUST archive
      {
        id: "sub-child-1",
        workspaceId: "ws-1",
        status: "idle",
        labels: { "paseo.parent-agent-id": "orch-old" },
      },
      {
        id: "sub-grandchild",
        workspaceId: "ws-1",
        status: "running",
        labels: { "paseo.parent-agent-id": "sub-child-1" },
      },
      // Idle stale subsession under another root in same workspace -> archive
      {
        id: "sub-stale-idle",
        workspaceId: "ws-1",
        status: "idle",
        labels: { "paseo.parent-agent-id": "orch-other" },
      },
      // Running subsession under another root in same workspace -> KEEP (don't disrupt unrelated active run)
      {
        id: "sub-other-running",
        workspaceId: "ws-1",
        status: "running",
        labels: { "paseo.parent-agent-id": "orch-other" },
      },
      // Subsession with pending permission -> KEEP
      {
        id: "sub-pending-perm",
        workspaceId: "ws-1",
        status: "idle",
        labels: { "paseo.parent-agent-id": "orch-other" },
        pendingPermissions: [{ id: "p1" }],
      },
      // Handoff continuation orchestrator -> KEEP
      {
        id: "orch-handoff",
        workspaceId: "ws-1",
        status: "idle",
        labels: { "paseo.parent-agent-id": "orch-old" },
        metadata: { [HANDOFF_METADATA_KEYS.fromAgentId]: "orch-old" },
      },
      // Different workspace -> KEEP
      {
        id: "sub-other-ws",
        workspaceId: "ws-2",
        status: "idle",
        labels: { "paseo.parent-agent-id": "orch-2" },
      },
      // Already archived -> SKIP
      {
        id: "sub-archived",
        workspaceId: "ws-1",
        status: "closed",
        archivedAt: "2026-04-01T00:00:00.000Z",
        labels: { "paseo.parent-agent-id": "orch-old" },
      },
    ];

    const selected = selectSubsessionsToArchiveForReset(rawAgents, {
      workspaceId: "ws-1",
      sourceAgentId: "orch-old",
      newAgentId: "orch-new",
    });

    expect(selected.sort()).toEqual(["sub-child-1", "sub-grandchild", "sub-stale-idle"]);
  });

  it("archives old team sessions BEFORE spawning a root orchestrator without parent linkage in reset mode", async () => {
    const events: string[] = [];
    let createPayload: Record<string, unknown> | undefined;

    const providerSnapshot = {
      providers: [
        {
          id: "pi",
          label: "Pi",
          available: true,
          models: [{ id: "gemini-3-pro", label: "Gemini 3 Pro" }],
        },
      ],
    };

    const fakePaseo = {
      providers: {
        waitForReady: async () => providerSnapshot,
        snapshot: async () => providerSnapshot,
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "orch-old",
                workspaceId: "ws-1",
                title: "Old Session",
                provider: "pi",
                model: "gemini-3-pro",
                status: "idle",
              },
            },
            {
              agent: {
                id: "sub-1",
                workspaceId: "ws-1",
                title: "[Engineer] Task",
                provider: "pi",
                model: "gemini-3-pro",
                status: "idle",
                labels: { "paseo.parent-agent-id": "orch-old" },
              },
            },
          ],
          pageInfo: { nextCursor: null },
        }),
        ref: (id: string) => ({
          id,
          current: () =>
            id === "orch-old"
              ? {
                  id: "orch-old",
                  title: "Old Session",
                  provider: "pi",
                  model: "gemini-3-pro",
                  metadata: {},
                }
              : null,
          refresh: async () => null,
          archive: async () => {
            events.push(`archive:${id}`);
            return { archivedAt: "2026-12-14T00:00:00.000Z" };
          },
          timeline: { refetch: async () => ({ entries: [] }) },
        }),
      },
      workspaces: {
        ref: () => ({
          agents: {
            create: async (opts: Record<string, unknown>) => {
              events.push("create:new");
              createPayload = opts;
              return { id: "orch-fresh" };
            },
          },
        }),
      },
    };

    const result = await executeOrchestratorHandoff({
      paseo: fakePaseo as unknown as Parameters<typeof executeOrchestratorHandoff>[0]["paseo"],
      workspaceId: "ws-1",
      workspaceDir: "/tmp/ws-1",
      sourceAgentId: "orch-old",
      effectiveTeam: null,
      briefingMode: "reset",
      archiveSource: true,
      archiveSubsessions: true,
      preferredLanguage: "ko",
    });

    expect(result.newAgentId).toBe("orch-fresh");
    expect(result.archivedSource).toBe(true);
    expect(result.archivedSubsessionsCount).toBe(1);
    // Must archive child subsession -> archive old source -> ONLY THEN create fresh root agent
    expect(events).toEqual(["archive:sub-1", "archive:orch-old", "create:new"]);
    // Fresh orchestrator must NOT be linked via Paseo's `parent` (which triggers archive cascade)
    expect(createPayload?.parent).toBeUndefined();
    expect(
      (createPayload?.metadata as Record<string, unknown>)?.[HANDOFF_METADATA_KEYS.fromAgentId],
    ).toBe("orch-old");
  });

  it("createHandoffAgentTool refreshes missing source snapshot and preserves latest generation metadata", async () => {
    let createdPayload: Record<string, unknown> | undefined;
    let refreshed = false;

    const tool = createHandoffAgentTool({
      effectiveTeam: null,
      sourceMetadata: { [HANDOFF_METADATA_KEYS.generation]: 1 },
    });

    const providerSnapshot = {
      providers: [
        {
          id: "claude",
          label: "Claude",
          available: true,
          models: [{ id: "claude-opus-4-6", label: "Opus 4.6", isDefault: false }],
        },
      ],
    };

    const fakeContext = {
      agent: {
        id: "orch-gen3",
        workspaceId: "ws-tool",
        cwd: "/tmp/ws-tool",
        provider: "claude",
      },
      paseo: {
        providers: {
          waitForReady: async () => providerSnapshot,
          snapshot: async () => providerSnapshot,
        },
        agents: {
          ref: () => ({
            current: () => null,
            refresh: async () => {
              refreshed = true;
              return {
                id: "orch-gen3",
                provider: "claude",
                model: "claude-opus-4-6",
                metadata: { [HANDOFF_METADATA_KEYS.generation]: 3 },
              };
            },
          }),
        },
        workspaces: {
          ref: () => ({
            agents: {
              create: async (opts: Record<string, unknown>) => {
                createdPayload = opts;
                return { id: "orch-gen4" };
              },
            },
          }),
        },
      },
    };

    const result = (await tool.execute(
      {
        title: "Continue auth migration",
        briefing:
          "## Task\nFinish migrating auth middleware and run integration tests on the new session store.",
      },
      fakeContext as unknown as Parameters<typeof tool.execute>[1],
    )) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(refreshed).toBe(true);
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    expect(parsed.newAgentId).toBe("orch-gen4");
    expect(parsed.model).toBe("claude-opus-4-6");
    expect(parsed.generation).toBe(4);
    expect(
      (createdPayload?.metadata as Record<string, unknown> | undefined)?.[
        HANDOFF_METADATA_KEYS.generation
      ],
    ).toBe(4);
  });
});
