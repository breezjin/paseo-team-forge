import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { ScrollView, Text, View } from "react-native";
import { handoffOrchestratorRpc } from "../shared/rpc";
import { LanguagePickerBar } from "./LanguagePickerBar";
import { SessionDashboardView } from "./SessionDashboardView";
import { useTeamForgeI18n } from "./i18n";
import { ErrorBanner } from "./ui-parts";

export function SessionDashboardScreen({
  theme,
  layout,
  navigation,
}: PluginScreenProps) {
  const i18n = useTeamForgeI18n();
  const { t } = i18n;
  const toast = useToast();
  const handoffRpc = useRpc(handoffOrchestratorRpc);

  const compact = layout.compact;

  const handoffMutation = useMutation({
    mutationFn: ({ agentId, workspaceId }: { agentId: string; workspaceId: string }) =>
      handoffRpc({ workspaceId, sourceAgentId: agentId }),
    onSuccess: (res) => {
      toast.show(t("handoff.toastSuccess", { title: res.title }), { variant: "success" });
      if (res.newAgentId && navigation?.openAgent) {
        navigation.openAgent({ agentId: res.newAgentId });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{
        padding: compact ? 14 : 20,
        gap: 16,
        maxWidth: 1440,
        width: "100%",
        alignSelf: "center",
        paddingBottom: 32,
      }}
    >
      {/* Screen Header */}
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "flex-start" : "center",
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.accent,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="Activity" size={18} color={theme.colors.accent} />
          </View>
          <View style={{ gap: 2, flexShrink: 1 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 19, fontWeight: "800" }}>
              {t("dashboard.title")}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {t("dashboard.subtitle")}
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <LanguagePickerBar i18n={i18n} theme={theme} compact={compact} />
        </View>
      </View>

      {handoffMutation.error ? (
        <ErrorBanner
          message={
            handoffMutation.error instanceof Error
              ? handoffMutation.error.message
              : String(handoffMutation.error)
          }
          theme={theme}
        />
      ) : null}

      <SessionDashboardView
        theme={theme}
        compact={compact}
        onOpenAgent={
          navigation?.openAgent
            ? (agentId) => navigation.openAgent({ agentId })
            : undefined
        }
        onOpenWorkspace={
          navigation?.openWorkspace
            ? (wsId) => navigation.openWorkspace({ workspaceId: wsId })
            : undefined
        }
        onRequestHandoff={(agentId, wsId) =>
          handoffMutation.mutate({ agentId, workspaceId: wsId })
        }
      />
    </ScrollView>
  );
}
