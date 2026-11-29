# Team Forge

A Paseo plugin for defining reusable global agent team templates and customizing them per workspace with lightweight project overlays, prompt-based team generation, and optional orchestrator handoff.

## Requirements

- Paseo `0.17.0` or later
- At least one configured Paseo agent provider

## Installation

### From the Paseo plugin registry (once published)

```bash
paseo plugin add breezjin/team-forge
```

### Directly from GitHub

```bash
paseo plugin add git:breezjin/paseo-team-forge
```

## Local development

```bash
npm install
npm run check
paseo plugin install /absolute/path/to/paseo-team-forge
paseo plugin reload team-forge
```

## Registry media assets

Before submitting to the Paseo plugin registry, add at least one UI screenshot (PNG/JPG/WebP/GIF, with sample data and no private details) and an optional PNG icon under `assets/`, then list them in `paseo-plugin.json`:

```json
{
  "icon": "assets/icon.png",
  "media": [
    "assets/global-teams.png",
    "assets/session-dashboard.png"
  ]
}
```

See [OVERVIEW.md](./OVERVIEW.md) for capabilities, setup, and data access details.
