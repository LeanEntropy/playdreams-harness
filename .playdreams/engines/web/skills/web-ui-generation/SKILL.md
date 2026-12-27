---
name: web-ui-generation
description: Generate a web (Phaser/three.js) prototype's UI as a DOM overlay bundle from a resolved ui-spec.json via the deterministic emit-web emitter. Use once a screen's ui-spec.json exists and needs to become real web UI. The Godot analog is `godot-ui-generation`, the Unity analog is `unity-ui-generation`.
globs: ["**/docs/ui/specs/**", "**/ui/*.html", "**/ui/ui.css"]
---

# Web UI Generation

The web analog of `godot-ui-generation` / `unity-ui-generation`. Turns a resolved, engine-tailored
ui-spec (from `ui-resolve --engine web`) into a **self-contained DOM overlay bundle** with a
**deterministic emitter** (`emit-web.mjs` — same spec in, byte-identical files out), then verifies it
visually. The web engine renders UI as HTML **in front of the game canvas**, not as engine nodes:

- `ui/<screen>.html` — a semantic HTML fragment per screen
- `ui/ui.css` — the shared stylesheet (tokens as CSS custom properties, named styles as classes,
  a safe-area box every non-bleed element lives in)
- `ui/ui-preview.html` — a standalone preview page inlining every emitted screen behind a switcher
  (the only JS the emitter writes)

## When to Use

- A resolved ui-spec exists for a web prototype and you need the actual screens built
- Regenerating after any edit to the design files under `docs/ui/` (re-resolve → here)
- Engine is `web` (the Godot analog is `godot-ui-generation`, Unity `unity-ui-generation`)

## Prerequisites

1. `config.json.engine == "web"` (`/select-engine web`)
2. Engine-agnostic UI sources under `docs/ui/` (tokens + templates + instances). None yet: write them
   by hand, see **The design files**
3. A prototype to emit into (`prototypes/<id>/` — the registry's current, or pass an explicit dir)

## The design files

Three small files make one screen. This is a complete pause screen; copy it and change it.

`docs/ui/tokens.json`

```json
{
  "palette": { "primary": "#C4623E", "surface": "#FBFAF6", "ink": "#1C1B19" },
  "typography": { "title": { "size": 48 }, "button": { "size": 28 } },
  "styles": {
    "panel": { "fill": "surface", "corner_radius": 24 },
    "button": { "fill": "primary", "corner_radius": 16, "font_color": "surface" }
  }
}
```

`docs/ui/templates/dialog.template.json`

```json
{
  "template": "dialog",
  "type": "dialog",
  "viewport": { "width": 720, "height": 1280 },
  "slots": ["title", "primary"],
  "elements": [
    {
      "id": "card", "node": "panel", "style": "panel",
      "anchor": { "preset": "top_left", "offset_x": 100, "offset_y": 440 }, "min_size": [520, 400]
    },
    {
      "id": "title", "node": "text", "slot": "title", "font": "title", "color": "ink", "h_align": "center",
      "anchor": { "preset": "top_left", "offset_x": 100, "offset_y": 520 }, "min_size": [520, 64]
    },
    {
      "id": "primary", "node": "button", "slot": "primary", "font": "button", "style": "button",
      "anchor": { "preset": "top_left", "offset_x": 180, "offset_y": 680 }, "min_size": [360, 96]
    }
  ]
}
```

`docs/ui/instances/pause.instance.json`

```json
{ "screen": "pause", "extends": "dialog", "slots": { "title": { "text": "Paused" }, "primary": { "text": "Resume" } } }
```

- **Place every element** with `anchor` (`preset` + offsets, in px of the template's `viewport`) and
  `min_size` (width, height). Without them it lands in the top-left corner, and nothing warns.
- Later elements are drawn on top of earlier ones.
- All fields: `.playdreams/ui-schemas/ui-{tokens,template,instance}-schema.json`.

## Steps

1. **Resolve** (engine-agnostic design system → flat spec):
   `node .playdreams/scripts/ui-resolve.mjs --root . --engine web`
   → `docs/ui/specs/<screen>.json` with `node_type`s from `engine-maps/web.json`.

2. **Emit** (deterministic; writes the overlay bundle into the prototype):
   `node .playdreams/scripts/emit-web.mjs docs/ui/specs/<screen>.json --root prototypes/<id> [--ui-dir ui]`
   → `prototypes/<id>/ui/<screen>.html` + `ui/ui.css` + `ui/ui-preview.html`.
   Element contract: HTML `id` is `<screen>-<element id>` (unique across screens), and the semantic
   id is also `data-id` — app/test code queries by `data-id`. Per-element specifics are inline
   styles; `ui.css` holds only project-wide tokens/styles, so re-running on any one screen safely
   regenerates the shared stylesheet.

3. **Wire behavior in the prototype's own code** — unlike Godot/Unity, the emitter writes NO
   behavior script. Query by `data-id` (e.g. `document.querySelector('[data-id="play"]')`) and
   attach handlers in the prototype's TypeScript; mount the fragment over the canvas (fetch/inline
   it into the overlay root). Never edit generated `ui/` files — edit `docs/ui/` and re-emit.
   The fragment does not own the viewport meta: the HOST page must set `viewport-fit=cover`, or
   `env(safe-area-inset-*)` reads 0 on a notched phone (the phaser/three templates' `index.html`
   and the emitted `ui-preview.html` already do).

4. **Verify (the runtime gates):** `web-validate` (typecheck + lint) → `web-smoke` → capture the
   preview page for a fast look:
   `node .playdreams/scripts/run-web-capture.mjs --dir <abs prototype> --label ui-<screen> --mode dev --url http://localhost:<port>/ui/ui-preview.html`
   (the dev server serves `ui/` statically), or capture the real screen in-game once wired. Hand the
   returned absolute `pngPath` to Jen for a verdict vs the prototype's `style-card.json` (offered,
   never a gate — prototype-lane rules apply).
   **Mobile targets:** `node .playdreams/scripts/mobile-ui-check.mjs spec docs/ui/specs/<screen>.json`.
   It reads the targets from scope-state (no android/ios target = not applicable) and treats a
   screen with an emitted `ui/<screen>.html` as safe-area rooted — no flag: every element except
   full-bleed art (a `full_rect` image/fill/panel/box, kept edge-to-edge) sits in a `.pd-safe` box
   inset by `env(safe-area-inset-*)`, and every anchor mode resolves against it. The host page
   still needs `viewport-fit=cover` or the insets read 0. Anchor an element to
   the edge it hugs (`bottom_*` for a bottom bar) — a `top_left` offset counts from the safe top.
   Doctrine `_mobile-ui.md`.

## Notes / limits

- Emit rules + the semantic→DOM node table: `engine-maps/web.json` (richtext collapses to plain
  `<span>`; dropdown emits an empty `<select>` with an aria-label; vslider is a rotated range;
  slider/progress get no value/min/max — same gaps as the Unity emitters).
- The bundle is fully self-contained (no external fetches) — safe under the web security rules
  (`security-guardrails.md`).
