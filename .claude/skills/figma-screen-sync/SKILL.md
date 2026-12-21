---
name: figma-screen-sync
description: Read a Figma frame and export it as a Godot 4.x .tscn (READ → ITERATE → EXPORT). Use when a screen is authored or edited in Figma. Godot-only.
---
<!-- GENERATED from .playdreams/engines/godot/skills/figma-screen-sync/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Figma Screen Sync

Read-edit-export loop between a Figma frame and a real Godot screen. Figma is the
source of truth; Godot is the target. Three verbs: **READ**, **ITERATE**, **EXPORT**.

**NON-NEGOTIABLE — full layers, element by element (default work mode).** Unless the user directly says
otherwise in this request, the Figma frame is read and emitted **node by node** — every child layer
becomes its own engine node (Label/TextureRect/ColorRect/Control). NEVER collapse a frame into one
rasterized image or emit a single `TextureRect` screenshot of the whole screen; that is a FAILURE, not an
export. Image fills belong only on nodes that are genuinely images in Figma. This is symmetric with the
push side (`figma-ui-compose`): full layers in, full layers out.

Scripts:
- `.playdreams/scripts/figma/figma-export-godot.mjs` — fetch, canonical tree, `.tscn` emit
- `.playdreams/scripts/figma/figma-sanitize.mjs` — injection guard for every Figma string

## Prerequisites

1. `JEN_FIGMA_ENABLED=true` in `.env`, plus `FIGMA_PAT` (the Figma token) in `.env`.
2. `FIGMA_PAT` set (in `.env`, `.env.local`, or the environment). The Framelink MCP is composed only
   once it is: after setting it, run `node .playdreams/scripts/mcp-build.mjs` and
   `node .playdreams/scripts/tool-currency.mjs install`, then restart Claude Code.
3. **A paid Figma Dev or Full seat.** Free/View seats throttle the REST API to roughly
   six calls per month, which is not enough for an iterate loop. Confirm the seat before
   relying on this skill.

## READ — pull a frame out of Figma

```bash
node .playdreams/scripts/figma/figma-export-godot.mjs read <url|key> [--frame <name>] [--screen <slug>]
```

- Pass a Figma frame URL containing `?node-id=…` (a node id is required so we fetch one
  frame, not the whole file). A bare file key also works if you add the node id another way.
- Writes `.playdreams/figma/<screen>.canonical.json` — a flat canonical tree of
  `{ id, name, rect:{x,y,w,h}, rotation, opacity, kind, fill, text, imageRef, … }` with
  LOCAL offsets relative to the frame origin.
- Jen reads the **live** canonical JSON, so any hand-edits to that file are honored on the
  next step. Re-run READ to refresh from Figma after editing in Figma.

`kind` is one of `text`, `image`, `rect`, `frame`, `group`, `control`.

## ITERATE — review and refine

Jen reviews the canonical tree (and/or a screenshot of the frame), then either:
- **Writes back to Figma** via the official Figma MCP — *future*; not wired in this version.
- **The user hand-edits in Figma** (move, recolor, retext, restructure) and you re-run
  **READ** to pull the new state, OR hand-edits the canonical JSON directly.

Treat the canonical JSON as the contract between Figma and Godot. Diff it across READs to
see what changed.

## EXPORT — emit a Godot screen

```bash
node .playdreams/scripts/figma/figma-export-godot.mjs export <screen> --engine godot
```

- Reads `.playdreams/figma/<screen>.canonical.json`.
- Emits a Godot 4.x `.tscn` to `res://screens/<screen>.tscn`: a root `Control`, then per
  node a `Label` (text), `TextureRect` (image fill), `ColorRect` (solid fill), or `Control`
  (container), each with `offset_left/top/right/bottom`, colors via `hexToGodotColor`, and
  every name + string value passed through the sanitizer.
- Downloads image fills to `res://<figma.assetDir>/<screen>/<imageRef>.png` (best effort —
  missing CDN refs are skipped, not fatal).
- `--engine` accepts only `godot` in this version.

After EXPORT, run the harness **`validate`** skill (`godot --headless`) to confirm the
scene parses and opens.

## Caveat — emitter coverage

The exporter is a port of a Unity-origin UI-pack pipeline and was validated mostly on
frames that originated from Unity. Expect emitter gaps on hand-authored Figma — most
notably Figma auto-layout, which this version flattens to absolute offsets rather than
reproducing as Godot containers. Missing properties (nine-patch, gradients, blur, complex
strokes) are **incremental emitter improvements**, not blockers: export what we can, then
hand-finish in Godot and feed gaps back into the emitter. Custom fonts are not emitted —
screens fall back to Godot's default font; re-apply fonts in Godot or extend the emitter.

## Out of scope (NEAR-TERM)

- **Unity export** and three.js/web export. This skill is Godot-only. The Figma→Unity
  emitter is a separate, upcoming work-stream.
- VLM art-quality judging — human review stays the gate.

## Security

- Never embed `FIGMA_PAT` in generated code or log output.
- All Figma-sourced strings (layer names, text) are sanitized by `figma-sanitize.mjs`
  before entering `.tscn`/`.gd` files — `sanitizeNodeName` for names, `sanitizeTscnString`
  for string values. Do not bypass the sanitizer.
