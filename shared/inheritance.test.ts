import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  MAX_INHERITANCE_DEPTH,
  TeamInheritanceError,
  findDirectChildTeams,
  resolveGlobalTeam,
  wouldCreateInheritanceCycle,
} from "./inheritance";
import { GlobalTeamSchema, type GlobalTeam } from "./schema";

const coreTeam: GlobalTeam = {
  id: "core-engineering",
  name: "Core Engineering",
  description: "Shared engineering baseline.",
  orchestrator: {
    provider: "claude",
    model: "claude-opus-4-6",
    basePrompt: "Coordinate specialists carefully.",
    handoff: {
      enabled: true,
      preserveTeamRoster: true,
      defaultTargetProvider: "codex",
      defaultTargetModel: "gpt-5.4",
      instructions: "Include git status.",
    },
  },
  members: [
    {
      id: "architect",
      role: "Software Architect",
      provider: "claude",
      model: "claude-opus-4-6",
      prompt: "Design clean module boundaries.",
    },
    {
      id: "engineer",
      role: "Implementation Engineer",
      provider: "codex",
      model: "gpt-5.4",
      prompt: "Write maintainable code.",
    },
    {
      id: "reviewer",
      role: "Code Reviewer",
      provider: "claude",
      model: "claude-sonnet-4-6",
      prompt: "Audit correctness and edge cases.",
    },
  ],
};

const platformTeam: GlobalTeam = {
  id: "web-platform",
  name: "Web Platform",
  extends: "core-engineering",
  orchestrator: {
    provider: "claude",
    model: "claude-sonnet-4-6",
    basePrompt: "Prioritize browser performance and accessibility.",
  },
  excludeMembers: ["reviewer"],
  overrideMembers: {
    engineer: {
      role: "Web Platform Engineer",
      appendPrompt: "Follow React and TypeScript strict rules.",
    },
  },
  members: [
    {
      id: "ui-designer",
      role: "UI Systems Specialist",
      provider: "gemini",
      model: "gemini-2.5-pro",
      prompt: "Maintain responsive layouts and design tokens.",
    },
  ],
};

const checkoutPodTeam: GlobalTeam = {
  id: "checkout-pod",
  name: "Checkout Pod",
  extends: "web-platform",
  orchestrator: {
    provider: "codex",
    model: "gpt-5.4",
    basePrompt: "",
  },
  overrideMembers: {
    engineer: {
      appendPrompt: "Never log payment card data.",
    },
    architect: {
      replacePrompt: "Focus exclusively on Stripe idempotency and webhooks.",
    },
  },
  members: [
    {
      id: "payments-qa",
      role: "Payments QA",
      provider: "claude",
      model: "claude-sonnet-4-6",
      prompt: "Verify idempotent retries and refund edge cases.",
    },
  ],
};

