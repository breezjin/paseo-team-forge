import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import {
  EffectiveTeamSchema,
  GlobalTeamSchema,
  ProjectOverlaySchema,
  type GlobalTeam,
  type ProjectOverlay,
} from "../shared/schema";
import { mergeTeam } from "./merger";
import { buildOrchestratorPrompt, readDomainContextFiles } from "./prompt-builder";

const baseGlobalTeam: GlobalTeam = {
  id: "core-eng",
  name: "Core Engineering",
  description: "General-purpose engineering team",
  orchestrator: {
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    basePrompt: "Coordinate specialists and verify changes before finishing.",
  },
  members: [
    {
      id: "architect",
      role: "Software Architect",
      provider: "anthropic",
      model: "claude-opus-4-6",
      prompt: "Design clean module boundaries and review trade-offs.",
    },
    {
      id: "implementer",
      role: "Senior Engineer",
      provider: "openai",
      model: "gpt-5.4",
      prompt: "Implement focused, well-tested code changes.",
    },
    {
      id: "qa",
      role: "QA Engineer",
      provider: "openai",
      model: "gpt-5.4-mini",
      prompt: "Write regression tests and check edge cases.",
    },
  ],
};

describe("shared/schema", () => {
  it("validates a valid GlobalTeam and rejects duplicate member IDs", () => {
    const parsed = GlobalTeamSchema.parse(baseGlobalTeam);
    assert.equal(parsed.id, "core-eng");
    assert.equal(parsed.members.length, 3);

    const duplicateResult = GlobalTeamSchema.safeParse({
      ...baseGlobalTeam,
      members: [baseGlobalTeam.members[0], baseGlobalTeam.members[0]],
    });
    assert.equal(duplicateResult.success, false);
  });

  it("validates a ProjectOverlay and rejects unsafe IDs", () => {
    const valid = ProjectOverlaySchema.safeParse({
      extends: "core-eng",
      domainContext: { summary: "Payments service", files: ["AGENTS.md"], rules: ["Use strict types"] },
      excludeMembers: ["qa"],
    });
    assert.equal(valid.success, true);

    const invalid = ProjectOverlaySchema.safeParse({
      extends: "../escape",
    });
    assert.equal(invalid.success, false);
  });
});

describe("server/merger", () => {
  it("returns all global members tagged as 'global' when no overlay is given", () => {
    const effective = mergeTeam(baseGlobalTeam);
    EffectiveTeamSchema.parse(effective);

    assert.equal(effective.globalTeamId, "core-eng");
    assert.equal(effective.globalTeamName, "Core Engineering");
    assert.deepEqual(
      effective.members.map((m) => ({ id: m.id, source: m.source })),
      [
        { id: "architect", source: "global" },
        { id: "implementer", source: "global" },
        { id: "qa", source: "global" },
      ],
    );
    assert.deepEqual(effective.excludedMemberIds, []);
    assert.deepEqual(effective.warnings, []);
  });

  it("throws when overlay.extends does not match globalTeam.id", () => {
    const overlay: ProjectOverlay = { extends: "other-team" };
    assert.throws(() => mergeTeam(baseGlobalTeam, overlay), /does not match GlobalTeam/);
  });

  it("applies excludeMembers, overrideMembers, addMembers, and domainContext cleanly", () => {
    const overlay: ProjectOverlay = {
      extends: "core-eng",
      domainContext: {
        summary: "Fintech ledger API built with TypeScript and PostgreSQL.",
        files: ["AGENTS.md", "docs/ledger.md", "AGENTS.md"],
        rules: ["Never mutate posted journal entries", "All money math uses integer cents"],
      },
      excludeMembers: ["qa"],
      overrideMembers: {
        architect: {
          model: "claude-sonnet-4-6",
          appendPrompt: "Pay close attention to double-entry accounting invariants.",
        },
        implementer: {
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          replacePrompt: "Write idempotent TypeScript ledger handlers with full SQL transaction safety.",
        },
      },
      addMembers: [
        {
          id: "compliance",
          role: "Compliance Reviewer",
          provider: "anthropic",
          model: "claude-opus-4-6",
          prompt: "Audit every schema change for PCI and audit-trail compliance.",
        },
      ],
    };

    const snapshotBefore = JSON.stringify(baseGlobalTeam);
    const effective = mergeTeam(baseGlobalTeam, overlay, {
      loadedFiles: [{ path: "AGENTS.md", content: "# Project Agents Guide" }],
    });

    // Pure function check: inputs must not be mutated
    assert.equal(JSON.stringify(baseGlobalTeam), snapshotBefore);
    EffectiveTeamSchema.parse(effective);

    assert.deepEqual(effective.excludedMemberIds, ["qa"]);
    assert.equal(effective.members.length, 3);

    const architect = effective.members[0];
    assert.equal(architect.id, "architect");
    assert.equal(architect.source, "override");
    assert.equal(architect.provider, "anthropic");
    assert.equal(architect.model, "claude-sonnet-4-6");
    assert.equal(
      architect.prompt,
      "Design clean module boundaries and review trade-offs.\n\nPay close attention to double-entry accounting invariants.",
    );

    const implementer = effective.members[1];
    assert.equal(implementer.id, "implementer");
    assert.equal(implementer.source, "override");
    assert.equal(implementer.provider, "anthropic");
    assert.equal(
      implementer.prompt,
      "Write idempotent TypeScript ledger handlers with full SQL transaction safety.",
    );

    const compliance = effective.members[2];
    assert.equal(compliance.id, "compliance");
    assert.equal(compliance.source, "local");

    assert.deepEqual(effective.domainContext.files, ["AGENTS.md", "docs/ledger.md"]);
    assert.equal(effective.domainContext.rules.length, 2);
    assert.equal(effective.domainContext.loadedFiles.length, 1);
    assert.deepEqual(effective.warnings, []);
  });

  it("supports replacePrompt + appendPrompt together and keeps empty override as global", () => {
    const overlay: ProjectOverlay = {
      extends: "core-eng",
      overrideMembers: {
        architect: {},
        implementer: {
          replacePrompt: "Base replaced.",
          appendPrompt: "Extra guidance.",
        },
      },
    };

    const effective = mergeTeam(baseGlobalTeam, overlay);
    assert.equal(effective.members[0].source, "global");
    assert.equal(effective.members[1].source, "override");
    assert.equal(effective.members[1].prompt, "Base replaced.\n\nExtra guidance.");
  });

  it("allows replacing an excluded global member with a local member of the same ID without warning", () => {
    const overlay: ProjectOverlay = {
      extends: "core-eng",
      excludeMembers: ["qa"],
      addMembers: [
        {
          id: "qa",
          role: "Domain QA Specialist",
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          prompt: "Run contract tests against sandbox.",
        },
      ],
    };

    const effective = mergeTeam(baseGlobalTeam, overlay);
    assert.deepEqual(effective.warnings, []);
    const qa = effective.members.find((m) => m.id === "qa");
    assert.ok(qa);
    assert.equal(qa.source, "local");
    assert.equal(qa.role, "Domain QA Specialist");
  });

  it("records warnings for unknown exclusions, unknown/excluded overrides, and local ID collisions", () => {
    const overlay: ProjectOverlay = {
      extends: "core-eng",
      excludeMembers: ["qa", "ghost"],
      overrideMembers: {
        qa: { model: "gpt-5.4" },
        nobody: { model: "gpt-5.4" },
      },
      addMembers: [
        {
          id: "architect",
          role: "Local Architect",
          provider: "openai",
          model: "gpt-5.4",
          prompt: "Local override.",
        },
      ],
    };

    const effective = mergeTeam(baseGlobalTeam, overlay);
    assert.equal(effective.warnings.length, 4);
    assert.equal(effective.members.find((m) => m.id === "architect")?.source, "local");
  });
});

