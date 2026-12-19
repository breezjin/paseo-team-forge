import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * The 9 official locales supported by Paseo itself.
 * All tags are canonical BCP 47 tags compatible with Paseo's defineTranslations().
 */
export const SUPPORTED_LOCALES = [
  "en",
  "ko",
  "ja",
  "zh-CN",
  "es",
  "fr",
  "pt-BR",
  "ru",
  "ar",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type UiLanguagePreference = "auto" | SupportedLocale;
export type PromptLanguagePreference = "match-ui" | SupportedLocale;

export interface LocaleInfo {
  readonly code: SupportedLocale;
  readonly nativeName: string;
  readonly englishName: string;
  readonly shortCode: string;
}

export const LOCALE_CATALOG: readonly LocaleInfo[] = [
  { code: "en", nativeName: "English", englishName: "English", shortCode: "EN" },
  { code: "ko", nativeName: "한국어", englishName: "Korean", shortCode: "KO" },
  { code: "ja", nativeName: "日本語", englishName: "Japanese", shortCode: "JA" },
  { code: "zh-CN", nativeName: "简体中文", englishName: "Simplified Chinese", shortCode: "ZH" },
  { code: "es", nativeName: "Español", englishName: "Spanish", shortCode: "ES" },
  { code: "fr", nativeName: "Français", englishName: "French", shortCode: "FR" },
  { code: "pt-BR", nativeName: "Português (Brasil)", englishName: "Brazilian Portuguese", shortCode: "PT" },
  { code: "ru", nativeName: "Русский", englishName: "Russian", shortCode: "RU" },
  { code: "ar", nativeName: "العربية", englishName: "Arabic", shortCode: "AR" },
];

export const LOCALE_BY_CODE: Readonly<Record<SupportedLocale, LocaleInfo>> = Object.fromEntries(
  LOCALE_CATALOG.map((info) => [info.code, info]),
) as Readonly<Record<SupportedLocale, LocaleInfo>>;

/**
 * Normalizes any BCP 47 locale tag (such as "ko-KR", "zh-Hans", "pt", "en-US")
 * to one of Paseo's 9 supported canonical locales, falling back to "en".
 */
export function normalizeLocale(raw?: string | null): SupportedLocale {
  if (!raw || typeof raw !== "string") return "en";
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return "en";

  const exact = SUPPORTED_LOCALES.find(
    (candidate) => candidate.toLowerCase() === cleaned.toLowerCase(),
  );
  if (exact) return exact;

  const lower = cleaned.toLowerCase();
  if (lower.startsWith("ko")) return "ko";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("es")) return "es";
  if (lower.startsWith("fr")) return "fr";
  if (lower.startsWith("pt")) return "pt-BR";
  if (lower.startsWith("ru")) return "ru";
  if (lower.startsWith("ar")) return "ar";
  return "en";
}

export const DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES = 5;
export const SUBSESSION_FINISHED_TTL_PRESETS = [1, 3, 5, 15, 30, 60, 0] as const;

export const DEFAULT_AUTO_CLEANUP_ENABLED = false;
export const DEFAULT_AUTO_CLEANUP_AGE_HOURS = 24;
export const AUTO_CLEANUP_AGE_HOURS_PRESETS = [1, 6, 12, 24, 72, 168] as const;
export const DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES = 60;
export const AUTO_CLEANUP_INTERVAL_MINUTES_PRESETS = [15, 30, 60, 360, 1440] as const;
export const DEFAULT_AUTO_CLEANUP_KEEP_RECENT = 3;
export const AUTO_CLEANUP_KEEP_RECENT_PRESETS = [0, 3, 5, 10] as const;

export const TOKEN_EFFICIENCY_MODES = ["balanced", "compact", "full"] as const;
export type TokenEfficiencyMode = (typeof TOKEN_EFFICIENCY_MODES)[number];
export const DEFAULT_TOKEN_EFFICIENCY_MODE: TokenEfficiencyMode = "balanced";

export const REFERENCE_FILES_MODES = ["auto", "inline", "pointer"] as const;
export type ReferenceFilesMode = (typeof REFERENCE_FILES_MODES)[number];
export const DEFAULT_REFERENCE_FILES_MODE: ReferenceFilesMode = "auto";

export const DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL = true;

