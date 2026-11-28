import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import type { EffectiveTeam } from "../shared/schema";
import {
  buildHandoffProtocolMarkdown,
  buildOrchestratorPrompt,
  readDomainContextFiles,
} from "./prompt-builder";

const sampleTeam: EffectiveTeam = {
  globalTeamId: "core-engineering",
  globalTeamName: "Core Engineering",
  orchestrator: {
    provider: "claude",
    model: "claude-opus-4-6",
    basePrompt: "Coordinate specialists clearly.",
  },
  handoff: {
    enabled: true,
    preserveTeamRoster: true,
    defaultTargetProvider: "codex",
    defaultTargetModel: "gpt-5.4",
    instructions: "Always include git status and failing tests.",
    source: "override",
  },
  domainContext: {
    summary: "Multilingual plugin workspace.",
    files: ["AGENTS.md"],
    rules: ["Keep tests fast"],
    loadedFiles: [{ path: "AGENTS.md", content: "# Agent Guide\n\nFollow conventions." }],
  },
  members: [
    {
      id: "architect",
      role: "Architect",
      provider: "claude",
      model: "claude-opus-4-6",
      prompt: "Design clean APIs.",
      source: "global",
    },
  ],
  excludedMemberIds: [],
  warnings: [],
};

describe("server/prompt-builder", () => {
  it("renders Inheritance Chain metadata only when inheritanceChain has multiple teams", () => {
    const rootPrompt = buildOrchestratorPrompt(sampleTeam);
    assert.ok(!rootPrompt.includes("Inheritance Chain"));

    const subTeamPrompt = buildOrchestratorPrompt({
      ...sampleTeam,
      globalTeamId: "checkout-pod",
      globalTeamName: "Checkout Pod",
      inheritanceChain: ["core-engineering", "web-platform", "checkout-pod"],
    });
    assert.ok(
      subTeamPrompt.includes(
        "- **Inheritance Chain:** `core-engineering` -> `web-platform` -> `checkout-pod`",
      ),
    );
  });

  it("omits Language Preference section for English or unspecified language", () => {
    const defaultPrompt = buildOrchestratorPrompt(sampleTeam);
    assert.ok(!defaultPrompt.includes("## Language Preference"));

    const enPrompt = buildOrchestratorPrompt(sampleTeam, { preferredLanguage: "en" });
    assert.ok(!enPrompt.includes("## Language Preference"));
  });

  it("appends Language Preference guidance for non-English locales", () => {
    const koPrompt = buildOrchestratorPrompt(sampleTeam, { preferredLanguage: "ko" });
    assert.ok(koPrompt.includes("## Language Preference"));
    assert.ok(koPrompt.includes("한국어 (Korean, `ko`)"));

    const zhPrompt = buildOrchestratorPrompt(sampleTeam, { preferredLanguage: "zh-CN" });
    assert.ok(zhPrompt.includes("简体中文 (Simplified Chinese, `zh-CN`)"));

    const arPrompt = buildOrchestratorPrompt(sampleTeam, { preferredLanguage: "ar" });
    assert.ok(arPrompt.includes("العربية (Arabic, `ar`)"));
  });

  it("renders handoff protocol with target model, roster mode, and custom instructions", () => {
    const md = buildHandoffProtocolMarkdown(sampleTeam.handoff, sampleTeam.orchestrator);
    assert.ok(md.includes("## Orchestrator Handoff Protocol"));
    assert.ok(md.includes("`codex/gpt-5.4`"));
    assert.ok(md.includes("Yes (receiving orchestrator inherits the same team & domain context)"));
    assert.ok(md.includes("Always include git status and failing tests."));

    const fallbackMd = buildHandoffProtocolMarkdown(
      { preserveTeamRoster: false },
      { provider: "claude", model: "claude-sonnet-4-6" },
    );
    assert.ok(fallbackMd.includes("`claude/claude-sonnet-4-6`"));
    assert.ok(fallbackMd.includes("No (fresh standalone orchestrator)"));
  });

  it("reads workspace-relative domain files, truncates large files, and blocks unsafe paths", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "team-forge-pb-"));
    try {
      await writeFile(path.join(dir, "AGENTS.md"), "0123456789ABCDEF", "utf8");
      const result = await readDomainContextFiles(
        dir,
        ["AGENTS.md", "../outside.txt", "/etc/passwd", "missing.md"],
        { maxBytesPerFile: 10 },
      );

      assert.equal(result.loadedFiles.length, 1);
      assert.equal(result.loadedFiles[0]?.path, "AGENTS.md");
      assert.equal(result.loadedFiles[0]?.content, "0123456789");
      assert.equal(result.loadedFiles[0]?.truncated, true);
      assert.equal(result.warnings.length, 3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
