import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { cleanupSubsessionsRpc, type CleanupSubsessionsResult } from "../shared/rpc";
import {
  AUTO_CLEANUP_AGE_HOURS_PRESETS,
  AUTO_CLEANUP_INTERVAL_MINUTES_PRESETS,
  AUTO_CLEANUP_KEEP_RECENT_PRESETS,
  LOCALE_BY_CODE,
  LOCALE_CATALOG,
  REFERENCE_FILES_MODES,
  SUBSESSION_FINISHED_TTL_PRESETS,
  TOKEN_EFFICIENCY_MODES,
  type ReferenceFilesMode,
  type TokenEfficiencyMode,
} from "../shared/settings";
import { useTeamForgeI18n } from "./i18n";
import {
  ActionButton,
  ErrorBanner,
  SectionCard,
  SourceBadge,
  ToggleRow,
  ToggleSwitch,
} from "./ui-parts";

export function TeamForgeSettingsScreen({ theme }: PluginSurfaceProps) {
  const i18n = useTeamForgeI18n();
  const runCleanupRpc = useRpc(cleanupSubsessionsRpc);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [cleanupResult, setCleanupResult] = useState<CleanupSubsessionsResult | null>(null);

  const paseoNative = LOCALE_BY_CODE[i18n.paseoLocale].nativeName;
  const activeUiNative = LOCALE_BY_CODE[i18n.locale].nativeName;
  const formatTtlLabel = (minutes: number): string => {
    if (minutes <= 0) return i18n.t("settings.subsessionTtlNever");
    if (minutes === 60) return i18n.t("settings.subsessionTtlHour");
    return i18n.t("settings.subsessionTtlMinutes", { minutes });
  };
  const formatAgeHoursLabel = (hours: number): string => {
    if (hours >= 24 && hours % 24 === 0) {
      return i18n.t("settings.autoCleanupDays", { days: hours / 24 });
    }
    return i18n.t("settings.autoCleanupHours", { hours });
  };
  const formatIntervalLabel = (minutes: number): string => {
    if (minutes >= 1440) return i18n.t("settings.autoCleanupEveryDay");
    if (minutes >= 60 && minutes % 60 === 0) {
      return i18n.t("settings.autoCleanupEveryHours", { hours: minutes / 60 });
    }
    return i18n.t("settings.autoCleanupEveryMinutes", { minutes });
  };
  const formatKeepCountLabel = (count: number): string => {
    if (count <= 0) return i18n.t("settings.autoCleanupKeepNone");
    return i18n.t("settings.autoCleanupKeepCount", { count });
  };
  const formatTokenModeLabel = (mode: TokenEfficiencyMode): string => {
    if (mode === "compact") return i18n.t("settings.tokenModeCompact");
    if (mode === "full") return i18n.t("settings.tokenModeFull");
    return i18n.t("settings.tokenModeBalanced");
  };
  const formatTokenModeDesc = (mode: TokenEfficiencyMode): string => {
    if (mode === "compact") return i18n.t("settings.tokenModeCompactDesc");
    if (mode === "full") return i18n.t("settings.tokenModeFullDesc");
    return i18n.t("settings.tokenModeBalancedDesc");
  };
  const formatRefFilesModeLabel = (mode: ReferenceFilesMode): string => {
    if (mode === "inline") return i18n.t("settings.refFilesInline");
    if (mode === "pointer") return i18n.t("settings.refFilesPointer");
    return i18n.t("settings.refFilesAuto");
  };

  const executeManualCleanup = async (dryRun: boolean) => {
    setCleanupBusy(true);
    setCleanupError(null);
    try {
      const result = await runCleanupRpc({ dryRun });
      setCleanupResult(result);
    } catch (error) {
      setCleanupError(error instanceof Error ? error.message : String(error));
    } finally {
      setCleanupBusy(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 860 }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 19, fontWeight: "700" }}>
          {i18n.t("settings.title")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {i18n.t("settings.subtitle")}
        </Text>
      </View>

      {i18n.settingsError ? (
        <ErrorBanner
          message={i18n.t("settings.loadError", { error: i18n.settingsError })}
          theme={theme}
        />
      ) : null}

      {i18n.saveError ? <ErrorBanner message={i18n.saveError} theme={theme} /> : null}

      {notice ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.accent,
            borderWidth: 1,
            borderRadius: 8,
            padding: 10,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {notice}
          </Text>
        </View>
      ) : null}

      <SectionCard
        title={i18n.t("settings.uiLanguageTitle")}
        subtitle={i18n.t("settings.uiLanguageSubtitle")}
        trailing={<SourceBadge label={activeUiNative} variant="accent" theme={theme} />}
        theme={theme}
      >
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {i18n.t("settings.paseoDetected", {
            language: `${paseoNative} (${i18n.paseoLocale})`,
          })}
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton
            label={i18n.t("common.followPaseo", { language: paseoNative })}
            variant={i18n.uiLanguage === "auto" ? "primary" : "secondary"}
            compact
            disabled={i18n.saving || i18n.settingsStatus !== "ready"}
            theme={theme}
            onPress={async () => {
              const ok = await i18n.setUiLanguage("auto");
              if (ok) setNotice(i18n.t("settings.savedBanner"));
            }}
          />

          {LOCALE_CATALOG.map((item) => (
            <ActionButton
              key={item.code}
              label={`${item.nativeName} (${item.code})`}
              variant={i18n.uiLanguage === item.code ? "primary" : "secondary"}
              compact
              disabled={i18n.saving || i18n.settingsStatus !== "ready"}
              theme={theme}
              onPress={async () => {
                const ok = await i18n.setUiLanguage(item.code);
                if (ok) setNotice(i18n.t("settings.savedBanner"));
              }}
            />
          ))}
        </View>
      </SectionCard>

      <SectionCard
        title={i18n.t("settings.promptLanguageTitle")}
        subtitle={i18n.t("settings.promptLanguageSubtitle")}
        trailing={
          <SourceBadge
            label={LOCALE_BY_CODE[i18n.effectivePromptLocale].nativeName}
            variant="accent"
            theme={theme}
          />
        }
        theme={theme}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton
            label={i18n.t("settings.matchUiLanguage", { language: activeUiNative })}
            variant={i18n.promptLanguage === "match-ui" ? "primary" : "secondary"}
            compact
            disabled={i18n.saving || i18n.settingsStatus !== "ready"}
            theme={theme}
            onPress={async () => {
              const ok = await i18n.setPromptLanguage("match-ui");
              if (ok) setNotice(i18n.t("settings.savedBanner"));
            }}
          />

          {LOCALE_CATALOG.map((item) => (
            <ActionButton
              key={item.code}
              label={`${item.nativeName} (${item.code})`}
              variant={i18n.promptLanguage === item.code ? "primary" : "secondary"}
              compact
              disabled={i18n.saving || i18n.settingsStatus !== "ready"}
              theme={theme}
              onPress={async () => {
                const ok = await i18n.setPromptLanguage(item.code);
                if (ok) setNotice(i18n.t("settings.savedBanner"));
              }}
            />
          ))}
        </View>
      </SectionCard>

      <SectionCard
        title={i18n.t("settings.tokenEfficiencyTitle")}
        subtitle={i18n.t("settings.tokenEfficiencySubtitle")}
        trailing={
          <SourceBadge
            label={formatTokenModeLabel(i18n.tokenEfficiency.mode)}
            variant={i18n.tokenEfficiency.mode === "full" ? "neutral" : "good"}
            theme={theme}
          />
        }
        theme={theme}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {TOKEN_EFFICIENCY_MODES.map((mode) => (
            <ActionButton
              key={mode}
              label={formatTokenModeLabel(mode)}
              variant={i18n.tokenEfficiency.mode === mode ? "primary" : "secondary"}
              compact
              disabled={i18n.saving || i18n.settingsStatus !== "ready"}
              theme={theme}
              onPress={async () => {
                const ok = await i18n.setTokenEfficiencyMode(mode);
                if (ok) setNotice(i18n.t("settings.savedBanner"));
              }}
            />
          ))}
        </View>

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
          {formatTokenModeDesc(i18n.tokenEfficiency.mode)}
        </Text>

        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {i18n.t("settings.refFilesModeLabel")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {REFERENCE_FILES_MODES.map((mode) => (
              <ActionButton
                key={mode}
                label={formatRefFilesModeLabel(mode)}
                variant={
                  i18n.tokenEfficiency.referenceFilesPreference === mode ? "primary" : "secondary"
                }
                compact
                disabled={i18n.saving || i18n.settingsStatus !== "ready"}
                theme={theme}
                onPress={async () => {
                  const ok = await i18n.setReferenceFilesMode(mode);
                  if (ok) setNotice(i18n.t("settings.savedBanner"));
                }}
              />
            ))}
          </View>
        </View>

        <ToggleRow
          title={i18n.t("settings.efficiencyProtocolLabel")}
          description={i18n.t("settings.efficiencyProtocolHint")}
          value={i18n.tokenEfficiency.injectExecutionProtocol}
          onLabel={i18n.t("settings.autoCleanupOn")}
          offLabel={i18n.t("settings.autoCleanupOff")}
          disabled={i18n.saving || i18n.settingsStatus !== "ready"}
          theme={theme}
          onValueChange={async (next) => {
            const ok = await i18n.setInjectTokenEfficiencyProtocol(next);
            if (ok) setNotice(i18n.t("settings.savedBanner"));
          }}
        />
      </SectionCard>

      <SectionCard
        title={i18n.t("settings.subsessionTtlTitle")}
        subtitle={i18n.t("settings.subsessionTtlSubtitle")}
        trailing={
          <SourceBadge
            label={formatTtlLabel(i18n.subsessionFinishedTtlMinutes)}
            variant={i18n.subsessionFinishedTtlMinutes > 0 ? "accent" : "neutral"}
            theme={theme}
          />
        }
        theme={theme}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {SUBSESSION_FINISHED_TTL_PRESETS.map((minutes) => (
            <ActionButton
              key={minutes}
              label={formatTtlLabel(minutes)}
              variant={
                i18n.subsessionFinishedTtlMinutes === minutes ? "primary" : "secondary"
              }
              compact
              disabled={i18n.saving || i18n.settingsStatus !== "ready"}
              theme={theme}
              onPress={async () => {
                const ok = await i18n.setSubsessionFinishedTtlMinutes(minutes);
                if (ok) setNotice(i18n.t("settings.savedBanner"));
              }}
            />
          ))}
        </View>
      </SectionCard>

      <SectionCard
        title={i18n.t("settings.autoCleanupTitle")}
        subtitle={i18n.t("settings.autoCleanupSubtitle")}
        trailing={
          <ToggleSwitch
            value={i18n.autoCleanup.enabled}
            onLabel={i18n.t("settings.autoCleanupOn")}
            offLabel={i18n.t("settings.autoCleanupOff")}
            accessibilityLabel={i18n.t("settings.autoCleanupTitle")}
            disabled={i18n.saving || i18n.settingsStatus !== "ready"}
            theme={theme}
            onValueChange={async (nextEnabled) => {
              const ok = await i18n.setAutoCleanupEnabled(nextEnabled);
              if (ok) setNotice(i18n.t("settings.savedBanner"));
            }}
          />
        }
        theme={theme}
      >
        <View style={{ gap: 6, opacity: i18n.autoCleanup.enabled ? 1 : 0.55 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {i18n.t("settings.autoCleanupAgeLabel")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {AUTO_CLEANUP_AGE_HOURS_PRESETS.map((hours) => (
              <ActionButton
                key={hours}
                label={formatAgeHoursLabel(hours)}
                variant={i18n.autoCleanup.maxAgeHours === hours ? "primary" : "secondary"}
                compact
                disabled={i18n.saving || i18n.settingsStatus !== "ready"}
                theme={theme}
                onPress={async () => {
                  const ok = await i18n.setAutoCleanupAgeHours(hours);
                  if (ok) setNotice(i18n.t("settings.savedBanner"));
                }}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: 6, opacity: i18n.autoCleanup.enabled ? 1 : 0.55 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {i18n.t("settings.autoCleanupIntervalLabel")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {AUTO_CLEANUP_INTERVAL_MINUTES_PRESETS.map((minutes) => (
              <ActionButton
                key={minutes}
                label={formatIntervalLabel(minutes)}
                variant={i18n.autoCleanup.intervalMinutes === minutes ? "primary" : "secondary"}
                compact
                disabled={i18n.saving || i18n.settingsStatus !== "ready"}
                theme={theme}
                onPress={async () => {
                  const ok = await i18n.setAutoCleanupIntervalMinutes(minutes);
                  if (ok) setNotice(i18n.t("settings.savedBanner"));
                }}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: 6, opacity: i18n.autoCleanup.enabled ? 1 : 0.55 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {i18n.t("settings.autoCleanupKeepLabel")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {AUTO_CLEANUP_KEEP_RECENT_PRESETS.map((count) => (
              <ActionButton
                key={count}
                label={formatKeepCountLabel(count)}
                variant={
                  i18n.autoCleanup.keepRecentPerWorkspace === count ? "primary" : "secondary"
                }
                compact
                disabled={i18n.saving || i18n.settingsStatus !== "ready"}
                theme={theme}
                onPress={async () => {
                  const ok = await i18n.setAutoCleanupKeepRecentPerWorkspace(count);
                  if (ok) setNotice(i18n.t("settings.savedBanner"));
                }}
              />
            ))}
          </View>
        </View>

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
          {i18n.t("settings.autoCleanupSafetyNote")}
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
          <ActionButton
            label={
              cleanupBusy
                ? i18n.t("settings.autoCleanupRunning")
                : i18n.t("settings.autoCleanupPreview")
            }
            variant="secondary"
            compact
            disabled={cleanupBusy}
            theme={theme}
            onPress={() => void executeManualCleanup(true)}
          />
          <ActionButton
            label={
              cleanupBusy
                ? i18n.t("settings.autoCleanupRunning")
                : i18n.t("settings.autoCleanupRunNow")
            }
            variant="primary"
            compact
            disabled={cleanupBusy}
            theme={theme}
            onPress={() => void executeManualCleanup(false)}
          />
        </View>

        {cleanupError ? <ErrorBanner message={cleanupError} theme={theme} /> : null}

        {cleanupResult ? (
          <View
            style={{
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              padding: 10,
              gap: 4,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {cleanupResult.dryRun
                ? cleanupResult.candidateCount > 0
                  ? i18n.t("settings.autoCleanupPreviewFound", {
                      count: cleanupResult.candidateCount,
                      scanned: cleanupResult.scannedCount,
                    })
                  : i18n.t("settings.autoCleanupPreviewNone", {
                      scanned: cleanupResult.scannedCount,
                    })
                : cleanupResult.archivedCount > 0
                  ? i18n.t("settings.autoCleanupDone", {
                      archived: cleanupResult.archivedCount,
                      candidates: cleanupResult.candidateCount,
                    })
                  : i18n.t("settings.autoCleanupDoneNone")}
            </Text>
            {cleanupResult.candidates.slice(0, 5).map((item) => (
              <Text
                key={item.id}
                numberOfLines={1}
                style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}
              >
                • {item.title} ({item.status})
              </Text>
            ))}
            {cleanupResult.lastAutoRunAt ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {i18n.t("settings.autoCleanupLastAuto", {
                  time: new Date(cleanupResult.lastAutoRunAt).toLocaleString(),
                  count: cleanupResult.lastAutoArchivedCount,
                })}
              </Text>
            ) : null}
          </View>
        ) : null}
      </SectionCard>

      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <ActionButton
          label={i18n.t("common.resetDefaults")}
          compact
          disabled={i18n.saving}
          theme={theme}
          onPress={async () => {
            const ok = await i18n.resetPreferences();
            if (ok) setNotice(i18n.t("settings.resetBanner"));
          }}
        />
      </View>
    </ScrollView>
  );
}
