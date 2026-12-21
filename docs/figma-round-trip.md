# Figma round trip

**Jen sends your UI to Figma as full, editable layers, you edit it there, and she brings your edits back. Code to Figma works for every engine. Figma to engine is built for Godot and Unity, not for the web engine.**

## Full layers by default

Every push and every pull is **element by element**. One Figma node per UI element: frames, text, vectors, components. One engine node per Figma layer on the way back. A single flat PNG per screen is a FAILURE, not an export, because you cannot edit it. Jen only flattens a screen when you ask for that in the same request.

## Code to Figma

The skill is `figma-ui-compose`. It takes the approved `ui-spec.json` and rebuilds it in Figma. Frames for panels, text nodes for labels, real fills, corner radii, typography and auto-layout. Each layer is named after its element id, so the edits can be matched back.

When you finish editing, tell Jen. She reads the file back, lists what changed (moved, recoloured, resized, retexted, added, removed) and asks before applying. If the project uses the design system under `docs/ui/`, a colour that comes from a shared token changes the token. A one-screen tweak becomes an override on that screen. She then regenerates the screen for your engine.

Don't want Figma? `ui-mockup-edit` does the same loop with an HTML page and no account.

## Figma to engine

| Engine | Skill or tool | What you get |
|---|---|---|
| **Godot** | `figma-screen-sync`, `figma-export-godot.mjs` | A `.tscn` screen, one node per Figma layer |
| **Unity** | `figma-export-unity.mjs` | A C# editor builder that makes a UGUI screen |
| **Web** | None | No Figma reader. Use `ui-mockup-edit`, then `web-ui-generation` |

`figma-screen-sync` is Godot-only by its own description. The Unity exporter has no skill of its own. Jen calls it directly. Both read the same canonical tree of the frame.

**Via the design system, every engine works.** After an edit, Jen re-resolves the spec and regenerates with the engine's skill: `godot-ui-generation`, `unity-ui-generation` (UGUI or UI Toolkit) or `web-ui-generation` (an HTML and CSS overlay). Those emitters are deterministic: the same spec gives the same files.

Godot caveats: Figma auto-layout is flattened to absolute offsets, not rebuilt as containers. Custom fonts are not emitted. Nine-patch, gradients and blur are partial. Treat the export as a start, and hand-finish.

## What you need

- **`FIGMA_PAT`**: a Figma personal access token, in your project `.env`. The `framelink-figma` server reads it and works even when Jen runs as a subagent. It is off until the token exists, so a project that never uses Figma launches nothing. To turn it on, set the token, then run `node .playdreams/scripts/mcp-build.mjs` and `node .playdreams/scripts/tool-currency.mjs install`, and restart Claude Code.
- **`JEN_FIGMA_ENABLED=true`** in `.env`, for the two export scripts. The default is off.
- **A paid Figma Dev or Full seat** for `figma-screen-sync`. Free and View seats are throttled to about six REST calls a month, too few for an edit loop.
- **The official Figma plugin** (`mcp__plugin_figma_figma__*`) does the rich pushing. It signs in interactively, so it only works when you talk to Jen directly (`/jen`), not when she is dispatched.

The token stays in `.env`. It is never written into generated code or logs.

## Jen drives it

**Ask Jen, in your own words:** "push the main menu to Figma", "I'm done editing, pull it back". She picks the skill and the tool. You choose how much to review in Figma.

## Takeaways

- **Layers in, layers out.** Never a flat screenshot.
- **Code to Figma works everywhere.** Figma to engine is Godot and Unity.
- **You need `FIGMA_PAT`**, and a paid seat for the Godot read-back.