describe("server/prompt-builder", () => {
  it("reads existing workspace domain files safely and warns on missing or escaping paths", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "team-forge-test-"));
    try {
      await writeFile(path.join(tempDir, "AGENTS.md"), "# Workspace Rules\n\nUse strict mode.\n");

      const result = await readDomainContextFiles(tempDir, [
        "AGENTS.md",
        "MISSING.md",
        "../outside.txt",
        "/etc/passwd",
      ]);

      assert.equal(result.loadedFiles.length, 1);
      assert.equal(result.loadedFiles[0].path, "AGENTS.md");
      assert.equal(result.loadedFiles[0].content, "# Workspace Rules\n\nUse strict mode.");
      assert.equal(result.warnings.length, 3);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("renders EffectiveTeam into structured orchestrator Markdown with reference files", () => {
    const effective = mergeTeam(
      baseGlobalTeam,
      {
        extends: "core-eng",
        domainContext: {
          summary: "Checkout microservice",
          files: ["AGENTS.md"],
          rules: ["Keep latency under 50ms"],
        },
        excludeMembers: ["qa"],
        overrideMembers: {
          architect: { appendPrompt: "Focus on idempotency." },
        },
        addMembers: [
          {
            id: "security",
            role: "Security Engineer",
            provider: "anthropic",
            model: "claude-opus-4-6",
            prompt: "Review auth boundaries.",
          },
        ],
      },
      {
        loadedFiles: [
          {
            path: "AGENTS.md",
            content: "Run tests with:\n```bash\nnpm test\n```",
          },
        ],
      },
    );

    const markdown = buildOrchestratorPrompt(effective);

    assert.match(markdown, /# Team Forge — Active Agent Team/);
    assert.match(markdown, /Core Engineering \(`core-eng`\)/);
    assert.match(markdown, /## Orchestrator Instructions/);
    assert.match(markdown, /## Project Domain Context/);
    assert.match(markdown, /Checkout microservice/);
    assert.match(markdown, /- Keep latency under 50ms/);
    assert.match(markdown, /#### `AGENTS\.md`/);
    // Uses 4-backtick fence because AGENTS.md contains ```
    assert.match(markdown, /````\nRun tests with:/);
    assert.match(markdown, /\| `architect` \| Software Architect \| Override \|/);
    assert.match(markdown, /\| `implementer` \| Senior Engineer \| Global \|/);
    assert.match(markdown, /\| `security` \| Security Engineer \| Local \|/);
    assert.doesNotMatch(markdown, /`qa`/);
  });
});
