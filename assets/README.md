# Team Forge Registry Media Assets

Place the PNG/JPG/WebP/GIF screenshots and optional PNG icon for the Paseo plugin registry listing in this directory.

## Recommended files

| File | Required | Role | Suggested capture |
| --- | --- | --- | --- |
| `icon.png` | Optional | Plugin icon in Paseo and the registry | Square PNG (e.g. `512x512` or `256x256`) |
| `global-teams.png` | Required (at least 1 screenshot) | Card thumbnail (first entry in `media`) | **Global Teams** screen showing a sample team template, inheritance, and provider/model pickers |
| `session-dashboard.png` | Recommended | Feature screenshot | **Session Dashboard** showing live Orchestrator-to-Specialist flow graph, Simple/Detailed density controls, and real-time status tracking |
| `handoff.png` | Optional | Feature screenshot | **Orchestrator Handoff** card or composer toggle in action |

## Paseo registry media rules

- **Formats**:
  - `icon`: Package-relative **PNG** only (`SVG` is not accepted in manifest `icon`).
  - `media`: Package-relative paths or public HTTPS URLs (`PNG`, `JPG`, `JPEG`, `WebP`, `GIF`; videos `MP4` or `WebM`). `SVG` is not accepted.
- **Content**: Show the current UI using sample data and hide any personal/private paths, secrets, or proprietary repo names.
- **Order**: The first image in `media` is used as the registry card thumbnail.

## Update `paseo-plugin.json` after adding images

Once your images are saved in `assets/`, add only the files that exist to `paseo-plugin.json`:

```json
{
  "icon": "assets/icon.png",
  "media": [
    "assets/global-teams.png",
    "assets/session-dashboard.png"
  ]
}
```

Then verify locally before committing and pushing:

```bash
paseo plugin reload team-forge
paseo plugin ls team-forge
```
