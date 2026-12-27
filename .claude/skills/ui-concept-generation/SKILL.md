---
name: ui-concept-generation
description: Generate multiple UI concept options for a game screen, review them with the director, and produce the chosen ui-spec.json. Use when a screen needs its first UI design (no ui-spec exists yet) — runs before the engine UI-generation skills.
globs: ["**/screens-spec.json", "**/art-direction.json", "**/ui-spec*.json"]
---
<!-- GENERATED from .playdreams/skills/ui-concept-generation/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# UI Concept Generation

## When to Use
- Director asks: "show me options for [screen name]"
- Director asks: "design the [menu/HUD/settings] screen"
- Starting UI work for a new game
- Iterating on a screen after feedback

## Prerequisites
Before generating concepts, ensure these exist:
1. `screens-spec.json` — defines screen structure (elements, flow). If missing, generate it from the GDD first.
2. `art-direction.json` — defines palette, style, mood. Read it from `.playdreams/var/jen/art-direction.json` — the one canonical path (`paths.mjs` `ART_DIRECTION`); there is no alternate location.
3. **Generation backend (optional).** AI image generation runs through `art-gen.mjs` (`_art-studio.md`). Check whether a backend secret is present before relying on it:
   `node -e "import('./.playdreams/scripts/jen-config.mjs').then(m=>{const c=m.loadJenConfig('.');console.log(JSON.stringify(c.secretsPresent))})"`
   If the backend for the configured `generation.backend` has its secret present, the concept-image step (Step 4) runs. If **no** backend secret is present, that step is skipped and the workflow produces HTML mockups only — the HTML-mockup path is the explicit fallback, not a degraded mode.

## Workflow

