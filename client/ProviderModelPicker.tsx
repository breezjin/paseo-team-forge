import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { ProviderCatalogEntry } from "../shared/rpc";
import { useTeamForgeI18n } from "./i18n";
import { SourceBadge } from "./ui-parts";

export interface ProviderModelPickerProps {
  providers: ProviderCatalogEntry[];
  provider: string;
  model: string;
  onChange: (next: { provider: string; model: string }) => void;
  theme: PluginTheme;
  label?: string;
  compact?: boolean;
  allowInherit?: boolean;
  inheritLabel?: string;
  onInherit?: () => void;
}

function getDefaultModelId(entry: ProviderCatalogEntry): string {
  const defaultModel = entry.models.find((m) => m.isDefault) ?? entry.models[0];
  return defaultModel?.id ?? "";
}

export function ProviderModelPicker({
  providers,
  provider,
  model,
  onChange,
  theme,
  label,
  compact = false,
  allowInherit = false,
  inheritLabel,
  onInherit,
}: ProviderModelPickerProps) {
  const { t } = useTeamForgeI18n();
  const [modelListOpen, setModelListOpen] = useState(false);
  const [search, setSearch] = useState("");

  const resolvedLabel = label ?? t("picker.providerModel");
  const resolvedInheritLabel = inheritLabel ?? t("picker.inheritGlobal");

  const availableProviders = useMemo(() => {
    const ready = providers.filter((p) => p.enabled && p.status === "ready");
    return ready.length > 0 ? ready : providers.filter((p) => p.enabled);
  }, [providers]);

  const isInherited = allowInherit && !provider.trim() && !model.trim();
  const activeProviderEntry = useMemo(
    () =>
      availableProviders.find((p) => p.provider === provider) ??
      providers.find((p) => p.provider === provider),
    [availableProviders, providers, provider],
  );

  const activeModels = activeProviderEntry?.models ?? [];
  const activeModelOption = activeModels.find((m) => m.id === model);

  const isProviderMissing = !isInherited && provider.trim().length > 0 && !activeProviderEntry;
  const isModelMissing =
    !isInherited &&
    !isProviderMissing &&
    model.trim().length > 0 &&
    activeModels.length > 0 &&
    !activeModelOption;

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeModels;
    return activeModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        (m.description?.toLowerCase().includes(q) ?? false),
    );
  }, [activeModels, search]);

  const handleSelectProvider = (entry: ProviderCatalogEntry) => {
    const nextModel =
      entry.provider === provider && entry.models.some((m) => m.id === model)
        ? model
        : getDefaultModelId(entry);
    onChange({ provider: entry.provider, model: nextModel });
    setSearch("");
  };

  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 12,
            fontWeight: "600",
          }}
        >
          {resolvedLabel}
        </Text>
        {isProviderMissing || isModelMissing ? (
          <SourceBadge
            label={
              isProviderMissing
                ? t("picker.providerUnavailable", { provider })
                : t("picker.modelNotInProvider", { model, provider })
            }
            variant="warn"
            theme={theme}
          />
        ) : null}
      </View>

      {availableProviders.length === 0 ? (
        <View
          style={{
            backgroundColor: theme.colors.surface0,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            padding: 10,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {t("picker.noLiveProviders")}
          </Text>
        </View>
      ) : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {allowInherit ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={resolvedInheritLabel}
                onPress={() => {
                  setModelListOpen(false);
                  if (onInherit) {
                    onInherit();
                  } else {
                    onChange({ provider: "", model: "" });
                  }
                }}
                style={({ pressed }) => ({
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: isInherited ? theme.colors.accent : theme.colors.border,
                  backgroundColor: isInherited ? theme.colors.surface2 : theme.colors.surface0,
                  opacity: pressed ? 0.8 : 1,
                })}
              >
                <Text
                  style={{
                    color: isInherited ? theme.colors.foreground : theme.colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: isInherited ? "700" : "500",
                  }}
                >
                  {resolvedInheritLabel}
                </Text>
              </Pressable>
            ) : null}

            {availableProviders.map((entry) => {
              const selected = !isInherited && entry.provider === provider;
              return (
                <Pressable
                  key={entry.provider}
                  accessibilityRole="button"
                  accessibilityLabel={entry.label}
                  onPress={() => handleSelectProvider(entry)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <Text
                    style={{
                      color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: selected ? "700" : "500",
                    }}
                  >
                    {entry.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {!isInherited ? (
            <View style={{ gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("picker.selectModel")}
                onPress={() => setModelListOpen((open) => !open)}
                style={({ pressed }) => ({
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: modelListOpen ? theme.colors.accent : theme.colors.border,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <View style={{ flexShrink: 1, gap: 2 }}>
                  <Text
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 13,
                      fontWeight: "600",
                    }}
                  >
                    {activeModelOption?.label ?? (model || t("picker.selectModel"))}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {provider ? `${provider}/${model || "—"}` : t("picker.chooseProviderAbove")}
                  </Text>
                </View>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {modelListOpen
                    ? t("picker.closeList")
                    : t("picker.openModels", { count: activeModels.length })}
                </Text>
              </Pressable>

              {modelListOpen ? (
                <View
                  style={{
                    backgroundColor: theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: 8,
                    padding: 8,
                    gap: 8,
                  }}
                >
                  {activeModels.length > 6 ? (
                    <TextInput
                      value={search}
                      onChangeText={setSearch}
                      placeholder={t("picker.filterPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      style={{
                        backgroundColor: theme.colors.surface1,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        color: theme.colors.foreground,
                        fontSize: 12,
                      }}
                    />
                  ) : null}

                  {filteredModels.length === 0 ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, padding: 4 }}>
                      {activeModels.length === 0
                        ? t("picker.noModelsReported")
                        : t("picker.noModelsMatch")}
                    </Text>
                  ) : (
                    <ScrollView
                      nestedScrollEnabled
                      style={{ maxHeight: compact ? 180 : 220 }}
                      contentContainerStyle={{ gap: 4 }}
                    >
                      {filteredModels.map((option) => {
                        const selected = option.id === model;
                        return (
                          <Pressable
                            key={option.id}
                            accessibilityRole="button"
                            accessibilityLabel={option.label}
                            onPress={() => {
                              onChange({
                                provider: activeProviderEntry?.provider ?? provider,
                                model: option.id,
                              });
                              setModelListOpen(false);
                              setSearch("");
                            }}
                            style={({ pressed }) => ({
                              backgroundColor: selected
                                ? theme.colors.surface2
                                : theme.colors.surface1,
                              borderWidth: 1,
                              borderColor: selected ? theme.colors.accent : theme.colors.border,
                              borderRadius: 6,
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              gap: 2,
                              opacity: pressed ? 0.85 : 1,
                            })}
                          >
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 6,
                              }}
                            >
                              <Text
                                style={{
                                  color: theme.colors.foreground,
                                  fontSize: 12,
                                  fontWeight: selected ? "700" : "600",
                                  flexShrink: 1,
                                }}
                              >
                                {option.label}
                              </Text>
                              {option.isDefault ? (
                                <SourceBadge
                                  label={t("picker.defaultTag")}
                                  variant="good"
                                  theme={theme}
                                />
                              ) : null}
                            </View>
                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                              {option.id}
                            </Text>
                            {option.description ? (
                              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                                {option.description}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  )}
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}
