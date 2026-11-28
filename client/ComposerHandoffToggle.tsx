import { useComposer } from "@getpaseo/plugin/client";
import { Toggle } from "@getpaseo/plugin/client/ui";
import { useTeamForgeI18n } from "./i18n";

const HANDOFF_ENABLED_METADATA_KEY = "teamForge.handoff.enabled";

/**
 * Per-agent composer option toggle that enables/disables Team Forge Orchestrator Handoff
 * for the currently running or draft agent session.
 */
export function ComposerHandoffToggle() {
  const composer = useComposer();
  const { t } = useTeamForgeI18n();
  const enabled = composer.agent.metadata[HANDOFF_ENABLED_METADATA_KEY] === true;

  return (
    <Toggle
      title={t("handoff.composerToggleLabel")}
      icon="ArrowRightLeft"
      value={enabled}
      onValueChange={({ value }) =>
        composer.setMetadata({ [HANDOFF_ENABLED_METADATA_KEY]: value })
      }
    />
  );
}
