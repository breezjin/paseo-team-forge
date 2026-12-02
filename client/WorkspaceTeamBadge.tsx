import {
  useAgents,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import {
  hasEffectiveAttention,
  isPendingFinishedSubsession,
} from "../shared/dashboard";
import { useTeamForgeI18n } from "./i18n";

const SUBSESSION_EXPIRY_POLL_MS = 30_000;

export function WorkspaceTeamBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t, subsessionFinishedTtlMs } = useTeamForgeI18n();
  const [expiryNowMs, setExpiryNowMs] = useState(() => Date.now());

  const runningFilter = useMemo(
    () => ({
      where: (a: { workspaceId?: string | null; status: string }) =>
        a.workspaceId === workspaceId &&
        (a.status === "running" || a.status === "initializing"),
    }),
    [workspaceId],
  );

  const attentionFilter = useMemo(
    () => ({
      where: (a: {
        workspaceId?: string | null;
        status: string;
        requiresAttention?: boolean;
        attentionReason?: string | null;
        parentAgentId?: string | null;
        labels?: Readonly<Record<string, string>>;
        lastActivityAt?: string | null;
        updatedAt?: string | null;
      }) =>
        a.workspaceId === workspaceId &&
        hasEffectiveAttention(a, subsessionFinishedTtlMs, expiryNowMs),
    }),
    [workspaceId, subsessionFinishedTtlMs, expiryNowMs],
  );

  const pendingFinishedFilter = useMemo(
    () => ({
      where: (a: {
        workspaceId?: string | null;
        status: string;
        requiresAttention?: boolean;
        attentionReason?: string | null;
        parentAgentId?: string | null;
        labels?: Readonly<Record<string, string>>;
        lastActivityAt?: string | null;
        updatedAt?: string | null;
      }) =>
        a.workspaceId === workspaceId &&
        isPendingFinishedSubsession(a, subsessionFinishedTtlMs, expiryNowMs),
    }),
    [workspaceId, subsessionFinishedTtlMs, expiryNowMs],
  );

  const runningRefs = useAgents(runningFilter);
  const attentionRefs = useAgents(attentionFilter);
  const pendingFinishedRefs = useAgents(pendingFinishedFilter);

  useEffect(() => {
    if (pendingFinishedRefs.length === 0 || subsessionFinishedTtlMs <= 0) {
      return;
    }
    const timer = setInterval(() => {
      setExpiryNowMs(Date.now());
    }, SUBSESSION_EXPIRY_POLL_MS);
    return () => clearInterval(timer);
  }, [pendingFinishedRefs.length, subsessionFinishedTtlMs]);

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
