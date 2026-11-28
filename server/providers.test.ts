import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { GlobalTeam } from "../shared/schema";
import {
  buildDefaultGlobalTeamFromCatalog,
  resolveValidSelection,
  type ProviderCatalog,
} from "./providers";
import {
  extractJsonFromText,
  sanitizeGeneratedGlobalTeam,
  sanitizeGeneratedOverlay,
} from "./team-generator";

const MOCK_CATALOG: ProviderCatalog = {
  providers: [
    {
      provider: "claude",
      label: "Claude",
      status: "ready",
      enabled: true,
      models: [
        { id: "claude-sonnet-4-6", label: "Sonnet 4.6", isDefault: true },
        { id: "claude-opus-4-6", label: "Opus 4.6", isDefault: false },
      ],
    },
    {
      provider: "codex",
      label: "Codex",
      status: "ready",
      enabled: true,
      models: [
        { id: "gpt-6.2-sol", label: "gpt-6.2-sol", isDefault: true },
        { id: "gpt-5.4", label: "gpt-5.4", isDefault: false },
      ],
    },
  ],
  defaultSelection: {
    provider: "claude",
    model: "claude-sonnet-4-6",
  },
};

describe("providers catalog helpers", () => {
  it("resolves exact Paseo provider/model and maps legacy aliases", () => {
    assert.deepEqual(resolveValidSelection(MOCK_CATALOG, "codex", "gpt-5.4"), {
      provider: "codex",
      model: "gpt-5.4",
    });

    assert.deepEqual(resolveValidSelection(MOCK_CATALOG, "anthropic", "claude-opus-4-6"), {
      provider: "claude",
      model: "claude-opus-4-6",
    });

    assert.deepEqual(resolveValidSelection(MOCK_CATALOG, "openai", "unknown-model"), {
      provider: "codex",
      model: "gpt-6.2-sol",
    });

    assert.deepEqual(resolveValidSelection(MOCK_CATALOG, "nonexistent", "foo"), {
      provider: "claude",
      model: "claude-sonnet-4-6",
    });
  });

  it("builds default global team using live Paseo providers", () => {
    const team = buildDefaultGlobalTeamFromCatalog(MOCK_CATALOG);
    assert.equal(team.id, "core-engineering");
    assert.equal(team.orchestrator.provider, "claude");
    assert.equal(team.orchestrator.model, "claude-sonnet-4-6");
    assert.equal(team.members[0].provider, "claude");
    assert.equal(team.members[0].model, "claude-opus-4-6");
    assert.equal(team.members[1].provider, "codex");
    assert.equal(team.members[1].model, "gpt-6.2-sol");
  });
});

describe("team-generator extraction & sanitization", () => {
  it("extracts JSON from raw text, fenced code blocks, and prose-wrapped text", () => {
    assert.deepEqual(extractJsonFromText('{"a": 1}'), { a: 1 });
    assert.deepEqual(extractJsonFromText("Here is the team:\n```json\n{\"a\": 2}\n```"), {
      a: 2,
    });
    assert.deepEqual(extractJsonFromText('Sure! {"a": 3} Hope that helps.'), { a: 3 });
    assert.throws(() => extractJsonFromText("no json here"));
  });

  it("sanitizes generated GlobalTeam, clamping models to Paseo catalog and deduplicating IDs", () => {
    const raw = {
      summary: "모바일 앱 팀 구성 완료",
      team: {
        id: "Mobile App Team!!",
        name: "Mobile App Team",
        orchestrator: {
          provider: "anthropic",
          model: "claude-opus-4-6",
          basePrompt: "Coordinate mobile app work.",
        },
        members: [
          {
            id: "dev",
            role: "React Native Dev",
            provider: "openai",
            model: "gpt-5.4",
            prompt: "Build RN UI",
          },
          {
            id: "dev",
            role: "Backend Dev",
            provider: "unknown-provider",
            model: "unknown-model",
            prompt: "Build API",
          },
        ],
      },
    };

    const { team, summary } = sanitizeGeneratedGlobalTeam(raw, MOCK_CATALOG);
    assert.equal(summary, "모바일 앱 팀 구성 완료");
    assert.equal(team.id, "mobile-app-team");
    assert.equal(team.orchestrator.provider, "claude");
    assert.equal(team.orchestrator.model, "claude-opus-4-6");
    assert.deepEqual(
      team.members.map((m) => [m.id, m.provider, m.model]),
      [
        ["dev", "codex", "gpt-5.4"],
        ["dev-2", "claude", "claude-sonnet-4-6"],
      ],
    );
  });

  it("sanitizes generated ProjectOverlay against existing GlobalTeam and Paseo catalog", () => {
    const baseTeam: GlobalTeam = buildDefaultGlobalTeamFromCatalog(MOCK_CATALOG);

    const rawOverlay = {
      summary: "결제 도메인 오버레이 생성",
      overlay: {
        extends: "does-not-exist",
        domainContext: {
          summary: "Payments microservice",
          files: ["AGENTS.md"],
          rules: ["Always validate idempotency keys"],
        },
        excludeMembers: ["reviewer", "ghost-member"],
        overrideMembers: {
          engineer: {
            provider: "anthropic",
            model: "claude-opus-4-6",
            appendPrompt: "Focus on ledger invariants.",
          },
          "ghost-member": {
            role: "Should be dropped",
          },
        },
        addMembers: [
          {
            id: "architect", // collides with active base member -> should be renamed
            role: "Payments Architect",
            provider: "openai",
            model: "gpt-5.4",
            prompt: "Verify settlement flows",
          },
        ],
      },
    };

    const { overlay, summary } = sanitizeGeneratedOverlay(rawOverlay, MOCK_CATALOG, {
      globalTeams: [baseTeam],
      fallbackExtends: "core-engineering",
    });

    assert.equal(summary, "결제 도메인 오버레이 생성");
    assert.equal(overlay.extends, "core-engineering");
    assert.deepEqual(overlay.excludeMembers, ["reviewer"]);
    assert.deepEqual(Object.keys(overlay.overrideMembers ?? {}), ["engineer"]);
    assert.equal(overlay.overrideMembers?.engineer.provider, "claude");
    assert.equal(overlay.overrideMembers?.engineer.model, "claude-opus-4-6");
    assert.equal(overlay.addMembers?.[0].id, "architect-2");
    assert.equal(overlay.addMembers?.[0].provider, "codex");
    assert.equal(overlay.addMembers?.[0].model, "gpt-5.4");
  });
});
