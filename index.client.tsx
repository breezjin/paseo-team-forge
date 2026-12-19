import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ComposerHandoffToggle } from "./client/ComposerHandoffToggle";
import { GlobalTeamsScreen } from "./client/GlobalTeamsScreen";
import { NewWorkspaceTeamField } from "./client/NewWorkspaceTeamField";
import { SessionDashboardScreen } from "./client/SessionDashboardScreen";
import { teamForgeMessages, useTeamForgeI18n } from "./client/i18n";
import { TeamForgeSettingsScreen } from "./client/TeamForgeSettingsScreen";
import { WorkspaceTeamBadge } from "./client/WorkspaceTeamBadge";
import { WorkspaceTeamPanel } from "./client/WorkspaceTeamPanel";
import { handoffOrchestratorRpc } from "./shared/rpc";

const GLOBAL_TEAMS_SCREEN_ID = "global-teams";
const SESSION_DASHBOARD_SCREEN_ID = "session-dashboard";
const LANGUAGE_SETTINGS_SCREEN_ID = "team-forge-language";
const WORKSPACE_PANEL_ID = "team-forge-panel";

function TeamForgeSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const { t } = useTeamForgeI18n();
  return (
    <>
      <SidebarRow
        id="teams"
        icon="Users"
        label={t("nav.pluginName")}
        active={currentScreen?.screenId === GLOBAL_TEAMS_SCREEN_ID}
        onPress={() => openScreen({ screenId: GLOBAL_TEAMS_SCREEN_ID })}
      />
      <SidebarRow
        id="dashboard"
        icon="Activity"
        label={t("nav.dashboardTitle")}
        active={currentScreen?.screenId === SESSION_DASHBOARD_SCREEN_ID}
        onPress={() => openScreen({ screenId: SESSION_DASHBOARD_SCREEN_ID })}
      />
    </>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({
    id: GLOBAL_TEAMS_SCREEN_ID,
    title: teamForgeMessages.message("nav.pluginName"),
    Component: GlobalTeamsScreen,
  });

  client.addScreen({
    id: SESSION_DASHBOARD_SCREEN_ID,
    title: teamForgeMessages.message("nav.dashboardTitle"),
    Component: SessionDashboardScreen,
  });

  client.addScreen({
    id: LANGUAGE_SETTINGS_SCREEN_ID,
    title: teamForgeMessages.message("nav.settingsTitle"),
    Component: TeamForgeSettingsScreen,
  });

  client.addSettingsScreen({
    id: LANGUAGE_SETTINGS_SCREEN_ID,
    title: teamForgeMessages.message("nav.settingsTitle"),
    icon: "Globe",
    Component: TeamForgeSettingsScreen,
  });

  client.addSidebarHeaderItem({
    id: "team-forge",
    title: teamForgeMessages.message("nav.pluginName"),
    Component: TeamForgeSidebarItem,
  });

  client.addWorkspacePanel({
    id: WORKSPACE_PANEL_ID,
    title: teamForgeMessages.message("nav.pluginName"),
    icon: "Layers",
    locations: ["workspace", "explorer"],
    Component: WorkspaceTeamPanel,
  });

  // Live active/attention badge on each workspace row in the Paseo sidebar
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    client.addWorkspaceRowBadgeItem({
      id: "team-forge-live-badge",
      title: teamForgeMessages.message("nav.dashboardTitle"),
      icon: "Activity",
      Component: WorkspaceTeamBadge,
    });
  }

  // Optional Team Forge template selector on Paseo's New workspace screen
  if (typeof client.addNewWorkspaceItem === "function") {
    client.addNewWorkspaceItem({
      id: "team-forge-team",
      Component: NewWorkspaceTeamField,
    });
  }

  // Optional per-agent composer toggle for Orchestrator Handoff
  client.addComposerItem({
    id: "team-forge-handoff",
    Component: ComposerHandoffToggle,
  });

  // Slash command inside any running agent chat: /team-handoff [optional focus]
  client.addSlashCommand({
    name: "team-handoff",
    context: "agent",
    description: teamForgeMessages.message("nav.slashHandoffDesc"),
    argumentHint: teamForgeMessages.message("nav.slashHandoffHint"),
    async onSubmit({ agent, workspace, args, rpc, openPanel }) {
      await rpc(handoffOrchestratorRpc, {
        workspaceId: workspace.id,
        sourceAgentId: agent.id,
        ...(args.trim() ? { task: args.trim() } : {}),
        briefingMode: "auto",
      });
      openPanel(WORKSPACE_PANEL_ID);
    },
  });

  // Slash command inside any running agent chat: /team-reset [optional next focus]
  client.addSlashCommand({
    name: "team-reset",
    context: "agent",
    description: teamForgeMessages.message("nav.slashResetDesc"),
    argumentHint: teamForgeMessages.message("nav.slashResetHint"),
    async onSubmit({ agent, workspace, args, rpc, openPanel }) {
      await rpc(handoffOrchestratorRpc, {
        workspaceId: workspace.id,
        sourceAgentId: agent.id,
        ...(args.trim() ? { task: args.trim() } : {}),
        briefingMode: "reset",
        archiveSource: true,
        archiveSubsessions: true,
      });
      openPanel(WORKSPACE_PANEL_ID);
    },
  });

  client.addCommandCenterItem({
    id: "open-global-teams",
    title: teamForgeMessages.message("nav.cmdOpenGlobalTeams"),
    icon: "Users",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: GLOBAL_TEAMS_SCREEN_ID });
    },
  });

  client.addCommandCenterItem({
    id: "open-session-dashboard",
    title: teamForgeMessages.message("nav.cmdOpenDashboard"),
    icon: "Activity",
    keywords: ["dashboard", "session", "monitor", "live", "대시보드", "세션"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: SESSION_DASHBOARD_SCREEN_ID });
    },
  });

  client.addCommandCenterItem({
    id: "open-language-settings",
    title: teamForgeMessages.message("nav.cmdOpenSettings"),
    icon: "Globe",
    keywords: ["language", "locale", "i18n", "언어", "言語", "语言", "idioma", "langue"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: LANGUAGE_SETTINGS_SCREEN_ID });
    },
  });

  client.addCommandCenterItem({
    id: "open-workspace-team",
    title: teamForgeMessages.message("nav.cmdOpenWorkspacePanel"),
    icon: "Layers",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(WORKSPACE_PANEL_ID);
    },
  });

  client.addCommandCenterItem({
    id: "handoff-running-orchestrator",
    title: teamForgeMessages.message("nav.cmdHandoffOrchestrator"),
    icon: "ArrowRightLeft",
    keywords: ["handoff", "orchestrator", "team", "transfer"],
    context: "agent",
    async onSelect({ agent, workspace, rpc, openPanel }) {
      await rpc(handoffOrchestratorRpc, {
        workspaceId: workspace.id,
        sourceAgentId: agent.id,
        briefingMode: "auto",
      });
      openPanel(WORKSPACE_PANEL_ID);
    },
  });

  client.addCommandCenterItem({
    id: "reset-running-orchestrator",
    title: teamForgeMessages.message("nav.cmdResetOrchestrator"),
    icon: "RefreshCw",
    keywords: ["reset", "clear", "handoff", "orchestrator", "team", "초기화"],
    context: "agent",
    async onSelect({ agent, workspace, rpc, openPanel }) {
      await rpc(handoffOrchestratorRpc, {
        workspaceId: workspace.id,
        sourceAgentId: agent.id,
        briefingMode: "reset",
        archiveSource: true,
        archiveSubsessions: true,
      });
      openPanel(WORKSPACE_PANEL_ID);
    },
  });

  return () => {};
}
