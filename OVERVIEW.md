Team Forge lets you define reusable global agent team templates and customize them per workspace using lightweight project overlays.

## How it works

Global team templates are stored as JSON files under `~/.paseo/team-forge/teams/`. Each template specifies an orchestrator configuration, a roster of specialist members, and optional single-parent inheritance (`extends`) from another global team. On first start, when no global team files exist, Team Forge seeds one default template (`core-engineering`) using providers available on the host.

Individual workspaces opt in by storing an overlay file at `<workspace>/.paseo/team-forge.json`, or by selecting a global team on Paseo's New workspace screen. An overlay extends a global team by ID and can add project domain context (summary, rules, and workspace-relative reference files such as `AGENTS.md`), exclude global members, override member provider, model, or prompts, and add project-local specialists.

When an interactive agent opens in a workspace with an active overlay, Team Forge merges the global template with the project overlay, reads existing domain context files inside the workspace root, and appends the generated Markdown orchestrator prompt and team roster through `agent.open.before`.

## Setup and requirements

Requires Paseo 0.17.0 or later. Works on macOS, Linux, and Windows hosts, with cross-platform React Native UI for desktop, web, and mobile clients. No separate accounts, API keys, or external binaries are required beyond the agent providers already configured in Paseo. Language preferences for the plugin UI and generated prompts can be configured under **Settings > Plugins > Team Forge**.

## Capabilities, data access, and limitations

- **Global Teams screen**: List, create, inherit, edit, and delete global team templates from the sidebar, selecting providers and models directly from the host's live Paseo provider catalog.
- **New workspace integration**: Choose a global team template on the New workspace screen to materialize `<workspace>/.paseo/team-forge.json` when the workspace is created.
- **Workspace Team Panel**: Available in the workspace tab bar and Explorer to inspect the merged team roster with origin badges, edit `.paseo/team-forge.json`, preview or copy the generated orchestrator prompt, and monitor live sessions for that workspace.
- **Session Dashboard and sidebar badges**: Open the Session Dashboard from the sidebar or Command Center to monitor running and recent agent sessions across workspaces—including matched roster roles, turn activity, token and context window usage, pending permission alerts, handoff chains, and a live event feed—with live running and attention badges shown directly on workspace rows in the sidebar.
- **Prompt-based Team Builder**: Describe desired roles, stack, or overlay changes in natural language; Team Forge runs a background Paseo agent using your selected host provider and model to draft or refine JSON configuration for review before saving.
- **Optional Orchestrator Handoff**: Off by default and toggleable per global team, per workspace overlay, or per running agent via the composer **Orchestrator Handoff** toggle. When enabled, interactive agents receive the `team_forge_handoff` agent tool and handoff protocol; you can also trigger a handoff from the Workspace Team Panel, via `/team-handoff`, or from the Command Center.
- **Localization**: Built-in UI and prompt language support for English, Korean, Japanese, Simplified Chinese, Spanish, French, Brazilian Portuguese, Russian, and Arabic.
- **Data access and outbound transmission**: Reads and writes JSON files only under `~/.paseo/team-forge/teams/` and `<workspace>/.paseo/team-forge.json`. Reads workspace-relative files explicitly listed in `domainContext.files` (up to 64 KB per file, blocking paths outside the workspace root) and, when generating a workspace overlay with the Prompt-based Team Builder, small excerpts (up to 2,400 characters each) of root project files (`AGENTS.md`, `README.md`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`) if present. Session Dashboard telemetry (lifecycle hook events, turn counts, permission status, and token or cost usage) is kept in memory inside the local plugin process and is not written to disk. Merged prompts, referenced file excerpts, and handoff briefings are sent to your configured Paseo agent providers as part of agent sessions and background helper runs. Team Forge does not contact separate external servers, collect telemetry, or download software at runtime.
