import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { LOCALE_BY_CODE, LOCALE_CATALOG } from "../shared/settings";
import type { TeamForgeI18nState } from "./i18n";

export function LanguagePickerBar({
  i18n,
  theme,
  compact = false,
}: {
  i18n: TeamForgeI18nState;
  theme: PluginTheme;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);

  const currentInfo = LOCALE_BY_CODE[i18n.locale];
  const paseoInfo = LOCALE_BY_CODE[i18n.paseoLocale];
  const buttonLabel = compact
    ? currentInfo.shortCode
    : i18n.uiLanguage === "auto"
      ? `${currentInfo.shortCode} · ${currentInfo.nativeName} (Paseo)`
      : `${currentInfo.shortCode} · ${currentInfo.nativeName}`;

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          onPress={() => setOpen((prev) => !prev)}
          disabled={i18n.saving}
          style={{
            backgroundColor: open ? theme.colors.surface2 : theme.colors.surface1,
            borderColor: open ? theme.colors.accent : theme.colors.border,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            opacity: i18n.saving ? 0.6 : 1,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {buttonLabel} {open ? "▲" : "▼"}
          </Text>
        </Pressable>
      </View>

      {open ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 10,
            padding: 10,
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {i18n.t("settings.uiLanguageTitle")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Pressable
              onPress={async () => {
                await i18n.setUiLanguage("auto");
                setOpen(false);
              }}
              style={{
                backgroundColor:
                  i18n.uiLanguage === "auto" ? theme.colors.accent : theme.colors.surface0,
                borderColor:
                  i18n.uiLanguage === "auto" ? theme.colors.accent : theme.colors.border,
                borderWidth: 1,
                borderRadius: 6,
                paddingHorizontal: 9,
                paddingVertical: 5,
              }}
            >
              <Text
                style={{
                  color:
                    i18n.uiLanguage === "auto"
                      ? theme.colors.accentForeground
                      : theme.colors.foreground,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {i18n.t("common.followPaseo", { language: paseoInfo.nativeName })}
              </Text>
            </Pressable>

            {LOCALE_CATALOG.map((item) => {
              const selected = i18n.uiLanguage === item.code;
              return (
                <Pressable
                  key={item.code}
                  onPress={async () => {
                    await i18n.setUiLanguage(item.code);
                    setOpen(false);
                  }}
                  style={{
                    backgroundColor: selected ? theme.colors.accent : theme.colors.surface0,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 6,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                  }}
                >
                  <Text
                    style={{
                      color: selected ? theme.colors.accentForeground : theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    {item.nativeName}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
}
