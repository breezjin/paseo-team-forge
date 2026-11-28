import { useNewWorkspace, useRpc } from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { listGlobalTeamsRpc } from "../shared/rpc";
import { WORKSPACE_METADATA_KEYS } from "../shared/schema";
import { useTeamForgeI18n } from "./i18n";

const NONE_TEAM_VALUE = "";

/**
 * Field on Paseo's New workspace screen that lets the user pick a Team Forge
 * global team template to apply automatically when the workspace is created.
 */
export function NewWorkspaceTeamField() {
  const newWorkspace = useNewWorkspace();
  const listGlobalTeams = useRpc(listGlobalTeamsRpc);
  const { t } = useTeamForgeI18n();

  const teamsQuery = useQuery({
    queryKey: ["teamForge", "globalTeams", newWorkspace.host.id],
    queryFn: () => listGlobalTeams({}),
  });

  const rawSelected = newWorkspace.metadata[WORKSPACE_METADATA_KEYS.selectedTeamId];
  const selectedTeamId =
    typeof rawSelected === "string" && rawSelected.trim().length > 0
      ? rawSelected.trim()
      : NONE_TEAM_VALUE;

  const options = useMemo(() => {
    const teams = teamsQuery.data?.teams ?? [];
    const list: { value: string; label: string; description?: string }[] = [
      {
        value: NONE_TEAM_VALUE,
        label: t("newWorkspace.noneOption"),
        description: t("newWorkspace.noneDescription"),
      },
      ...teams.map((team) => ({
        value: team.id,
        label: team.name,
        description: t("newWorkspace.teamDescription", {
          provider: team.orchestrator.provider,
          model: team.orchestrator.model,
          count: team.members.length,
        }),
      })),
    ];

    if (
      selectedTeamId !== NONE_TEAM_VALUE &&
      !teams.some((team) => team.id === selectedTeamId)
    ) {
      list.push({
        value: selectedTeamId,
        label: selectedTeamId,
      });
    }

    return list;
  }, [teamsQuery.data?.teams, selectedTeamId, t]);

  const handleChange = useCallback(
    ({ value }: { value: string }) =>
      newWorkspace.setMetadata({
        [WORKSPACE_METADATA_KEYS.selectedTeamId]:
          value === NONE_TEAM_VALUE ? null : value,
      }),
    [newWorkspace],
  );

  return (
    <Select
      title={t("newWorkspace.fieldTitle")}
      icon="Users"
      value={selectedTeamId}
      options={options}
      onValueChange={handleChange}
    />
  );
}
