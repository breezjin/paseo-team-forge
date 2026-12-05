import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Pressable, Text, TextInput, View, type TextInputProps } from "react-native";
import type { MemberSource } from "../shared/schema";

export type BadgeVariant = MemberSource | "excluded" | "neutral" | "warn" | "good" | "accent";

export function SourceBadge({
  label,
  variant,
  theme,
}: {
  label: string;
  variant: BadgeVariant;
  theme: PluginTheme;
}) {
  const palette = (() => {
    switch (variant) {
      case "global":
        return {
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foregroundMuted,
        };
      case "override":
      case "warn":
        return {
          borderColor: theme.colors.statusWarning,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.statusWarning,
        };
      case "local":
      case "good":
        return {
          borderColor: theme.colors.statusSuccess,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.statusSuccess,
        };
      case "excluded":
        return {
          borderColor: theme.colors.statusDanger,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.statusDanger,
        };
      case "accent":
        return {
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.accent,
        };
      default:
        return {
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
        };
    }
  })();

  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: palette.borderColor,
        backgroundColor: palette.backgroundColor,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ color: palette.color, fontSize: 11, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

export function memberSourceLabel(source: MemberSource): string {
  switch (source) {
    case "global":
      return "[Global]";
    case "override":
      return "[Override]";
    case "local":
      return "[Local]";
  }
}

export function ActionButton({
  label,
  onPress,
  theme,
  variant = "secondary",
  disabled = false,
  compact = false,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  compact?: boolean;
}) {
  const colors = (() => {
    switch (variant) {
      case "primary":
        return {
          bg: theme.colors.accent,
          border: theme.colors.accent,
          text: theme.colors.accentForeground,
        };
      case "danger":
        return {
          bg: theme.colors.surface2,
          border: theme.colors.statusDanger,
          text: theme.colors.statusDanger,
        };
      default:
        return {
          bg: theme.colors.surface2,
          border: theme.colors.border,
          text: theme.colors.foreground,
        };
    }
  })();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: compact ? 10 : 14,
        paddingVertical: compact ? 6 : 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bg,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
        alignItems: "center",
        justifyContent: "center",
      })}
    >
      <Text style={{ color: colors.text, fontSize: compact ? 12 : 13, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function SectionCard({
  title,
  subtitle,
  trailing,
  theme,
  children,
}: {
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  theme: PluginTheme;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        padding: 14,
        gap: 12,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{subtitle}</Text>
          ) : null}
        </View>
        {trailing}
      </View>
      {children}
    </View>
  );
}

export function TextField({
  label,
  hint,
  value,
  onChangeText,
  placeholder,
  multiline = false,
  minHeight,
  editable = true,
  theme,
}: {
  label: string;
  hint?: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
  minHeight?: number;
  editable?: boolean;
  theme: PluginTheme;
}) {
  const inputProps: TextInputProps = {
    value,
    onChangeText,
    placeholder,
    placeholderTextColor: theme.colors.foregroundMuted,
    multiline,
    editable,
    autoCapitalize: "none",
    autoCorrect: false,
    textAlignVertical: multiline ? "top" : "center",
  };

  return (
    <View style={{ gap: 4, flex: 1 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {label}
      </Text>
      {hint ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{hint}</Text>
      ) : null}
      <TextInput
        {...inputProps}
        style={{
          color: editable ? theme.colors.foreground : theme.colors.foregroundMuted,
          backgroundColor: editable ? theme.colors.surface2 : theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: multiline ? 8 : 7,
          fontSize: 13,
          minHeight: multiline ? (minHeight ?? 84) : undefined,
        }}
      />
    </View>
  );
}

export function WarningBanner({
  warnings,
  theme,
  title = "Warnings",
}: {
  warnings: readonly string[];
  theme: PluginTheme;
  title?: string;
}) {
  if (warnings.length === 0) return null;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
        borderRadius: 8,
        padding: 12,
        gap: 4,
      }}
    >
      <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "700" }}>
        {title} ({warnings.length})
      </Text>
      {warnings.map((warning, idx) => (
        <Text key={`${idx}-${warning}`} style={{ color: theme.colors.foreground, fontSize: 12 }}>
          • {warning}
        </Text>
      ))}
    </View>
  );
}

export function ToggleSwitch({
  value,
  onValueChange,
  theme,
  onLabel,
  offLabel,
  disabled = false,
  accessibilityLabel,
}: {
  value: boolean;
  onValueChange: (next: boolean) => void;
  theme: PluginTheme;
  onLabel?: string;
  offLabel?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const statusText = value ? onLabel : offLabel;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel ?? statusText}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      {statusText ? (
        <Text
          style={{
            color: value ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
            fontSize: 12,
            fontWeight: "700",
          }}
        >
          {statusText}
        </Text>
      ) : null}
      <View
        style={{
          width: 44,
          height: 24,
          borderRadius: 999,
          paddingHorizontal: 2,
          borderWidth: 1,
          borderColor: value ? theme.colors.statusSuccess : theme.colors.border,
          backgroundColor: value ? theme.colors.statusSuccess : theme.colors.surface0,
          justifyContent: "center",
          alignItems: value ? "flex-end" : "flex-start",
        }}
      >
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: value ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          }}
        />
      </View>
    </Pressable>
  );
}

export function ToggleRow({
  title,
  description,
  value,
  onValueChange,
  theme,
  onLabel,
  offLabel,
  badge,
  action,
  disabled = false,
}: {
  title: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  theme: PluginTheme;
  onLabel?: string;
  offLabel?: string;
  badge?: ReactNode;
  action?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <View
      style={{
        backgroundColor: value ? theme.colors.surface2 : theme.colors.surface0,
        borderWidth: 1,
        borderColor: value ? theme.colors.statusSuccess : theme.colors.border,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
      }}
    >
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={title}
        accessibilityState={{ checked: value, disabled }}
        disabled={disabled}
        onPress={() => onValueChange(!value)}
        style={{ flex: 1, minWidth: 180, gap: 3, opacity: disabled ? 0.55 : 1 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {title}
          </Text>
          {badge}
        </View>
        {description ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
            {description}
          </Text>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {action}
        <ToggleSwitch
          value={value}
          onValueChange={onValueChange}
          onLabel={onLabel}
          offLabel={offLabel}
          disabled={disabled}
          accessibilityLabel={title}
          theme={theme}
        />
      </View>
    </View>
  );
}

export function ErrorBanner({
  message,
  theme,
}: {
  message: string | null;
  theme: PluginTheme;
}) {
  if (!message) return null;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
        borderRadius: 8,
        padding: 12,
      }}
    >
      <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
        {message}
      </Text>
    </View>
  );
}
