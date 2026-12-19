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
  resolveAutoCleanupSettings,
  resolvePromptLocale,
  resolveSubsessionFinishedTtlMs,
  resolveTokenEfficiencySettings,
  resolveUiLocale,
  teamForgeSettings,
  type PromptLanguagePreference,
  type ReferenceFilesMode,
  type ResolvedAutoCleanupSettings,
  type ResolvedTokenEfficiencySettings,
  type SupportedLocale,
  type TokenEfficiencyMode,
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
  tokenEfficiency: ResolvedTokenEfficiencySettings;
  subsessionFinishedTtlMinutes: number;
  subsessionFinishedTtlMs: number;
  autoCleanup: ResolvedAutoCleanupSettings;
  saving: boolean;
  saveError: string | null;
  settingsStatus: "loading" | "ready" | "error" | "invalid";
  settingsError: string | null;
  t: (key: TeamForgeTranslationKey, params?: Record<string, string | number>) => string;
  setUiLanguage: (next: UiLanguagePreference) => Promise<boolean>;
  setPromptLanguage: (next: PromptLanguagePreference) => Promise<boolean>;
  setTokenEfficiencyMode: (mode: TokenEfficiencyMode) => Promise<boolean>;
  setReferenceFilesMode: (mode: ReferenceFilesMode) => Promise<boolean>;
  setInjectTokenEfficiencyProtocol: (enabled: boolean) => Promise<boolean>;
  setSubsessionFinishedTtlMinutes: (minutes: number) => Promise<boolean>;
  setAutoCleanupEnabled: (enabled: boolean) => Promise<boolean>;
  setAutoCleanupAgeHours: (hours: number) => Promise<boolean>;
  setAutoCleanupIntervalMinutes: (minutes: number) => Promise<boolean>;
  setAutoCleanupKeepRecentPerWorkspace: (count: number) => Promise<boolean>;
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
  const autoCleanup = useMemo(
    () => resolveAutoCleanupSettings(currentValues),
    [currentValues],
  );
  const tokenEfficiency = useMemo(
    () => resolveTokenEfficiencySettings(currentValues),
    [currentValues],
  );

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

  const setTokenEfficiencyMode = useCallback(
    async (mode: TokenEfficiencyMode): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          tokenEfficiencyMode: mode,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setReferenceFilesMode = useCallback(
    async (mode: ReferenceFilesMode): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          referenceFilesMode: mode,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setInjectTokenEfficiencyProtocol = useCallback(
    async (enabled: boolean): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          injectTokenEfficiencyProtocol: enabled,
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

  const setAutoCleanupEnabled = useCallback(
    async (enabled: boolean): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      return settings.save(
        {
          ...settings.values,
          autoCleanupSubsessions: enabled,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setAutoCleanupAgeHours = useCallback(
    async (hours: number): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      const clamped = Math.max(1, Math.min(720, Math.floor(hours)));
      return settings.save(
        {
          ...settings.values,
          autoCleanupAgeHours: clamped,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setAutoCleanupIntervalMinutes = useCallback(
    async (minutes: number): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      const clamped = Math.max(5, Math.min(1440, Math.floor(minutes)));
      return settings.save(
        {
          ...settings.values,
          autoCleanupIntervalMinutes: clamped,
        },
        settings.revision,
      );
    },
    [settings],
  );

  const setAutoCleanupKeepRecentPerWorkspace = useCallback(
    async (count: number): Promise<boolean> => {
      if (settings.status !== "ready") return false;
      const clamped = Math.max(0, Math.min(50, Math.floor(count)));
      return settings.save(
        {
          ...settings.values,
          autoCleanupKeepRecentPerWorkspace: clamped,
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
    tokenEfficiency,
    subsessionFinishedTtlMinutes,
    subsessionFinishedTtlMs,
    autoCleanup,
    saving: settings.saving,
    saveError: settings.saveError,
    settingsStatus: settings.status,
    settingsError:
      settings.status === "error" || settings.status === "invalid" ? settings.error : null,
    t,
    setUiLanguage,
    setPromptLanguage,
    setTokenEfficiencyMode,
    setReferenceFilesMode,
    setInjectTokenEfficiencyProtocol,
    setSubsessionFinishedTtlMinutes,
    setAutoCleanupEnabled,
    setAutoCleanupAgeHours,
    setAutoCleanupIntervalMinutes,
    setAutoCleanupKeepRecentPerWorkspace,
    resetPreferences,
    localeDisplayName,
  };
}