export const TeamForgeSettingsSchema = z.object({
  uiLanguage: z.enum(["auto", ...SUPPORTED_LOCALES]).default("auto"),
  promptLanguage: z.enum(["match-ui", ...SUPPORTED_LOCALES]).default("match-ui"),
  /**
   * Pre-packaged token-efficiency preset for system prompt injection:
   * - "balanced" (default): Orchestrator receives smart 1-2 line routing summaries per specialist
   *   (full specialist prompts are still auto-injected 100% into each subagent on open), plus
   *   the zero-loss execution protocol.
   * - "compact": Single compact roster table + on-demand pointer mode for reference files +
   *   zero-loss execution protocol for maximum token savings.
   * - "full": Legacy mode that inlines every specialist's full prompt and reference files into
   *   the orchestrator prompt.
   */
  tokenEfficiencyMode: z.enum(TOKEN_EFFICIENCY_MODES).default(DEFAULT_TOKEN_EFFICIENCY_MODE),
  /**
   * Controls how domainContext.files are injected into the orchestrator prompt:
   * - "auto": "pointer" in compact mode, "inline" in balanced/full modes.
   * - "inline": Always inline loaded file contents.
   * - "pointer": Always inject file path/size pointers so agents read files on demand.
   */
  referenceFilesMode: z.enum(REFERENCE_FILES_MODES).default(DEFAULT_REFERENCE_FILES_MODE),
  /**
   * Injects concise, zero-loss token-efficiency execution guidelines into orchestrators and
   * delegated subagents (selective reads, atomic briefs, compact evidence-based reporting).
   */
  injectTokenEfficiencyProtocol: z.boolean().default(DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL),
  /**
   * Minutes after which an unacknowledged finished subsession automatically settles into idle
   * (clearing its finished-attention indicator in Live Flow, Spotlight, and sidebar badges,
   * while keeping full session history intact). 0 disables auto-dismiss.
   */
  subsessionFinishedTtlMinutes: z
    .number()
    .int()
    .min(0)
    .max(1440)
    .default(DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES),
  /**
   * Opt-in periodic archiving of old, inactive specialist subsessions.
   * Off by default. Never archives orchestrators, handoffs, running tasks,
   * permission prompts, or error sessions.
   */
  autoCleanupSubsessions: z.boolean().default(DEFAULT_AUTO_CLEANUP_ENABLED),
  /** Archive inactive subsessions older than this many hours. */
  autoCleanupAgeHours: z
    .number()
    .int()
    .min(1)
    .max(720)
    .default(DEFAULT_AUTO_CLEANUP_AGE_HOURS),
  /** How often (in minutes) the periodic background cleanup sweep runs when enabled. */
  autoCleanupIntervalMinutes: z
    .number()
    .int()
    .min(5)
    .max(1440)
    .default(DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES),
  /** Always keep the newest N subsessions per workspace unarchived even if older than max age. */
  autoCleanupKeepRecentPerWorkspace: z
    .number()
    .int()
    .min(0)
    .max(50)
    .default(DEFAULT_AUTO_CLEANUP_KEEP_RECENT),
});

export type TeamForgeSettings = z.infer<typeof TeamForgeSettingsSchema>;

export const DEFAULT_TEAM_FORGE_SETTINGS: TeamForgeSettings = {
  uiLanguage: "auto",
  promptLanguage: "match-ui",
  tokenEfficiencyMode: DEFAULT_TOKEN_EFFICIENCY_MODE,
  referenceFilesMode: DEFAULT_REFERENCE_FILES_MODE,
  injectTokenEfficiencyProtocol: DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL,
  subsessionFinishedTtlMinutes: DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES,
  autoCleanupSubsessions: DEFAULT_AUTO_CLEANUP_ENABLED,
  autoCleanupAgeHours: DEFAULT_AUTO_CLEANUP_AGE_HOURS,
  autoCleanupIntervalMinutes: DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES,
  autoCleanupKeepRecentPerWorkspace: DEFAULT_AUTO_CLEANUP_KEEP_RECENT,
};

export interface ResolvedTokenEfficiencySettings {
  mode: TokenEfficiencyMode;
  rosterDetail: "summary" | "compact-table" | "full";
  referenceFilesMode: "inline" | "pointer";
  referenceFilesPreference: ReferenceFilesMode;
  injectExecutionProtocol: boolean;
}

