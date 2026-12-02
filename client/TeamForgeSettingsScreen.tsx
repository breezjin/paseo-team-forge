import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  LOCALE_BY_CODE,
  LOCALE_CATALOG,
  SUBSESSION_FINISHED_TTL_PRESETS,
} from "../shared/settings";
import { useTeamForgeI18n } from "./i18n";
import { ActionButton, ErrorBanner, SectionCard, SourceBadge } from "./ui-parts";

export function TeamForgeSettingsScreen({ theme }: PluginSurfaceProps) {
  const i18n = useTeamForgeI18n();
  const [notice, setNotice] = useState<string | null>(null);

  const paseoNative = LOCALE_BY_CODE[i18n.paseoLocale].nativeName;
  const activeUiNative = LOCALE_BY_CODE[i18n.locale].nativeName;
  const formatTtlLabel = (minutes: number): string => {
    if (minutes <= 0) return i18n.t("settings.subsessionTtlNever");
    if (minutes === 60) return i18n.t("settings.subsessionTtlHour");
    return i18n.t("settings.subsessionTtlMinutes", { minutes });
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