### Step 1: Load Context
- Read `screens-spec.json` to find the target screen's elements, transitions, and type
- Read `art-direction.json` for palette, artStyle, mood, resolution
- Identify the screen type (menu, overlay, hud, dialog, fullscreen) — this affects layout patterns
- Before any concept work on an existing screen, run `node .playdreams/scripts/design-sources.mjs <screen>` — it lists every spec, teardown and shipped scene (with its HUD node list) for it.
- **Mobile targets** (`android`/`ios` in the ledger's `targets`, or a touch web build): read `_mobile-ui.md` (sizes in pt, safe areas, aspects) and the screen's section of `_mobile-ui-patterns.md` before drawing.

### Step 1.5: Fonts — show options before writing any token
If `art-direction.json` has no `typography.approved`, show the director 2-3 font options (family,
licence, one rendered sample each) and get a pick BEFORE any typography token, ui-spec or theme is
written. Record the pick as `typography.approved: ["<Family>", …]` (families, not file paths).
Every theme emitted later must stay inside that list — checked, not remembered:
`node .playdreams/scripts/art-direction-validate.mjs --theme <ui-spec.json|theme.tres|.uss>` (exit 1 names the unapproved font).

### Step 1.6: Extract the screen's pattern (before any concept)
Copy the pattern, not the pixels. Before drawing, pin down what the screen must do, from real screens.
1. **Flows and reference screens.** Call `gdk_get_screen_flows {genre_id}` and
   `gdk_list_reference_screens {genre_id}`, and save each answer to `.playdreams/var/tmp/`
   (`gdk-flows-<genre-slug>.json`, `gdk-refs-<genre-slug>.json`). If either tool is not listed, or
   answers `screen_flows_not_authored` / `screen_flows_unavailable`, call `gdk_get_genre_details`
   and save its text as `gdk-<genre-slug>.md` instead. Then run
   `node .playdreams/scripts/gdk-reference-screens.mjs <saved refs or .md> --flows <saved flows> --fetch`
   (drop `--flows` when you have none). Open every printed path with Read (`_art-direction.md`
   § Visual references): reference for layout, HUD and readability only, never art to copy. Exit 2
   "no reference screens" → run a competitor study instead (`_competitor-study.md`); exit 2 for a
   missing PD key → say so and ask the user for screenshots. Never write the spec from text alone.
2. **Write `.playdreams/var/jen/ui-patterns/<screen>.json`** (schema `ui-pattern-schema.json`; its
   names and enums are pd-gdk's). With flows, start from a seed:
   `node .playdreams/scripts/gdk-reference-screens.mjs --flows <saved flows> --seed <pd-gdk screen id>`
   prints pd-gdk's half (`screen_type`, `presentation`, `states`, `entry`/`exit`,
   `monetization_hook`, `patterns`); rename `screen` to the ui-spec screen id. Then fill in your
   half: `layout`, `hierarchy` (primary first), per state `required` with the element ids that will
   show it or `n/a` with why (`loading`/`empty`/`error` must each be decided),
   `pattern_not_pixels` (`borrowed` patterns and what `must_differ` from the sources) and `sources`
   (the printed `gdk:<genre>#<n>` ids with their cached paths, or `refs:<study>/<slug>/<file>` board
   screens). Without flows, write all of it.
3. **Gate it:** `node .playdreams/scripts/pattern-check.mjs screen .playdreams/var/jen/ui-patterns/<screen>.json --vocabulary <saved flows>`
   must pass before Step 2 (a seed fails until your half is in). `--vocabulary` checks every
   `patterns[]` id is a live pd-gdk UI pattern; without a saved answer the check says it skipped that.
The cached screens live in the gitignored `.playdreams/.cache/`; on a fresh clone, rerun step 1 with
`--fetch` before re-checking a spec (cached files are reused, nothing is fetched twice).

### Step 2: Design Concepts (3-5 variations)
**Run the `inspiration` skill first** (surface `ui-concept`): prime, draw wildcards, and build the
concepts as positions on one named axis with their discards shown. The concepts presented in
Step 5 are the record's `choose.directions`; `jen-inspiration-check.mjs <record>` must pass first.
List the screen's pattern spec from Step 1.6 in the record's `patternSpecs`; `jen-inspiration-check.mjs`
fails a cited spec that is missing, outside the project, or does not pass `pattern-check.mjs`.
Gate A reads only `art-direction` records, so it never checks this `ui-concept` record. Check the
specs yourself instead: before presenting concepts, run
`node .playdreams/scripts/pattern-check.mjs screen <each cited spec>... [--vocabulary <saved flows>]`.
It must pass.
A concept modelled on another game's or app's UI needs that UI's screenshots or video frames opened
first and listed in `visualSources` (the check fails otherwise); none reachable → stop and tell the
user (`_art-direction.md` § Visual references).

For each concept, vary ONE major axis while keeping others consistent:
- **Layout variations:** centered vertical, left-aligned, split panel, radial, bottom-anchored
- **Color treatment:** dark/moody, vibrant/saturated, muted/elegant, high-contrast
- **Visual density:** minimal/spacious, medium/balanced, dense/information-rich

Each concept needs:
- A name (e.g., "Concept A: Dark Cathedral")
- A brief description (1 sentence)
- The palette (4-6 hex colors extracted from art-direction.json + variations)
- A draft layout tree: `art/concepts/<screen>/option-<n>.ui-spec.json` (ui-spec shape — `elements` is what counts)

**Gate the set before showing it:** `node .playdreams/scripts/ui-options-diversity.mjs art/concepts/<screen>/option-*.ui-spec.json`.
Exit 1 means two options share a layout tree and differ only in palette/style — replace one with a
genuinely different layout before Step 3.

**Mobile targets:** `node .playdreams/scripts/mobile-ui-check.mjs spec art/concepts/<screen>/option-*.ui-spec.json`
— touch targets, spacing, text size, contrast and unsafe edge bands on the worst-case phone. Exit 1
names the element; fix it before Step 3 (`_mobile-ui.md` §0).

**HUD screens:** the mockup's HUD must match what ships —
`node .playdreams/scripts/ui-zone-check.mjs hud --spec <option.ui-spec.json> [--screen <name>]`.
It names every invented element (in the mockup, not the shipped scene) and every missing one. A new HUD
element is a design change for Civi, not something a mockup adds.

**Hero art:** list each hero prop's box in `art/concepts/<screen>/props.json`
(`{ "viewport": {…}, "props": [{ "id", "rect": {x,y,w,h} }] }`) and run
`node .playdreams/scripts/ui-zone-check.mjs zones --spec <option.ui-spec.json> --props <props.json>`.
Any overlap with a reserved UI rect (a button, panel, label) fails.

### Step 3: Generate HTML/CSS Previews
For each concept, generate a self-contained HTML page that visually represents the screen at the target viewport size.

Template structure:
```html
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    width: {viewport.width}px;
    height: {viewport.height}px;
    background: {palette.background};
    font-family: 'Segoe UI', system-ui, sans-serif;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }
  /* ... concept-specific styles ... */
</style>
</head>
<body>
  <!-- Screen elements matching screens-spec.json -->
</body>
</html>
```

Rules for HTML concepts:
- Use the EXACT viewport dimensions from screens-spec.json
- Include ALL elements from the screen spec (every button, label, etc.)
- Apply palette colors from art-direction.json
- Use web-safe fonts that approximate the intended game fonts
- Make buttons look like game buttons (not web buttons)
- Add subtle visual effects (gradients, borders, shadows) appropriate to the art style
- Each concept should look genuinely different — not just color swaps (`ui-options-diversity.mjs` checks it)
- Use only `typography.approved` fonts (or their web-safe stand-ins)

### Step 4: Generate Concept Images (when a backend is configured)
> **Runs only when a generation backend secret is present** (see Prerequisite 3).
> If none is present, skip this step — the HTML mockups from Step 3 are the
> review surface.

Generate the concepts as one job with `art-gen.mjs`, the recorded path (never call
`jen-generate.mjs` yourself: it holds you to the same spending cap and records nothing in the studio). Write a batch file,
`art/concepts/<screen>/batch.json`, one item per concept:
`[{ "prompt": "…", "out": "art/concepts/<screen>/option-1.png", "label": "<screen>-1", "size": "1024x1536" }]`
(size: the nearest to the viewport's aspect). Price it, then run it:

```bash
node .playdreams/scripts/art-gen.mjs quote    --batch art/concepts/<screen>/batch.json
node .playdreams/scripts/art-gen.mjs generate --batch art/concepts/<screen>/batch.json
```

`APPROVAL_REQUIRED` means the quote is above the threshold: ask the human, then retry with
`--approval-request <id>` (`_art-studio.md`). The project's art direction is applied by default and
slop words are stripped from the prompt, so write a plain description.

Prompt guidance for UI mockups (write these plainly; de-sloppify handles slop):
- Name the surface: "UI design mockup" or "game menu screen".
- Describe the layout verbally: "centered vertical button layout with 3 buttons".
- Do NOT hand-write color words — the palette is injected from art-direction.json.
- Add "no text" if the model's text rendering is unreliable.
- Forms before effects — design so the subject reads as a clear dark silhouette before any material, glow, or post-fx; describe authored shape language first, then surface, then lighting.

If a generated concept is rejected, do **not** blindly re-run — invoke the
`art-investigate` skill to diagnose the failure mode (3-strike cap) before
regenerating.

### Step 5: Display Concepts
Feed the concepts into the **Companion** (the shared visual review surface at
`.playdreams/var/companion/` — see Jen's persona "Companion" section and `_companion.md`):
append one event per concept to `.playdreams/var/companion/decisions.events` with the image
`payloadRef` (the `art/concepts/...` path from Step 4, or the rendered HTML mockup
path when no backend is configured), then rebuild the site via
`node .playdreams/scripts/render-companion-site.mjs` and hand the printed
`index.html` path to the director. Companion is the audit/review surface;
`.playdreams/var/jen/art-direction.json` stays canonical. (See Jen's persona for the exact
`appendEvent` calls; on a "modify" use `supersedes`.)

### Step 6: Get Director Selection
Once the HTML concepts are generated, tell the director:
"I've created {N} concept options for {screen_name}. Please review the HTML files in `{concepts_dir}/` and either:
- Tell me your preferred option number
- Describe a combination (e.g., 'layout from #1, colors from #3')
- Request changes and I'll regenerate"

Capture their selection in the conversation, then append the final verdict to the decision-companion round (per Jen's persona) so the choice has an audit trail.

### Step 7: Generate ui-spec.json
From the approved concept direction, generate the per-screen ui-spec.json:

```json
{
  "screen": "{screen_id}",
  "source_screen_spec": "screens-spec.json#{screen_id}",
  "viewport": { "width": 720, "height": 1280 },
  "palette": {
    "primary": "#1a1a2e",
    "secondary": "#16213e",
    "accent": "#e94560",
    "text": "#eaeaea",
    "text_muted": "#8888aa"
  },
  "typography": {
    "title": { "font": "res://assets/fonts/title_font.ttf", "size": 48 },
    "button": { "font": "res://assets/fonts/ui_font.ttf", "size": 24 },
    "body": { "font": "res://assets/fonts/ui_font.ttf", "size": 18 }
  },
  "elements": [],
  "styles": {},
  "assets_needed": []
}
```

Rules for ui-spec.json:
- Every element from screens-spec.json must appear
- node_type must be a valid Godot 4.x Control node type
- Colors must come from the palette (use palette key references where possible)
- Fonts reference res:// paths of `typography.approved` families only — run `art-direction-validate.mjs --theme <ui-spec.json>` before handing it on
- anchor_preset values: "full_rect" (15), "center" (8), "center_top", "center_bottom", "top_left", etc.
- Buttons need min_size at least 44 pt on the worst-case phone — **88 units on a 720-wide canvas** (`_mobile-ui.md` §1 table); run `mobile-ui-check.mjs spec` on the final spec
- VBoxContainer separation: 12-24px typical
- StyleBoxFlat is the default for panels and buttons (no image assets needed)
- Run `node .playdreams/scripts/ui-done-check.mjs <ui-spec.json>` on the final spec: one radius scale, one accent, and the Step 1.6 states present (exit 2 means the pattern spec is missing)

### Step 8: Generate Assets
For items in `assets_needed`:
- **Backgrounds:** generate via `art-gen.mjs` when a backend secret is present (`_art-studio.md`; transparency: `_image-generation.md`); otherwise source from the pd-asset-bank MCP (CC0 search) or use solid palette colors as a placeholder. After generating, run `node .playdreams/scripts/jen-import-presets.mjs <assetPath>` so it lands with the correct Godot import settings.
- **Icons:** Write SVG inline, render to PNG via Playwright, or generate via `art-gen.mjs` for richer icons.
- **Decorative elements:** generate via `art-gen.mjs` when a backend is configured, else asset-bank search.

Save ui-spec.json to the game project: `{project}/.playdreams/ui_specs/{screen_id}.json`

## Multi-Screen Flow
When working on multiple screens:
1. First screen establishes the visual language (full 3-5 concept treatment)
2. Extract a `theme_base` from the approved first screen (palette, typography, button/panel styles)
3. Subsequent screens inherit theme_base — only generate 1-2 layout variations
4. Novel screens (HUD, inventory) may need full concept exploration
5. After all screens approved, do a consistency review pass

## Art Direction Principles (Jen's Rules)
Apply these when creating concepts:
1. **Palette discipline** — Max 5-6 colors. One dominant, one accent, rest supporting.
2. **Visual hierarchy** — Title > primary action > secondary actions > info. Size and contrast create hierarchy.
3. **Readability at scale** — Test at target resolution. Mobile touch targets ≥ 44 pt and text ≥ 11 pt (14 pt body) — measured, in points, not canvas pixels.
4. **Constraint creates identity** — Define visual rules per game and reject what breaks them.
5. **Authored feel** — Avoid generic AI smoothness. Add intentional asymmetry, hand-crafted touches.
6. **Cohesion over excellence** — Consistent average beats inconsistent peaks across all screens.
7. **Authored forms, in order** — silhouette → material → lighting → effects; never let bloom/glow stand in for missing geometry.
