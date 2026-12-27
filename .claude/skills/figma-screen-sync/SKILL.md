---
name: figma-screen-sync
description: Read a Figma frame and export it as a Godot 4.x .tscn (READ → ITERATE → EXPORT). Use when a screen is authored or edited in Figma. Godot-only.
---
<!-- GENERATED from .playdreams/engines/godot/skills/figma-screen-sync/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Figma Screen Sync

Turns a Figma frame into a real Godot screen, and keeps it in step as the design changes (for Unity use
`figma-export-unity.mjs`, see `_unity-ui.md`). Figma is the source of truth.

**NON-NEGOTIABLE — full layers, element by element (default work mode).** Unless the user directly says
otherwise in this request, every Figma layer becomes its own engine node. NEVER collapse a frame into one
rasterized image; that is a FAILURE, not an export. The exporter itself turns only single layers Godot
cannot draw (vector shapes, small vector icons, blurs) into pictures, and says so.

## Prerequisites

1. `JEN_FIGMA_ENABLED=true` and `FIGMA_PAT` (the Figma token) in `.env`. (The Framelink MCP also needs
   the token: after setting it, run `node .playdreams/scripts/mcp-build.mjs` and
   `node .playdreams/scripts/tool-currency.mjs install`, then restart Claude Code.)
2. **A paid Figma Dev or Full seat.** Free and View seats get about six REST calls a month.

## READ — pull a frame out of Figma

```bash
node .playdreams/scripts/figma/figma-export-godot.mjs read <figma link> [--frame <name>] [--screen <name>]
```

- The link may be a file, prototype or branch link. Without a `node-id` in it, name the frame with
  `--frame`; if neither is given, the command lists the file's frames.
- Writes `.playdreams/figma/<screen>.canonical.json`: a flat list of layers, each with a `rect` relative
  to its parent, plus constraints, auto-layout, fills, stroke, corners, effects and text.

## ITERATE — review and refine

The user edits in Figma and you **READ** again, or edits the canonical JSON directly. Edits made by the
agent in Figma go through the official Figma plugin (`figma-ui-compose`, main session only). READ
refuses to overwrite a canonical file edited by hand (see Hand edits).

## EXPORT — write the Godot screen

```bash
node .playdreams/scripts/figma/figma-export-godot.mjs export <screen> [--dry-run]
```

Writes, inside the game folder, `screens/<screen>.tscn` and its pictures in `ui/figma/<screen>/`
(`JEN_FIGMA_ASSET_DIR`). Then:

1. **Relay the report.** It lists every layer exported as a picture, approximated, or NOT reproduced.
2. Import the pictures (`godot --headless --import`) and run the **`validate`** skill, then capture the
   screen and compare it with the frame.
3. If a font is missing, ask the user for its `.ttf`/`.otf`, put it in the project and export again. File
   names must match the Figma font, e.g. `LilitaOne-Regular.ttf`.

## What carries over

| Figma | Godot |
|---|---|
| Position at any depth, constraints | Parent-relative offsets, anchors |
| Auto-layout (row, column, padding, gap, alignment, space-between, fill, hug) | `PanelContainer` / `HBoxContainer` / `VBoxContainer`, in an inner `Layout` node |
| Wrap, grid or baseline auto-layout, rotated layers in auto-layout | Plain positions (reported) |
| Solid fill, corners, stroke (inside, centre, outside), one drop shadow | `ColorRect`, or `Panel` with a `StyleBoxFlat` |
| Gradients, several fills on one layer | A picture drawn by the exporter |
| Image fill: fill, fit, stretch | `TextureRect` |
| Text: size, colour, alignment, wrapping, line height, letter spacing, outline, shadow | `Label` |
| Opacity, rotation, flip, clipping (rounded too), hidden layers | Native properties |
| Vectors, icons, blurs, cropped, tiled or rounded images | One picture per layer, rendered by Figma |
| Those same effects on a layer that has children; blend modes; masks around text; mixed text styles | Reported as NOT reproduced |

A `HUG` layer grows with longer text but does not shrink below its designed size.

## Hand edits

The exporter remembers what it wrote. If a file was edited since, or was never its own, it writes
**nothing** and exits 3. Ask the user, then run it again with one of:

- `--beside` keeps their file and writes the new version next to it as `*.figma-new`.
- `--force` replaces their file after copying it to `.playdreams/figma/backups/`.

Best habit: leave the generated scene alone and put changes, scripts and signals in an **inherited
scene** (Scene > New Inherited Scene). Those survive every export as long as layer names stay the same.

## Security

- Never embed `FIGMA_PAT` in generated code or log output.
- Layer names and text are untrusted: they reach the scene only through `figma-sanitize.mjs`.
