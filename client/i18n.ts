import { defineTranslations, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useCallback, useMemo } from "react";
import {
  TEAM_FORGE_RESOURCES,
  translateKey,
  type TeamForgeTranslationKey,
} from "../shared/locales";
import {
  DEFAULT_TEAM_FORGE_SETTINGS,
  LOCALE_BY_CODE,
  normalizeLocale,
  resolvePromptLocale,
  resolveSubsessionFinishedTtlMs,
  resolveUiLocale,
  teamForgeSettings,
  type PromptLanguagePreference,
  type SupportedLocale,
  type UiLanguagePreference,
} from "../shared/settings";

export const teamForgeMessages = defineTranslations({
  resources: TEAM_FORGE_RESOURCES,
});

export interface TeamForgeI18nState {
  locale: SupportedLocale;
  paseoLocale: SupportedLocale;
  uiLanguage: UiLanguagePreference;
  promptLanguage: PromptLanguagePreference;
  effectivePromptLocale: SupportedLocale;
  subsessionFinishedTtlMinutes: number;
  subsessionFinishedTtlMs: number;
  saving: boolean;
  saveError: string | null;
  settingsStatus: "loading" | "ready" | "error" | "invalid";
  settingsError: string | null;
  t: (key: TeamForgeTranslationKey, params?: Record<string, string | number>) => string;
  setUiLanguage: (next: UiLanguagePreference) => Promise<boolean>;
  setPromptLanguage: (next: PromptLanguagePreference) => Promise<boolean>;
  setSubsessionFinishedTtlMinutes: (minutes: number) => Promise<boolean>;
  resetPreferences: () => Promise<boolean>;
  localeDisplayName: (code: SupportedLocale) => string;
}

export function useTeamForgeI18n(): TeamForgeI18nState {
  const { locale: rawPaseoLocale } = useTranslation(teamForgeMessages);
  const settings = useSettings(teamForgeSettings);

  const paseoLocale = useMemo(() => normalizeLocale(rawPaseoLocale), [rawPaseoLocale]);

  const currentValues =
    settings.status === "ready" ? settings.values : DEFAULT_TEAM_FORGE_SETTINGS;

  const uiLanguage = currentValues.uiLanguage;
  const promptLanguage = currentValues.promptLanguage;
  const subsessionFinishedTtlMinutes =
    currentValues.subsessionFinishedTtlMinutes ??
    DEFAULT_TEAM_FORGE_SETTINGS.subsessionFinishedTtlMinutes;
  const subsessionFinishedTtlMs = resolveSubsessionFinishedTtlMs(currentValues);

  const locale = useMemo(
    () => resolveUiLocale(uiLanguage, paseoLocale),
    [uiLanguage, paseoLocale],
  );

  const effectivePromptLocale = useMemo(
    () => resolvePromptLocale(currentValues, paseoLocale),
    [currentValues, paseoLocale],
  );

  const t = useCallback(
    (key: TeamForgeTranslationKey, params?: Record<string, string | number>) =>
      translateKey(locale, key, params),
    [locale],
  );

  const setUiLanguage = useCallback(
    async (next: UiLanguagePreference): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          uiLanguage: next,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setPromptLanguage = useCallback(
    async (next: PromptLanguagePreference): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          promptLanguage: next,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setSubsessionFinishedTtlMinutes = useCallback(
    async (minutes: number): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      const clamped = Math.max(0, Math.min(1440, Math.floor(minutes)));
      return settings.save(
        {
          ...settings.values,
          subsessionFinishedTtlMinutes: clamped,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const resetPreferences = useCallback(async (): Promise<boolean> => {
    return settings.reset();
  }, [settings]);

  const localeDisplayName = useCallback((code: SupportedLocale) => {
    return LOCALE_BY_CODE[code]?.nativeName ?? code;
  }, []);

  return {
    locale,
    paseoLocale,
    uiLanguage,
    promptLanguage,
    effectivePromptLocale,
    subsessionFinishedTtlMinutes,
    subsessionFinishedTtlMs,
    saving: settings.saving,
    saveError: settings.saveError,
    settingsStatus: settings.status,
    settingsError:
      settings.status === "error" || settings.status === "invalid" ? settings.error : null,
    t,
    setUiLanguage,
    setPromptLanguage,
    setSubsessionFinishedTtlMinutes,
    resetPreferences,
    localeDisplayName,
  };
}
