import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { SUPPORTED_LOCALES } from "../settings";
import { en } from "./en";
import {
  TEAM_FORGE_RESOURCES,
  translateKey,
  type TeamForgeTranslationKey,
} from "./index";

function flattenKeys(
  obj: Record<string, unknown>,
  prefix = "",
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      result.set(fullKey, value);
    } else if (value && typeof value === "object") {
      for (const [childKey, childValue] of flattenKeys(
        value as Record<string, unknown>,
        fullKey,
      )) {
        result.set(childKey, childValue);
      }
    }
  }
  return result;
}

function extractPlaceholders(template: string): string[] {
  const vars = new Set<string>();
  for (const match of template.matchAll(/{{\s*([a-zA-Z0-9_]+)\s*}}/g)) {
    if (match[1]) vars.add(match[1]);
  }
  return [...vars].sort();
}

describe("shared/locales", () => {
  const enEntries = flattenKeys(en as unknown as Record<string, unknown>);
  const enKeys = [...enEntries.keys()].sort();

  it("has complete key parity, non-empty strings, and matching placeholders across all 9 locales", () => {
    assert.ok(enKeys.length > 100, "Expected comprehensive translation catalog");

    for (const locale of SUPPORTED_LOCALES) {
      const resource = TEAM_FORGE_RESOURCES[locale];
      assert.ok(resource, `Missing resource bundle for locale ${locale}`);

      const entries = flattenKeys(resource as unknown as Record<string, unknown>);
      const keys = [...entries.keys()].sort();

      const missing = enKeys.filter((k) => !entries.has(k));
      const extra = keys.filter((k) => !enEntries.has(k));
      assert.deepEqual(missing, [], `Locale "${locale}" is missing keys: ${missing.join(", ")}`);
      assert.deepEqual(extra, [], `Locale "${locale}" has unexpected extra keys: ${extra.join(", ")}`);

      for (const key of enKeys) {
        const value = entries.get(key) ?? "";
        assert.ok(
          value.trim().length > 0,
          `Locale "${locale}" has an empty translation for "${key}"`,
        );

        const expectedVars = extractPlaceholders(enEntries.get(key)!);
        const actualVars = extractPlaceholders(value);
        assert.deepEqual(
          actualVars,
          expectedVars,
          `Placeholder mismatch in locale "${locale}" for key "${key}"`,
        );
      }
    }
  });

  it("translates and interpolates parameters across locales", () => {
    const koTitle = translateKey("ko", "workspace.rosterCard", { count: 4 });
    assert.ok(koTitle.includes("4"));
    assert.notEqual(koTitle, "workspace.rosterCard");

    const jaHandoff = translateKey("ja", "handoff.completedDetail", {
      title: "Gen 2",
      provider: "claude",
      model: "claude-sonnet-4-6",
      mode: "AI",
    });
    assert.ok(jaHandoff.includes("Gen 2"));
    assert.ok(jaHandoff.includes("claude/claude-sonnet-4-6"));

    // Preserves unmatched placeholder token when a parameter is omitted
    const missingParam = translateKey("en", "globalTeams.teamsListTitle", {});
    assert.ok(missingParam.includes("{{count}}"));

    // Every locale resolves nav.pluginName cleanly
    for (const locale of SUPPORTED_LOCALES) {
      const name = translateKey(locale, "nav.pluginName" as TeamForgeTranslationKey);
      assert.ok(name.trim().length > 0);
    }
  });
});
