import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES,
  DEFAULT_TEAM_FORGE_SETTINGS,
  LOCALE_BY_CODE,
  LOCALE_CATALOG,
  SUPPORTED_LOCALES,
  TeamForgeSettingsSchema,
  normalizeLocale,
  resolvePromptLocale,
  resolveSubsessionFinishedTtlMs,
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
        subsessionFinishedTtlMinutes: DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES,
      },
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
