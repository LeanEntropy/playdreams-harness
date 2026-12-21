---
name: ui-mockup-edit
description: Review/edit a game's UI as an HTML/CSS mockup (no Figma) and fold the user's hand-edits back into the engine-agnostic design system. The browser-free alternative to figma-ui-compose. Use when a screen's UI needs director review or hand-edits without Figma.
globs: ["docs/ui/**"]
---
<!-- GENERATED from .playdreams/skills/ui-mockup-edit/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# UI Mockup Edit (HTML round-trip)

Let the user review and hand-edit a screen's look as plain **HTML/CSS** — then read those edits back into
the engine-agnostic design system (`docs/ui/tokens.json` / `templates/*.template.json` /
`instances/*.instance.json`). No Figma account needed; works offline. The mockup is the editable mirror;
the design system stays the source of truth.

## Run this BEFORE implementing subjective visual/IA work

For a restyle, a sidebar/HUD reorganisation, or any layout pass where "right" is a preference rather
than a spec, the mockup comes **first** — one annotated target end-state, approved, then implement.
Without it the work becomes implement → render → review rounds that each surface exactly one more
preference: one sidebar restyle ran v1 through v5, including a round that fully reversed a prior
instruction, because nothing was decidable until it was rendered.

**Annotate the decisions, not just the pixels.** Put a callout on every rule the render implies —
counts and what they count, badge/tint semantics, fold thresholds, resize and persistence behaviour,
empty and overflow states. Those are what come back as round 2 through round 5 if they are left
implicit. Ask for them in one pass.

The mockup is a real render of the design system's output or an honest wireframe — **never a
photo-composite over a screenshot** (`_art-direction.md` "Visual proofs are REAL RENDERS").

## Out: render an annotated mockup

1. Resolve the screen: `node .playdreams/scripts/ui-resolve.mjs --root .` (gives the flat ui-spec).
2. Render it to a self-contained HTML/CSS mockup (reuse the **ui-concept-generation** mockup template).
   **Every editable element MUST carry provenance** so a change's target is known, not guessed:
   - `data-spec-id="<element id>"`
   - `data-owner="token|template|instance"` (token = shared/design-system value; instance = this screen
     only; template = shared structure)
   - `data-token-ref="palette.primary"` etc. for token-owned values
   - inline the current token values as CSS custom properties (`--token-...`) so editing is obvious.
3. Hand the file to the user to edit (colors, text, sizes, radii, fonts).

## Back: read edits → diff → apply

A node script can't call the Playwright MCP — **you (the agent)** do the readback, the script does the
routing:
1. Open the edited mockup with the **Playwright MCP** (`browser_navigate` to the file, then
   `browser_evaluate` to walk `[data-spec-id]` and read `getComputedStyle` + `textContent` + the
   `data-owner`/`data-token-ref`). Produce a **readings** array, one entry per CHANGED element:
   `{ owner, ref|template|screen, element, prop, value }` (props limited to text / bg_color / font_color
   / font_size / corner_radius / min_size).
2. `node .playdreams/scripts/mockup-parse.mjs --readings readings.json` → the normalized diff array.
3. Apply by provenance: `node .playdreams/scripts/ui-diff-apply.mjs --diff diffs.json` — a `token` change
   lands in `tokens.json` (propagates to EVERY screen using it — confirm with the user before applying a
   token change broadly); an `instance` change lands in that one screen's `overrides`; a `template`
   change lands in the shared template.
4. Re-resolve + regenerate engine scenes **for the active engine**: `ui-resolve` then the engine's
   UI-generation skill — **godot-ui-generation** (Godot → `emit-godot.mjs`) or **unity-ui-generation**
   (Unity → `emit-unity-ugui.mjs` / `emit-unity-uitoolkit.mjs`). (`ui-resolve`/`ui-diff-apply` are
   engine-agnostic; only this regenerate step branches on engine.)

## Value vs structural

Annotated, known-element **value** changes (text, colors, border-radius, font-size, min/box size) apply
directly. **Structural** add/delete/reorder applies ONLY when you emit an EXPLICIT `op` reading
(`{ owner:"template", op:"add|remove|reorder", ... }` with element identity) — `mockup-parse` routes those
to `ui-diff-apply`, and a newly-added interactive element returns in **needs-handler** (wire it in the
screen's behavior script). INFERRED structure (a `structural:true` reading with NO op) stays DEFERRED:
`mockup-parse` skips it with a reason for the user to confirm — never auto-apply a guessed change.
