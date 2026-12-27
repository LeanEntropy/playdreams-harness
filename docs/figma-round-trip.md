# Figma round trip

**Jen sends your UI to Figma as full, editable layers, you edit it there, and she brings your edits back. Code to Figma works for every engine; Figma to engine is built for Godot and Unity.**

Ask Jen in your own words: "push the main menu to Figma", "I'm done editing, pull it back". She picks the skill and the tool.

## Full layers by default

Every push and pull is **element by element**: one Figma node per UI element on the way out, and one engine node per layer on the way back. The exceptions are icons, vector shapes and masked artwork: each comes back as one picture. A flat PNG per screen is a failure, not an export. Jen flattens a screen only when you ask in the same request.

## Code to Figma

`figma-ui-compose` rebuilds the approved `ui-spec.json` in Figma: frames, text nodes, real fills, corner radii, typography and auto-layout, each layer named after its element id.

When you finish editing, tell Jen. She reads the file back, lists what changed (moved, recoloured, resized, retexted, added, removed) and asks before applying. With the design system under `docs/ui/`, a colour from a shared token changes the token; a one-screen tweak becomes an override. She then regenerates the screen for your engine.

No Figma? `ui-mockup-edit` runs the same loop on an HTML page, with no account.

## Figma to engine

| Engine | Skill or tool | What you get |
|---|---|---|
| **Godot** | `figma-screen-sync`, `figma-export-godot.mjs` | A `.tscn` screen with anchors and containers. Layers become nodes; icons and vector art become pictures |
| **Unity** | `figma-export-unity.mjs` (Jen calls it directly) | A C# editor builder that makes a UGUI prefab. Layers become GameObjects; icons and vector art become pictures |
| **Web** | None | Use `ui-mockup-edit`, then `web-ui-generation` |

To run the export yourself (for Unity, use `figma-export-unity.mjs`):

```
node .playdreams/scripts/figma/figma-export-godot.mjs read <figma link> [--frame <name>]
node .playdreams/scripts/figma/figma-export-godot.mjs export <screen> [--dry-run]
```

**Through the design system, every engine works:** Jen re-resolves the spec and regenerates with `godot-ui-generation`, `unity-ui-generation` (UGUI or UI Toolkit) or `web-ui-generation` (HTML and CSS overlay). The emitters are deterministic.

Position, constraints, auto-layout, text, images, fills, gradients, strokes, corners, opacity, clipping and rotation carry over. Vector shapes, icons and effects an engine cannot draw become pictures rendered by Figma. Anything that is approximated or left out is listed after each export, never dropped silently.

**Fonts:** Figma does not hand out font files. Put the `.ttf` in your Godot project (or make a TMP font asset in Unity) and export again; until then the engine's default font is used and sizes shift.

**Your own changes are safe.** A second export stops if you edited the generated scene or prefab, and tells you how to keep your version or replace it with a backup. To avoid the question, make your changes in an inherited scene (Godot) or a prefab variant (Unity).

**Screens exported before v1.212.0:** read them again first. The first export over an old scene stops, because the harness has no record of who changed it. Choose `--beside` to keep yours and get the new one as `.figma-new`, or `--force` to replace it (a backup goes to `.playdreams/figma/backups/`).

## What you need

- **`FIGMA_PAT`** (a Figma personal access token) in `.env`. The `framelink-figma` server stays off until it exists. To turn it on: set the token, run `node .playdreams/scripts/mcp-build.mjs` and `node .playdreams/scripts/tool-currency.mjs install`, then restart Claude Code.
- **`JEN_FIGMA_ENABLED=true`** in `.env` for the two export scripts (default off).
- **A paid Figma Dev or Full seat** for `figma-screen-sync`. Free and View seats get about six REST calls a month, too few for an edit loop.
- **The official Figma plugin** (`mcp__plugin_figma_figma__*`) does the rich pushing. It signs in interactively, so it works only when you talk to Jen directly (`/jen`), not when she is dispatched.

The token stays in `.env`; it is never written into generated code or logs.
