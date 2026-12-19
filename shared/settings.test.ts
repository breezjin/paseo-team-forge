import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  DEFAULT_AUTO_CLEANUP_AGE_HOURS,
  DEFAULT_AUTO_CLEANUP_ENABLED,
  DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES,
  DEFAULT_AUTO_CLEANUP_KEEP_RECENT,
  DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL,
  DEFAULT_REFERENCE_FILES_MODE,
  DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES,
  DEFAULT_TEAM_FORGE_SETTINGS,
  DEFAULT_TOKEN_EFFICIENCY_MODE,
  LOCALE_BY_CODE,
  LOCALE_CATALOG,
  SUPPORTED_LOCALES,
  TeamForgeSettingsSchema,
  normalizeLocale,
  resolveAutoCleanupSettings,
  resolvePromptLocale,
  resolveSubsessionFinishedTtlMs,
  resolveTokenEfficiencySettings,
  resolveUiLocale,
} from "./settings";

describe("shared/settings", () => {
  it("exposes catalog entries for all 9 supported Paseo locales", () => {
    assert.equal(SUPPORTED_LOCALES.length, 9);
    assert.equal(LOCALE_CATALOG.length, SUPPORTED_LOCALES.length);
    for (const code of SUPPORTED_LOCALES) {
      const info = LOCALE_BY_CODE[code];
      assert.ok(info, `Missing LOCALE_BY_CODE entry for ${code}`);
      assert.equal(info.code, code);
      assert.ok(info.nativeName.trim().length > 0);
      assert.ok(info.englishName.trim().length > 0);
      assert.ok(info.shortCode.trim().length > 0);
    }
  });

  it("normalizes exact, regional, underscore, and unknown locale tags", () => {
    assert.equal(normalizeLocale("ko"), "ko");
    assert.equal(normalizeLocale("ko-KR"), "ko");
    assert.equal(normalizeLocale("ko_KR"), "ko");
    assert.equal(normalizeLocale("JA-jp"), "ja");
    assert.equal(normalizeLocale("zh-Hans"), "zh-CN");
    assert.equal(normalizeLocale("zh_CN"), "zh-CN");
    assert.equal(normalizeLocale("pt"), "pt-BR");
    assert.equal(normalizeLocale("pt-PT"), "pt-BR");
    assert.equal(normalizeLocale("es-MX"), "es");
    assert.equal(normalizeLocale("fr-CA"), "fr");
    assert.equal(normalizeLocale("ru-RU"), "ru");
    assert.equal(normalizeLocale("ar-SA"), "ar");
    assert.equal(normalizeLocale("en-US"), "en");
    assert.equal(normalizeLocale("de-DE"), "en");
    assert.equal(normalizeLocale(""), "en");
    assert.equal(normalizeLocale(null), "en");
    assert.equal(normalizeLocale(undefined), "en");
  });

  it("applies default values and rejects invalid settings", () => {
    assert.deepEqual(TeamForgeSettingsSchema.parse({}), DEFAULT_TEAM_FORGE_SETTINGS);
    assert.deepEqual(
      TeamForgeSettingsSchema.parse({ uiLanguage: "ko", promptLanguage: "ja" }),
      {
        uiLanguage: "ko",
        promptLanguage: "ja",
        tokenEfficiencyMode: DEFAULT_TOKEN_EFFICIENCY_MODE,
        referenceFilesMode: DEFAULT_REFERENCE_FILES_MODE,
        injectTokenEfficiencyProtocol: DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL,
        subsessionFinishedTtlMinutes: DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES,
        autoCleanupSubsessions: DEFAULT_AUTO_CLEANUP_ENABLED,
        autoCleanupAgeHours: DEFAULT_AUTO_CLEANUP_AGE_HOURS,
        autoCleanupIntervalMinutes: DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES,
        autoCleanupKeepRecentPerWorkspace: DEFAULT_AUTO_CLEANUP_KEEP_RECENT,
      },
    );
    assert.deepEqual(resolveTokenEfficiencySettings(null), {
      mode: "balanced",
      rosterDetail: "summary",
      referenceFilesMode: "inline",
      referenceFilesPreference: "auto",
      injectExecutionProtocol: true,
    });
    assert.deepEqual(
      resolveTokenEfficiencySettings({ tokenEfficiencyMode: "compact", referenceFilesMode: "auto" }),
      {
        mode: "compact",
        rosterDetail: "compact-table",
        referenceFilesMode: "pointer",
        referenceFilesPreference: "auto",
        injectExecutionProtocol: true,
      },
    );
    assert.deepEqual(
      resolveTokenEfficiencySettings({
        tokenEfficiencyMode: "full",
        referenceFilesMode: "pointer",
        injectTokenEfficiencyProtocol: false,
      }),
      {
        mode: "full",
        rosterDetail: "full",
        referenceFilesMode: "pointer",
        referenceFilesPreference: "pointer",
        injectExecutionProtocol: false,
      },
    );
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ tokenEfficiencyMode: "turbo" }).success,
      false,
    );
    const resolvedCleanup = resolveAutoCleanupSettings({
      autoCleanupSubsessions: true,
      autoCleanupAgeHours: 12,
      autoCleanupIntervalMinutes: 30,
      autoCleanupKeepRecentPerWorkspace: 5,
    });
    assert.deepEqual(resolvedCleanup, {
      enabled: true,
      maxAgeHours: 12,
      maxAgeMs: 12 * 3_600_000,
      intervalMinutes: 30,
      intervalMs: 30 * 60_000,
      keepRecentPerWorkspace: 5,
    });
    assert.equal(resolveAutoCleanupSettings(null).enabled, false);
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ autoCleanupAgeHours: 0 }).success,
      false,
    );
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ autoCleanupIntervalMinutes: 1 }).success,
      false,
    );
    assert.equal(resolveSubsessionFinishedTtlMs({ subsessionFinishedTtlMinutes: 15 }), 15 * 60_000);
    assert.equal(resolveSubsessionFinishedTtlMs({ subsessionFinishedTtlMinutes: 0 }), 0);
    assert.equal(
      resolveSubsessionFinishedTtlMs(null),
      DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES * 60_000,
    );
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ subsessionFinishedTtlMinutes: -1 }).success,
      false,
    );
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ uiLanguage: "de" }).success,
      false,
    );
    assert.equal(
      TeamForgeSettingsSchema.safeParse({ promptLanguage: "invalid" }).success,
      false,
    );
  });

  it("resolves UI locale from explicit override or Paseo fallback", () => {
    assert.equal(resolveUiLocale("auto", "ko-KR"), "ko");
    assert.equal(resolveUiLocale(undefined, "ja-JP"), "ja");
    assert.equal(resolveUiLocale("fr", "ko-KR"), "fr");
    assert.equal(resolveUiLocale("auto", undefined), "en");
  });

  it("resolves prompt locale with precedence: promptLanguage > uiLanguage > paseoLocale > en", () => {
    assert.equal(
      resolvePromptLocale({ uiLanguage: "ko", promptLanguage: "ja" }, "es"),
      "ja",
    );
    assert.equal(
      resolvePromptLocale({ uiLanguage: "ko", promptLanguage: "match-ui" }, "es"),
      "ko",
    );
    assert.equal(
      resolvePromptLocale({ uiLanguage: "auto", promptLanguage: "match-ui" }, "zh-Hans"),
      "zh-CN",
    );
    assert.equal(
      resolvePromptLocale({ uiLanguage: "auto", promptLanguage: "match-ui" }),
      "en",
    );
    assert.equal(resolvePromptLocale(undefined, "pt-BR"), "pt-BR");
    assert.equal(resolvePromptLocale(null), "en");
  });
});