describe("shared/inheritance", () => {
  it("resolves a root global team with a single-item inheritance chain", () => {
    const resolved = resolveGlobalTeam("core-engineering", [coreTeam]);
    assert.deepEqual(resolved.inheritanceChain, ["core-engineering"]);
    assert.equal(resolved.team.members.length, 3);
    assert.deepEqual(resolved.warnings, []);
    assert.equal(resolved.memberOrigins.architect.definedInTeamId, "core-engineering");
    assert.equal(resolved.memberOrigins.architect.overriddenInTeamId, undefined);
  });

  it("resolves multi-level inheritance (3 levels) with exclusions, chained overrides, handoff inheritance, and prompt merging", () => {
    const resolved = resolveGlobalTeam("checkout-pod", [coreTeam, platformTeam, checkoutPodTeam]);

    assert.deepEqual(resolved.inheritanceChain, [
      "core-engineering",
      "web-platform",
      "checkout-pod",
    ]);
    assert.deepEqual(resolved.warnings, []);

    // Orchestrator inherits handoff from grandparent and inherits basePrompt from parent when child basePrompt is blank
    assert.equal(resolved.team.orchestrator.provider, "codex");
    assert.equal(resolved.team.orchestrator.model, "gpt-5.4");
    assert.equal(
      resolved.team.orchestrator.basePrompt,
      "Prioritize browser performance and accessibility.",
    );
    assert.equal(resolved.team.orchestrator.handoff?.enabled, true);
    assert.equal(resolved.team.orchestrator.handoff?.defaultTargetModel, "gpt-5.4");

    // Member list: reviewer excluded by web-platform; ui-designer & payments-qa added
    assert.deepEqual(
      resolved.team.members.map((m) => m.id),
      ["architect", "engineer", "ui-designer", "payments-qa"],
    );

    const architect = resolved.team.members.find((m) => m.id === "architect")!;
    assert.equal(architect.prompt, "Focus exclusively on Stripe idempotency and webhooks.");
    assert.equal(resolved.memberOrigins.architect.definedInTeamId, "core-engineering");
    assert.equal(resolved.memberOrigins.architect.overriddenInTeamId, "checkout-pod");

    const engineer = resolved.team.members.find((m) => m.id === "engineer")!;
    assert.equal(engineer.role, "Web Platform Engineer");
    assert.equal(
      engineer.prompt,
      "Write maintainable code.\n\nFollow React and TypeScript strict rules.\n\nNever log payment card data.",
    );
    assert.equal(resolved.memberOrigins.engineer.overriddenInTeamId, "checkout-pod");
  });

  it("emits warnings when child excludes or overrides unknown/already-excluded member IDs", () => {
    const childWithUnknowns: GlobalTeam = {
      id: "noisy-sub",
      name: "Noisy Sub",
      extends: "core-engineering",
      orchestrator: {
        provider: "claude",
        model: "claude-sonnet-4-6",
        basePrompt: "",
      },
      excludeMembers: ["ghost-member", "reviewer"],
      overrideMembers: {
        "missing-member": { appendPrompt: "Ignored." },
        reviewer: { appendPrompt: "Excluded too." },
      },
      members: [],
    };

    const resolved = resolveGlobalTeam("noisy-sub", [coreTeam, childWithUnknowns]);
    assert.equal(resolved.warnings.length, 3);
    assert.match(resolved.warnings[0], /ghost-member/);
    assert.match(resolved.warnings[1], /missing-member/);
    assert.match(resolved.warnings[2], /reviewer/);
  });

  it("replaces an inherited member cleanly when child defines a member with the same ID", () => {
    const replacingChild: GlobalTeam = {
      id: "custom-arch-sub",
      name: "Custom Architect Sub",
      extends: "core-engineering",
      orchestrator: {
        provider: "claude",
        model: "claude-opus-4-6",
        basePrompt: "",
      },
      members: [
        {
          id: "architect",
          role: "Security Architect",
          provider: "codex",
          model: "gpt-5.4",
          prompt: "Focus on zero-trust boundaries.",
        },
      ],
    };

    const resolved = resolveGlobalTeam("custom-arch-sub", [coreTeam, replacingChild]);
    const architects = resolved.team.members.filter((m) => m.id === "architect");
    assert.equal(architects.length, 1);
    assert.equal(architects[0].role, "Security Architect");
    assert.equal(resolved.memberOrigins.architect.definedInTeamId, "custom-arch-sub");
  });

  it("rejects self-inheritance in GlobalTeamSchema", () => {
    const parsed = GlobalTeamSchema.safeParse({
      ...coreTeam,
      extends: coreTeam.id,
    });
    assert.equal(parsed.success, false);
  });

  it("throws TeamInheritanceError on cycle, missing parent, and max depth", () => {
    const teamA: GlobalTeam = { ...coreTeam, id: "team-a", extends: "team-b", members: [] };
    const teamB: GlobalTeam = { ...coreTeam, id: "team-b", extends: "team-a", members: [] };

    assert.throws(
      () => resolveGlobalTeam("team-a", [teamA, teamB]),
      (err: unknown) => err instanceof TeamInheritanceError && err.code === "cycle",
    );

    const orphan: GlobalTeam = { ...coreTeam, id: "orphan", extends: "does-not-exist" };
    assert.throws(
      () => resolveGlobalTeam("orphan", [orphan]),
      (err: unknown) => err instanceof TeamInheritanceError && err.code === "missing_parent",
    );

    const deepChain: GlobalTeam[] = [];
    for (let i = 0; i <= MAX_INHERITANCE_DEPTH + 1; i++) {
      deepChain.push({
        ...coreTeam,
        id: `level-${i}`,
        extends: i > 0 ? `level-${i - 1}` : undefined,
        members: [],
      });
    }
    assert.throws(
      () => resolveGlobalTeam(`level-${MAX_INHERITANCE_DEPTH + 1}`, deepChain),
      (err: unknown) => err instanceof TeamInheritanceError && err.code === "max_depth",
    );
  });

  it("accurately checks cycle creation and direct children", () => {
    const all = [coreTeam, platformTeam, checkoutPodTeam];
    assert.equal(wouldCreateInheritanceCycle(all, "core-engineering", "checkout-pod"), true);
    assert.equal(wouldCreateInheritanceCycle(all, "core-engineering", "core-engineering"), true);
    assert.equal(wouldCreateInheritanceCycle(all, "checkout-pod", "core-engineering"), false);
    assert.equal(wouldCreateInheritanceCycle(all, "brand-new", "checkout-pod"), false);

    assert.deepEqual(
      findDirectChildTeams(all, "core-engineering").map((t) => t.id),
      ["web-platform"],
    );
    assert.deepEqual(
      findDirectChildTeams(all, "web-platform").map((t) => t.id),
      ["checkout-pod"],
    );
    assert.deepEqual(findDirectChildTeams(all, "checkout-pod"), []);
  });
});