export function resolveTokenEfficiencySettings(
  settings: Partial<TeamForgeSettings> | null | undefined,
): ResolvedTokenEfficiencySettings {
  const rawMode = settings?.tokenEfficiencyMode;
  const mode: TokenEfficiencyMode =
    rawMode === "balanced" || rawMode === "compact" || rawMode === "full"
      ? rawMode
      : DEFAULT_TOKEN_EFFICIENCY_MODE;

  const rawRefMode = settings?.referenceFilesMode;
  const referenceFilesPreference: ReferenceFilesMode =
    rawRefMode === "auto" || rawRefMode === "inline" || rawRefMode === "pointer"
      ? rawRefMode
      : DEFAULT_REFERENCE_FILES_MODE;

  const referenceFilesMode: "inline" | "pointer" =
    referenceFilesPreference === "auto"
      ? mode === "compact"
        ? "pointer"
        : "inline"
      : referenceFilesPreference;

  const rosterDetail: "summary" | "compact-table" | "full" =
    mode === "full" ? "full" : mode === "compact" ? "compact-table" : "summary";

  const injectExecutionProtocol =
    typeof settings?.injectTokenEfficiencyProtocol === "boolean"
      ? settings.injectTokenEfficiencyProtocol
      : DEFAULT_INJECT_TOKEN_EFFICIENCY_PROTOCOL;

  return {
    mode,
    rosterDetail,
    referenceFilesMode,
    referenceFilesPreference,
    injectExecutionProtocol,
  };
}

export function resolveSubsessionFinishedTtlMs(
  settings: Partial<TeamForgeSettings> | null | undefined,
): number {
  const minutes =
    typeof settings?.subsessionFinishedTtlMinutes === "number" &&
    Number.isFinite(settings.subsessionFinishedTtlMinutes)
      ? Math.max(0, Math.floor(settings.subsessionFinishedTtlMinutes))
      : DEFAULT_SUBSESSION_FINISHED_TTL_MINUTES;
  return minutes <= 0 ? 0 : minutes * 60_000;
}

export interface ResolvedAutoCleanupSettings {
  enabled: boolean;
  maxAgeHours: number;
  maxAgeMs: number;
  intervalMinutes: number;
  intervalMs: number;
  keepRecentPerWorkspace: number;
}

export function resolveAutoCleanupSettings(
  settings: Partial<TeamForgeSettings> | null | undefined,
): ResolvedAutoCleanupSettings {
  const enabled = settings?.autoCleanupSubsessions === true;
  const maxAgeHours =
    typeof settings?.autoCleanupAgeHours === "number" &&
    Number.isFinite(settings.autoCleanupAgeHours)
      ? Math.max(1, Math.min(720, Math.floor(settings.autoCleanupAgeHours)))
      : DEFAULT_AUTO_CLEANUP_AGE_HOURS;
  const intervalMinutes =
    typeof settings?.autoCleanupIntervalMinutes === "number" &&
    Number.isFinite(settings.autoCleanupIntervalMinutes)
      ? Math.max(5, Math.min(1440, Math.floor(settings.autoCleanupIntervalMinutes)))
      : DEFAULT_AUTO_CLEANUP_INTERVAL_MINUTES;
  const keepRecentPerWorkspace =
    typeof settings?.autoCleanupKeepRecentPerWorkspace === "number" &&
    Number.isFinite(settings.autoCleanupKeepRecentPerWorkspace)
      ? Math.max(0, Math.min(50, Math.floor(settings.autoCleanupKeepRecentPerWorkspace)))
      : DEFAULT_AUTO_CLEANUP_KEEP_RECENT;

  return {
    enabled,
    maxAgeHours,
    maxAgeMs: maxAgeHours * 3_600_000,
    intervalMinutes,
    intervalMs: intervalMinutes * 60_000,
    keepRecentPerWorkspace,
  };
}

export const teamForgeSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: TeamForgeSettingsSchema,
});

export function resolveUiLocale(
  uiLanguage: UiLanguagePreference | undefined,
  paseoLocale: string | undefined,
): SupportedLocale {
  if (!uiLanguage || uiLanguage === "auto") {
    return normalizeLocale(paseoLocale);
  }
  return normalizeLocale(uiLanguage);
}

/**
 * Resolves the optional target language for AI-generated prompts/briefings.
 * Returns undefined when the user wants standard English ("en") or auto-English.
 */
export function resolvePromptLocale(
  settings: Partial<TeamForgeSettings> | null | undefined,
  paseoLocale?: string,
): SupportedLocale {
  const promptPref = settings?.promptLanguage ?? "match-ui";
  if (promptPref !== "match-ui") {
    return normalizeLocale(promptPref);
  }
  if (settings?.uiLanguage && settings.uiLanguage !== "auto") {
    return normalizeLocale(settings.uiLanguage);
  }
  if (paseoLocale) {
    return normalizeLocale(paseoLocale);
  }
  return "en";
}
