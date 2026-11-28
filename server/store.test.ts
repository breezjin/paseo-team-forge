import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import {
  deleteGlobalTeamRpc,
  deleteWorkspaceOverlayRpc,
  generateGlobalTeamRpc,
  generateWorkspaceOverlayRpc,
  getGlobalTeamRpc,
  getWorkspaceTeamRpc,
  listGlobalTeamsRpc,
  listProvidersRpc,
  saveGlobalTeamRpc,
  saveWorkspaceOverlayRpc,
} from "../shared/rpc";
import {
  DEFAULT_GLOBAL_TEAM,
  applySelectedTeamOverlay,
  deleteGlobalTeam,
  deleteProjectOverlay,
  ensureSeededGlobalTeams,
  getGlobalTeam,
  listGlobalTeams,
  readProjectOverlay,
  resolveWorkspaceTeam,
  saveGlobalTeam,
  saveProjectOverlay,
} from "./store";

async function withTempDirs(
  fn: (dirs: { globalDir: string; workspaceDir: string }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "team-forge-store-"));
  const globalDir = path.join(root, "global-teams");
  const workspaceDir = path.join(root, "workspace");
  try {
    await fn({ globalDir, workspaceDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("server/store", () => {
  it("seeds one default global team preset once when storage is empty", async () => {
    await withTempDirs(async ({ globalDir }) => {
      const firstSeed = await ensureSeededGlobalTeams(globalDir);
      assert.equal(firstSeed, true);

      const secondSeed = await ensureSeededGlobalTeams(globalDir);
      assert.equal(secondSeed, false);

      const listed = await listGlobalTeams(globalDir);
      assert.equal(listed.warnings.length, 0);
      assert.equal(listed.teams.length, 1);
      assert.equal(listed.teams[0].id, DEFAULT_GLOBAL_TEAM.id);
    });
  });

  it("supports global team CRUD and skips corrupt JSON files with warnings", async () => {
    await withTempDirs(async ({ globalDir }) => {
      await ensureSeededGlobalTeams(globalDir);

      const customTeam = {
        ...DEFAULT_GLOBAL_TEAM,
        id: "mobile-squad",
        name: "Mobile Squad",
      };
      await saveGlobalTeam(customTeam, globalDir);

      const fetched = await getGlobalTeam("mobile-squad", globalDir);
      assert.equal(fetched?.name, "Mobile Squad");

      // Drop a corrupt JSON file into the directory
      await writeFile(path.join(globalDir, "broken.json"), "{ invalid json", "utf8");

      const listed = await listGlobalTeams(globalDir);
      assert.equal(listed.teams.length, 2);
      assert.equal(listed.warnings.length, 1);
      assert.match(listed.warnings[0], /broken\.json/);

      const deleted = await deleteGlobalTeam("mobile-squad", globalDir);
      assert.equal(deleted, true);
      assert.equal(await getGlobalTeam("mobile-squad", globalDir), null);
      assert.equal(await deleteGlobalTeam("mobile-squad", globalDir), false);
    });
  });

  it("reads/writes project overlay and resolves EffectiveTeam with workspace AGENTS.md", async () => {
    await withTempDirs(async ({ globalDir, workspaceDir }) => {
      await ensureSeededGlobalTeams(globalDir);

      // Before overlay exists
      const initial = await resolveWorkspaceTeam(workspaceDir, globalDir);
      assert.equal(initial.overlay, null);
      assert.equal(initial.effectiveTeam, null);
      assert.equal(initial.promptMarkdown, null);

      // Save overlay + AGENTS.md
      await saveProjectOverlay(workspaceDir, {
        extends: DEFAULT_GLOBAL_TEAM.id,
        domainContext: {
          summary: "Paseo Team Forge plugin workspace",
          files: ["AGENTS.md"],
          rules: ["Keep client/ free of Node APIs"],
        },
        excludeMembers: ["reviewer"],
        overrideMembers: {
          engineer: {
            appendPrompt: "Use React Native primitives for all client UI.",
          },
        },
        addMembers: [
          {
            id: "ui-specialist",
            role: "Cross-platform UI Specialist",
            provider: "anthropic",
            model: "claude-sonnet-4-6",
            prompt: "Ensure desktop, web, and mobile layout parity.",
          },
        ],
      });

      await writeFile(
        path.join(workspaceDir, "AGENTS.md"),
        "# Agents\n\nFollow Paseo plugin bundle boundaries.\n",
        "utf8",
      );

      const overlay = await readProjectOverlay(workspaceDir);
      assert.equal(overlay?.extends, DEFAULT_GLOBAL_TEAM.id);

      const resolved = await resolveWorkspaceTeam(workspaceDir, globalDir);
      assert.ok(resolved.effectiveTeam);
      assert.ok(resolved.promptMarkdown);
      assert.deepEqual(resolved.warnings, []);
      assert.deepEqual(
        resolved.effectiveTeam.members.map((m) => ({ id: m.id, source: m.source })),
        [
          { id: "architect", source: "global" },
          { id: "engineer", source: "override" },
          { id: "ui-specialist", source: "local" },
        ],
      );
      assert.match(resolved.promptMarkdown, /Follow Paseo plugin bundle boundaries/);
      assert.match(resolved.promptMarkdown, /Keep client\/ free of Node APIs/);

      const removed = await deleteProjectOverlay(workspaceDir);
      assert.equal(removed, true);
      assert.equal(await readProjectOverlay(workspaceDir), null);
    });
  });

  it("returns a warning without throwing when overlay extends a missing global team", async () => {
    await withTempDirs(async ({ globalDir, workspaceDir }) => {
      await ensureSeededGlobalTeams(globalDir);
      await saveProjectOverlay(workspaceDir, {
        extends: "does-not-exist",
      });

      const resolved = await resolveWorkspaceTeam(workspaceDir, globalDir);
      assert.ok(resolved.overlay);
      assert.equal(resolved.effectiveTeam, null);
      assert.equal(resolved.promptMarkdown, null);
      assert.equal(resolved.warnings.length, 1);
      assert.match(resolved.warnings[0], /does-not-exist/);
    });
  });

  it("supports multi-level global team inheritance with validation, delete guards, and workspace resolution", async () => {
    await withTempDirs(async ({ globalDir, workspaceDir }) => {
      await ensureSeededGlobalTeams(globalDir);

      // Reject missing parent
      await assert.rejects(
        () =>
          saveGlobalTeam(
            {
              ...DEFAULT_GLOBAL_TEAM,
              id: "orphan-sub",
              name: "Orphan Sub",
              extends: "non-existent-parent",
              members: [],
            },
            globalDir,
          ),
        /was not found/i,
      );

      // Save level-2 sub-team extending core-engineering
      await saveGlobalTeam(
        {
          id: "frontend-pod",
          name: "Frontend Pod",
          extends: DEFAULT_GLOBAL_TEAM.id,
          orchestrator: {
            provider: "claude",
            model: "claude-sonnet-4-6",
            basePrompt: "Focus on web accessibility and UI polish.",
          },
          excludeMembers: ["reviewer"],
          overrideMembers: {
            engineer: {
              role: "Frontend Engineer",
              appendPrompt: "Use React Server Components responsibly.",
            },
          },
          members: [
            {
              id: "design-systems",
              role: "Design Systems Specialist",
              provider: "gemini",
              model: "gemini-2.5-pro",
              prompt: "Audit spacing and contrast.",
            },
          ],
        },
        globalDir,
      );

      // Reject cycle when updating parent to extend its own child
      await assert.rejects(
        () =>
          saveGlobalTeam(
            {
              ...DEFAULT_GLOBAL_TEAM,
              extends: "frontend-pod",
            },
            globalDir,
          ),
        /circular/i,
      );

      // Block deleting parent while child extends it
      await assert.rejects(
        () => deleteGlobalTeam(DEFAULT_GLOBAL_TEAM.id, globalDir),
        /frontend-pod/,
      );

      // Workspace overlay extending the sub-team inherits the full chain
      await saveProjectOverlay(workspaceDir, {
        extends: "frontend-pod",
        domainContext: {
          summary: "Customer checkout storefront",
          files: [],
          rules: ["Keep bundle under 150KB"],
        },
      });

      const resolved = await resolveWorkspaceTeam(workspaceDir, globalDir);
      assert.ok(resolved.effectiveTeam);
      assert.ok(resolved.promptMarkdown);
      assert.deepEqual(resolved.effectiveTeam.inheritanceChain, [
        DEFAULT_GLOBAL_TEAM.id,
        "frontend-pod",
      ]);
      assert.deepEqual(
        resolved.effectiveTeam.members.map((m) => m.id),
        ["architect", "engineer", "design-systems"],
      );
      assert.equal(
        resolved.effectiveTeam.members.find((m) => m.id === "engineer")?.role,
        "Frontend Engineer",
      );
      assert.match(resolved.promptMarkdown, /Inheritance Chain:.*core-engineering.*->.*frontend-pod/);

      // Deleting child succeeds and unblocks deleting parent
      assert.equal(await deleteGlobalTeam("frontend-pod", globalDir), true);
      assert.equal(await deleteGlobalTeam(DEFAULT_GLOBAL_TEAM.id, globalDir), true);
    });
  });

  it("applies a New Workspace Team Forge selection to .paseo/team-forge.json without losing overlay settings", async () => {
    await withTempDirs(async ({ globalDir, workspaceDir }) => {
      await ensureSeededGlobalTeams(globalDir);
      await saveGlobalTeam(
        {
          ...DEFAULT_GLOBAL_TEAM,
          id: "frontend-squad",
          name: "Frontend Squad",
        },
        globalDir,
      );

      // Creates overlay when none exists
      const created = await applySelectedTeamOverlay(
        workspaceDir,
        DEFAULT_GLOBAL_TEAM.id,
        globalDir,
      );
      assert.equal(created.applied, true);
      assert.equal(created.overlay?.extends, DEFAULT_GLOBAL_TEAM.id);

      // No-op when overlay already extends the same team
      const unchanged = await applySelectedTeamOverlay(
        workspaceDir,
        DEFAULT_GLOBAL_TEAM.id,
        globalDir,
      );
      assert.equal(unchanged.applied, false);
      assert.equal(unchanged.reason, "already_matches");

      // Preserves existing domainContext and overrides when switching base team
      await saveProjectOverlay(workspaceDir, {
        extends: DEFAULT_GLOBAL_TEAM.id,
        domainContext: {
          summary: "Storefront workspace",
          rules: ["Keep bundle small"],
        },
        excludeMembers: ["reviewer"],
      });

      const switched = await applySelectedTeamOverlay(
        workspaceDir,
        "frontend-squad",
        globalDir,
      );
      assert.equal(switched.applied, true);
      assert.equal(switched.overlay?.extends, "frontend-squad");
      assert.equal(switched.overlay?.domainContext?.summary, "Storefront workspace");
      assert.deepEqual(switched.overlay?.excludeMembers, ["reviewer"]);

      // Rejects missing or invalid team IDs cleanly
      const missing = await applySelectedTeamOverlay(workspaceDir, "does-not-exist", globalDir);
      assert.equal(missing.applied, false);
      assert.equal(missing.reason, "team_not_found");

      const invalid = await applySelectedTeamOverlay(workspaceDir, "../bad-id", globalDir);
      assert.equal(invalid.applied, false);
      assert.equal(invalid.reason, "invalid_team_id");
    });
  });

  it("defines all RPC contracts with valid lowercase Paseo RPC method names", () => {
    const contracts = [
      listProvidersRpc,
      listGlobalTeamsRpc,
      getGlobalTeamRpc,
      saveGlobalTeamRpc,
      deleteGlobalTeamRpc,
      generateGlobalTeamRpc,
      getWorkspaceTeamRpc,
      saveWorkspaceOverlayRpc,
      deleteWorkspaceOverlayRpc,
      generateWorkspaceOverlayRpc,
    ];
    for (const contract of contracts) {
      assert.match(contract.name, /^[a-z][a-z0-9._-]*$/);
    }
  });
});
