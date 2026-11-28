import {
  useAgents,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useTeamForgeI18n } from "./i18n";

export function WorkspaceTeamBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useTeamForgeI18n();

  const runningRefs = useAgents({
    where: (a) =>
      a.workspaceId === workspaceId &&
      (a.status === "running" || a.status === "initializing"),
  });

  const attentionRefs = useAgents({
    where: (a) =>
      a.workspaceId === workspaceId &&
      a.status !== "closed" &&
      (a.requiresAttention || a.status === "error"),
  });

  if (runningRefs.length === 0 && attentionRefs.length === 0) {
    return null;
  }

  if (attentionRefs.length > 0) {
    return (
      <WorkspaceRowBadge
        icon="AlertTriangle"
        tone="warning"
        label={t("dashboard.badgeAttention", { count: attentionRefs.length })}
      />
    );
  }

  return (
    <WorkspaceRowBadge
      icon="Activity"
      tone="info"
      label={t("dashboard.badgeRunning", { count: runningRefs.length })}
    />
  );
}
