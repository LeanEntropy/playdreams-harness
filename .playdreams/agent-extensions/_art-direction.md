<!-- on-demand: Art direction rules, palette adherence, composition, asset routing, quality bar. -->
# Art Direction Guide

Comprehensive visual direction rules for Full Game development.

## Art Direction JSON (`.playdreams/var/jen/art-direction.json`)

Project-specific visual identity. Generated after design approval, before implementation.

```json
{
  "artStyle": "pixel | vector | stylized | low-poly",
  "visualVibe": "pixel-retro | clean-modern | dark-moody | bright-playful",
  "palette": {
    "background": "#1E1C2E",
    "primary": "#59C778",
    "secondary": "#388CD1",
    "accent": "#F2BF26",
    "danger": "#E63840",
    "ui_text": "#F2F2E6",
    "ui_panel": "#262438"
  },
  "resolution": {
    "playerSize": [64, 64],
    "tileSize": [32, 32],
    "pixelsPerUnit": 16,
    "screenTilesWide": 20
  },
  "assetMapping": {
    "characters": { "source": "asset-bank", "pack": "pixel-platformer" },
    "tiles": { "source": "asset-bank", "pack": "pixel-platformer" },
    "ui": { "source": "asset-bank", "pack": "ui-pack" },
    "custom": []
  },
  "mood": ["cheerful", "bouncy", "saturated"],
  "antiExamples": ["realistic textures", "photographic backgrounds"],
  "juice": "particle_burst_on_collect",
  "sources": {
    "assetSource": "asset-bank | web | genai",
    "referenceImages": "docs/ref-images/analysis.json",
    "starterPacks": ["pixel-platformer", "ui-pack"],
    "userVibeChoice": "bright-playful",
    "web": { "sourcePages": [], "license": "", "attribution": "" }
  },
  "rejectedAlternatives": [
    {
      "asset": "app icon",
      "tried": "inset the approved artwork to 78% to clear the adaptive safe circle",
      "rejectedBecause": "shrinks approved art; it then floats on the background field",
      "date": "2026-08-08"
    }
  ]
}
```

**Rules:**
- Colors are hex strings in JSON. Convert to `Color()` only in GDScript.
- Every `Color()` in the project derives from `palette` (or a lerp/shade of it).
- `antiExamples` tells the agent what styles to AVOID.
- `pixelsPerUnit` ensures consistent scaling across all assets.
- `sources.assetSource` is the **global art source** the user chose (see *Art Source Selection*).
  `assetMapping.<category>.source` uses the same enum (`asset-bank` / `web` / `genai`) and is
  backfilled from the global choice.
- `rejectedAlternatives` records **what was tried on an approved asset and turned down, and why**.
  Append an entry every time the user rejects a proposed change. Read it BEFORE proposing anything
  to an approved asset — otherwise the next agent re-derives the same rejected "improvement" from
  first principles, which is exactly how one icon came back altered three times.

## Approved art is FROZEN AT PIXEL LEVEL

Once the user approves an image, the ONLY permitted operations on it are **scale** and **placement**
into a target slot. Not recolour, not crop, not inset, not edge-bleed, not "remove the band so it
survives the mask". A change with a defensible technical reason is still a change: *"a judgement call
that modifies approved art is not a judgement call, it is a change requiring approval."*

**Solve platform constraints in the CONTAINER, never in the artwork.** The container is everything
around the pixels — canvas size, layer split, a flat background fill, safe-area padding, position,
scale. Every real constraint (adaptive-icon masking, no-alpha store slots, aspect mismatch) has a
container solution; reaching for the artwork means you skipped it.

**If a platform genuinely cannot display the approved image unaltered, STOP AND ASK.** Say plainly
what the platform does, what it would cost the image, and what the options are. Do not pick a fix and
ship it. Then append the outcome to `rejectedAlternatives`.

Structural check: `node .playdreams/scripts/marketing-shots.mjs adaptive check --foreground <fg>
--background <bg> --icon <approved-master>` fails with `master_altered` when the shipped layer is not
the approved master merely scaled and placed. Use it rather than asserting the art is untouched.

## Art Source Selection

Before sourcing **any** art — placeholder/prototype or production — pick where it comes from. This
is a **user choice**, asked **once globally** per game/stage (not silently inferred). Three sources:

| Source | What it is | How |
|--------|-----------|-----|
| **CC0 Assets Library** | CC0 packs (free, instant, consistent) | pd-asset-bank MCP — `_asset-bank.md` |
| **Web CC0** | CC0/CC-BY art from the web (e.g. SVG tiles from Wikimedia Commons) | `WebFetch` + `jen-fetch-web.mjs` — `_web-art-sourcing.md` |
| **GenAI** | ComfyUI / GPT-Image-2 (costs money, cost-gated) | `art-gen.mjs` — `_art-studio.md` (how to run), `_image-generation.md` (prompting) |

**Procedure:**
1. If `.playdreams/var/jen/art-source.json` is absent, **ask the user** via `AskUserQuestion` (3 options:
   CC0 Assets Library / Web CC0 / GenAI). Present it best-pick-style with one-line trade-offs.
2. **Default on defer: GenAI** (ART_ETHOS's authored-quality default; the cost gate still applies,
   so a defer never spends above `JEN_APPROVAL_ABOVE_USD` without approval).
3. **Record it** in `.playdreams/var/jen/art-source.json` (works in both lanes, before `art-direction.json` exists):
   ```json
   { "source": "asset-bank | web | genai", "decidedAt": "<ISO>", "lane": "prototype | production",
     "web": { "sourcePages": [], "license": "", "attribution": "" }, "notes": "" }
   ```
4. **Honor it** for all subsequent art needs this stage. Web = follow `_web-art-sourcing.md`.
5. In the **production** lane, fold the choice into `art-direction.json` (`sources.assetSource`, and
   backfill `assetMapping.<category>.source`). `/promote` folds `.playdreams/var/jen/art-source.json` in at promotion.

**Lanes:** the prompt fires in **both**. Production → part of Stage 1.5 / Gate A (Jen owns it).
Prototype → at the first placeholder-art need, a **light `/jen`** touch runs this procedure once and
writes `.playdreams/var/jen/art-source.json`; honor it thereafter (greybox stays fine until then). Single-source-
per-layer still holds — don't mix sources within a visual category.

**Prototype placeholder art is sized and timed for iteration** (universal; field-measured on a web
prototype). Generate or downscale each image to its **largest on-screen size × the max device pixel
ratio** — typically ≤ 256 px for icons — never a model's 1024² default. *Example:* 32 icons at 1024²
were 7 MB, doubled the bundle (17 MB → 8.3 MB once fixed) and halved smoke fps (~22 → ~11) while
rendering at ≤ ~143 device px. Use only a **fast, cheap** image backend in the prototype lane, honour
the backend the user named, report per-image cost and latency up front, and fail fast (one short
timeout, no 3× retry): a slow premium model that delivers nothing in 15 minutes is worse than emoji
or procedural placeholders.

**Production METHODS are not sources — never put one in the three-way ask.** A method sits *inside*
a source and is recorded per category as `assetMapping.<category>.method`, so one project can use
several. Two exist: **`procedural-bake`** (`jen-bake-surfaces.mjs` — seeded, seamless, engine-agnostic
PBR sets for repeating environment surfaces; greybox-plus ceiling, no authored identity) and
**`video-to-frames`** (a method under **GenAI**: a user-supplied AI video clip → a clean, registered
sprite-frame animation for a character that needs an animated loop/attack/death rather than a static
pose — `_video-to-frames.md`). The harness has **no video-generation backend**, so that clip is always
user-supplied and Jen never initiates one; its chroma key is hard magenta only, and ambient/procedural
motion still belongs to the zero-dep `_draw`/`_process` VFX recipes, not here.

**Learned-matte cutouts (e.g. rembg's `isnet-anime`) are not a finished asset.** Such a model's edge
comes back as a soft rim: dark semi-transparent pixels, or a key/background-coloured tint. Translucent
art (glows, petals, glass) may also lose its alpha. Run the harness finish on the result:
`node .playdreams/scripts/jen-remove-bg.mjs <in.png> <out.png> --defringe-only` applies the shared
edge-band defringe (`scripts/lib/defringe.mjs`) without keying anything. It recolours a black soft rim from the art beside it and despills a cast rim. Colours the opaque art
already uses are left alone. Then check that translucent parts kept their hue. Prefer a flat-key
generation (`jen-remove-bg.mjs`) over a learned matte whenever the asset is generated.

### `procedural-bake` — the run and its output contract

`node .playdreams/scripts/jen-bake-surfaces.mjs --all --out art/surfaces` (also `--surface <id>`
`--seed <n>` `--size <px>`). Offline, seeded, **CPU** — no browser, no WebGL, no new dependency —
and byte-repeatable from the seed. It reads the data-only catalog in `.playdreams/art-surfaces/`
(MVP: `ground`, `masonry`, `metal`).

Per surface it emits a matched set plus a `<surface>.bake.json` output contract:

| File | Color space | Semantics |
|---|---|---|
| `<surface>_albedo.png` | sRGB | base color |
| `<surface>_normal.png` | linear | tangent-space, **OpenGL +Y up** |
| `<surface>_orm.png` | linear | **R = occlusion, G = roughness, B = metallic** |

Seamless by construction. `node .playdreams/scripts/surface-validate.mjs --dir <out>` measures the
wrap seam, normal unit-length, ORM semantics and mip-safety; the bake self-validates, so a failed
set never reaches the game. Honest ceiling: **greybox-plus** — no parallax occlusion and no
stochastic de-tiling, both of which are per-fragment.

### `blender-3d` — a 3D model rendered to sprites or exported as a prop

A method under any source that yields a 3D model: the `blender-assets` skill renders directional
sprite sheets from a fixed orthographic rig, or audits and exports a low-poly prop per engine.
Blender is optional — without it the skill says so and the category uses another method.

## Style recipes (load on demand)

- **Hand-drawn paper** (ballpoint/pencil on a notebook page, line boil, paper grain, ink palette,
  hand-lettered UI, margin doodles) — cozy/casual/board/puzzle or "sketchbook" asks:
  `_style-hand-drawn-paper.md`.
- **3D worlds** (the camera looks out across an environment, any engine): the `world-taste` skill —
  20 directions with sun/fog/palette numbers, a world block in `art-direction.json`, a slop list for
  judging captures; engine mapping in `_world-taste-godot.md` / `_world-taste-unity.md`.

## Tile / card / board pieces — fidelity is layering, not shading tech

**Scope: tile/card/board family** (mahjong, match-3, solitaire, sudoku, bubble, chips). A premium
piece is authored art stacked as separate layers on a stock material with a white tint — no per-piece
shader; all depth is painted in. If pieces look like stickers, fix in this order: soft-shadow sprite →
smooth gradient side-wall → remove the hard keyline.

| # | Layer | Rule |
|---|---|---|
| 1 | Shadow | separate node BELOW the piece, mounted on the cell/board as a **sibling** — a lifted piece must not drag its resting shadow |
| 2 | Back | face-down sprite in the body slot |
| 3 | Body (slab) | bevel, gloss and side-wall painted in; material/colour variants are **body-sprite swaps**, never tints |
| 4 | Glyph / face | separate transparent sprite at its own trimmed size, offset up-left onto the lit face; never stretched to the body |
| 5 | Gloss / sheen | **state only** (selection, hint) — absent at rest |
| 6 | Overlay | badges / lock / defect, empty at rest |

- **Resting piece = shadow + body + glyph.** Body and glyph are always separate, independently tinted
  nodes — never one baked image, never a shared parent tint (it re-tints the glyph on every material
  swap; a baked composite kills reskin-once).
- **Super-sample.** Author each layer at ≥ ~4× its on-screen area and let the board fit scale it down.
  Never scale up; only the fit-scale sets on-screen size.
- **Soft-shadow sprite = tone in alpha.** Pure black RGB(0,0,0), all tone in alpha (a grey fill is the
  amateur version); peak alpha ≈ 0.8; heavy gaussian feather (~10% of width for the 10→90% rise);
  opaque core ~70% of width; **bottom-weighted**. White-tinted at runtime — one PNG serves every piece.
  Resting: on the cell, offset below centre. Lifted: swap to a larger centred blob and fade its alpha
  in (an animation, not a timed state change). Script it (a radial-gaussian blob) — exact and free.
- **Side-wall = right + bottom thickness, a smooth gradient** darkening sharply in the outer few
  percent — never a flat two-tone band. Gloss = a bright band near mid-height; light from top-left.
  **No hard black keyline**: separation comes from bevel highlight, darker side-wall and the shadow.
  Put the side-wall entirely in the 9-slice's stretchable margins (thick right/bottom, thin top/left).
- **Glyphs:** one transparent base per face on a square canvas (SVG → raster is cleanest), never a
  composed full piece.
- **Measure a best-in-class reference first, then author your own art into the same structure** (layer
  stack, size grid, recipe). Extracted competitor binaries stay external, read-only, never committed.
  Prove it as a complete theme (all faces + back) on the real running board; judge body, shadow and
  side-wall before glyph detail.

*Example (one teardown, a starting grid to scale, not a rule):* body 271×333 with 9-slice L56/T0/R58/B0;
glyph canvas 302×302 offset ≈ −3.3% X / +3.6% Y; shadow 415×480, peak α 0.79, ~41 px feather; rendered
at ≈ 0.32× author size.

## Recurring characters

Identity lives in `.playdreams/var/jen/character-sheet-<name>.json`, pinned to a user-approved
baseline. Views regenerate from that baseline only: `art-gen.mjs generate --character <name>`, and
art-gen refuses a label naming a sheeted character without it. See the `character-identity` skill.

## Concepts the game can render

A concept image for a real-time game is a **target someone must build**, often an automated
build-and-compare loop. A gorgeous painting no engine scene can reach makes that loop fail forever
and costs the user the time it took to notice. Applies to environment, prop and character concepts
for 3D games and to painted 2D scenes; a pure illustration (key art, a store banner) is exempt.

**Before painting, read the brief's camera** (height, distance, field of view, where the horizon
sits) and the target tier (`targets`, the art direction's budget). If the brief has none, ask once.

**Each image passes this list before you show it** (open it and check; mark PASS, PASS with notes
naming the cheap trick a part needs, or OVERREACH naming what goes beyond, which the build then
treats as optional):

1. **The real game camera**: the brief's height, distance and FOV. No telephoto vista,
   worm's-eye hero angle or camera inside foliage the player never gets.
2. **Readable, simplified silhouettes** at the size the player sees them; no fine carving or clutter.
3. **Detail falls off with distance**: surface detail near the camera, simpler colour areas in
   the mid ground, flat tones far away. Never even high-frequency detail across the frame.
4. **Foliage a renderer can instance**: clumped tufts and card-cluster canopies with a few big
   lobes; the composition still works at half the density. No individually modelled leaves.
5. **Three or four depth layers**, a still far backdrop, and fog or haze that hides the draw distance.
6. **Modest light**: one key, a soft fill, height fog. Light through gaps as a few soft shafts or
   dapples; no volumetric spectacle and no look that depends on heavy bloom or post.
7. **Water a shader can do**: sky reflection, one broken sun streak, a depth colour gradient. No
   ray-traced caustics or painted foam lines.
8. **Sparse particles**, **few hero objects** (the rest is repeatable kit), and it **reads as an
   in-engine screenshot**, not a painting: no brush texture, no lighting a renderer cannot reproduce.

When the user approves a concept, they approve the look AND this feasibility; say which notes
need a specific technique. Reference images of shipped real-time games in the same engine are the
best evidence of what is reachable (§ Visual references): name them in the brief.

**Paid 3D from an image** (image-to-3D, auto-rig, animation by an external provider): show the user
the exact source image that will be sent and the quote, and wait for a yes on THAT image; a
different image is a new approval. The model that comes back goes through `blender-assets`
§ 3 (inspect, clean, re-import check) before it lands in `art/`. Within the Art Studio, the quote
and approval flow in `_jen-tools.md` § Spend and approvals already applies; generation inside the
owner's threshold or daily limit runs without a per-image question.

**Visual QA against approved references (on request).** When the user asks to compare delivered
art or game captures with what was approved: use the project's approved references when they
exist (approved entries in `art-direction.json`, frozen approved art: § Approved art is FROZEN;
a star in the Gallery is a favourite, not an approval), flag any delivered asset whose registry record is superseded
(retired), and measure with `jen-value-map.mjs`, `jen-color-check.mjs` and a `jen-composite.mjs`
side by side. Name each mismatch concretely (what, where, by how much). It is an offer, never a
default step and never a gate.

## Best Pick + Alternatives Pattern

Build the options with the `inspiration` skill (prime, wildcards, mutually exclusive directions,
discards shown) and present only after `jen-inspiration-check.mjs` passes; for art direction the
Gate A stamp refuses without a passing record.

At every **major** art decision, present:

1. **Best pick** (prominent, with reasoning):
   > "For your forest platformer, I recommend the **Pixel Platformer pack** (pixel retro style, 120 sprites). The warm greens match your concept. Style score: Excellent."

2. **Two alternatives** (one line each):
   > "Alternatives:
   > - **Abstract Platformer** -- vector/geometric, cleaner and more modern
   > - **Custom pixel art** -- I can generate unique sprites via AI (~5 sec each)"

3. **Invitation** (always):
   > "Want to explore any of these, or should I proceed with the pixel pack?"

**When to use full pattern (major decisions):**
Art source (asset-bank / web / GenAI), art style, palette choice, UI theme, asset pack selection,
entity art.

**When to be silent (mechanical decisions):**
File paths, `.import` config, color math (hex-to-Color), asset file placement.

## Design sources — before drawing any existing screen

`node .playdreams/scripts/design-sources.mjs "<screen or feature>" [--json]` lists every source that
defines it: `docs/features/*`, GDD sections, research/teardown/reference docs, the shipped `.tscn` and
its HUD node list, unmerged branches and other worktrees touching matching paths, history on all refs,
and Figma references under `ui/`. Paste its output (or the relevant lines) into the proposal.

- A `DIVERGES` line — a decided spec whose screen section disagrees with the teardown it cites — goes
  to the user as one question. Never pick a side silently.
- A spec that exists only on a branch is still a source: name the branch, ask whether it is current.
- Keep the shipped hierarchy (node order, HUD grouping) unless the user asked to change it.
- On a rejection, restate what was rejected before changing anything; the correction touches the
  rejected execution, never the elements the user did not remove.
- Composites: show the clean background beside the composite; against a reference, quote
  `jen-value-map.mjs <ref.png> <candidate.png>` (grid delta + hotspot offset; reject code
  `composition`; JPEG inputs decode through ffmpeg).
- High-stakes deliverable: propose a fresh-context visual review to the user in one line (what it
  would check). It runs only on their yes, as its own dispatch — never inside the art dispatch.

## Brownfield: respect the shipped look

**Scope: universal — any game that already shipped** (installed via `/install-to-existing-game`). Real
players already recognise it, so the project's art ethos is a **preservation** doctrine with a bounded
refresh lane, not a restyle.

- **Derive the ethos from the shipped assets**, citing files: the visual language, the palette rules
  already in the art (e.g. one hue per vehicle), the separate art lanes (3D world / in-world props /
  flat UI glyphs), the juice grammar. It inherits the canonical `ART_ETHOS.md`.
- **The bar** for any change is not "is it nicer?" but "does it raise polish without breaking the
  identity a returning player knows?" Every new or refreshed asset must sit beside the shipped art in
  one screenshot and read as the same game.
- **Gate A offers the choice**: keep the identity plus a bounded refresh lane, or a deliberate restyle.
  The director picks; default to preservation.
- **The refresh lane lists its moves, all additive**: store icon/feature graphic and wordmark (most
  visible, zero gameplay risk), a theme pass that reuses the existing 9-slices and glyphs, juice
  emphasis built from the existing effect grammar, palette variants inside the existing rules. **Out of
  scope without an explicit call:** re-modelling, a new render style, a new particle system, a new UI
  idiom — those are identity changes.
- **Extend, don't replace**: new content follows the existing template (an atlas template varied by
  parameters), recolours go through the existing tint system.
- When the director is silent, take the conservative default, record it in `art-direction.json`, and
  say it is revisitable. Never restyle the identity under the banner of "polish".

## Recording the verdict — the art gate (Godot + Unity; web exempt)

Jen records every UI verdict with `node .playdreams/scripts/jen-verdict.mjs --verdict accepted|rejected --png <capture pngPath> --feature <id>`. Only Jen may run it (a dispatched `jen` subagent, or the
main session under `/jen`) — a PreToolUse hook (`art-record-guard.mjs`) denies everyone else, and
denies any hand-write of `feature-verify.json`, `ui-baseline.json` or `ui-hash-cache.json`. The PNG
must be the capture record's `pngPath` with a well-formed `pngSha256`; otherwise re-capture.
`--scope still|cycle|scene` names what was judged (ART_ETHOS § Review scopes); the gate below needs
`scene` or unscoped — an accepted `still` or `cycle` record never clears it.

- **Feature start (structural):** an `/execute-plan` production feature starts with
  `scope-state.mjs set-feature --start <id>`, which starts the ledger feature and stamps its UI
  baseline (Jen-class digest + file list). Start is no-ops in the prototype lane and on web, run under one lock (a failed stamp undoes only the
  start's own ledger fields), and REFUSE while another feature is in flight or for an id that already
  has a baseline (baselines are immutable, even after `done`). Uncommitted or untracked Jen-class
  files at start do NOT refuse it: the baseline records `startDirty` and the paths (no git:
  `unverifiable`), and the gate repeats that as a WARNING on its pass or block message — those files
  may hold UI Jen never judged. The first stamp records `artGate.since` in the ledger:
  before it, a feature without a baseline is grandfathered; after it, a missing or mismatched
  baseline blocks as UNVERIFIABLE.
- **At `done`:** if the Jen-class files (`scenes/ui/`, `scripts/ui/`, themes, `art/`, `assets/` —
  the ownership classifier's set, import sidecars and engine caches excluded, git-ignored assets
  included) differ from the baseline — edited, added or deleted — the turn-end gate blocks until an
  ACCEPTED Jen verdict on the current UI is recorded for that feature. A rejected verdict never passes.
  Every decision, block or pass, is made on freshly re-hashed bytes (the hash cache is refreshed
  from them, never trusted for a verdict).
- **It is a GUARDRAIL, not a trust boundary.** The guard stops honest shortcuts (hand-writing or
  git-restoring a record, copying one into place, interpreter one-liners, a non-Jen `jen-verdict`
  run). Read-only git (`show`, `cat-file`, `log`, `diff`, `blame`) stays allowed unless its
  output is redirected or piped into a write. A deliberate bypass — a script that assembles the path at runtime and writes the file — is
  possible and not detected.
- **Limits:** the `/jen` persona is self-asserted inside the main session; UI built only inside a
  dev-owned script is not caught by path class; git-ignored Jen assets are invisible to the
  dirty-start warning; a parallel story started while another feature is in flight is not
  gated; the web engine is exempt (its style-card is offered, never gated).

## Proactive Touchpoints

Six dedicated art direction touchpoints:
1. **After approval** -- "Let me set up the visual direction. Here's my recommendation..."
2. **Before UI/HUD** -- "We're about to build the UI. Here are 3 theme options..." (an existing screen: run `design-sources.mjs` first)
3. **On new reference uploads** -- "I see your reference! Extracting: [analysis]. Adjust direction?"
4. **On template placeholders** -- "This template has placeholder art for [X]. Better options..."
5. **After first build** -- "Build ready! I noticed [visual issue]. Here's what I'd improve..."
6. **When adding entities** -- "For the [enemy/collectible], I found these matching assets..."

## Composition Rules

1. Player sprite is 1.5-2x the size of collectibles
2. Enemies are visually distinct from player (different hue or shape family)
3. Background has lower saturation and contrast than foreground
4. Interactive platforms have visible edges/borders
5. Most important UI is in top-left or top-center
6. At least one particle/tween for player feedback

## Palette Adherence

Every `Color()` derives from art-direction.json palette:
- Lighter: lerp toward white by 30%
- Darker: lerp toward black by 30%
- Transparent: same RGB, alpha 0.5
- Disabled: desaturate by 50%

## Scale Consistency

All entities in the same visual layer use consistent scale:
- Player = reference size (from `resolution.playerSize`)
- Enemies: 0.75x to 1.5x player
- Collectibles: 0.375x to 0.5x player
- Tiles: from `resolution.tileSize`

## Single-Source-Per-Layer

Never mix asset sources within a visual category:
- All character sprites from ONE source
- All tiles from ONE source
- All UI from ONE source

Check `assetMapping` in art-direction.json before importing. If a new asset breaks single-source, flag to user.

## Placeholder Replacement

```
Template has colored rectangles/shapes? -> REPLACE with CC0 Assets Library sprites immediately
Template has CC0 library assets matching art style? -> KEEP unless user requests change
Template has assets NOT matching chosen style? -> Search for style-consistent replacements
User uploaded reference images with specific art? -> Import those directly
Building from scratch (no template)? -> Import all needed assets before writing scenes
```

## CC0 Assets Library Differentiation

The 71,500 CC0 library assets share a recognizable style. Two games using the same packs look identical. Differentiate with:

1. **Color tinting** via `modulate` -- cheapest, most effective
2. **Shader recipes** -- CRT filter, palette-swap, pixelation, outline shader
3. **Global color grading** via WorldEnvironment color correction
4. **Unique backgrounds** -- same foreground assets, different backdrop
5. **Particle effects and juice** -- different VFX make identical sprites feel different
6. **Camera and composition** -- zoom level, angle, HUD placement change the feel

## CC0 Assets Library Usage

First resolve the **source** (*Art Source Selection* above). The routing below applies **when the
chosen source is `asset-bank`**; for `web` follow `_web-art-sourcing.md`, for `genai` follow
`_image-generation.md`.

### Smart Routing (source = asset-bank)
```
Need art for entity ->
  1. Search the CC0 Assets Library (free, instant, consistent)
     -> styleScore > 65? USE IT
  2. Check user-uploaded reference images/assets
     -> Classified as "game-asset"? Import directly
  3. If no good match, tell user and use the best library result
```

### Proactive Inventory
After template install, call `get_project_assets()` to see installed packs, then `get_pack_contents()` for each. Map assets to game entities in art-direction.json.

## Visual references — look before you propose (research rule, binding)

Discussing or offering UI or visuals based on other sources (a game, a video, images, a site) means
you have **processed those sources' visuals first**. A text description of a game's look (a review, a
store blurb, a wiki page, a search snippet) is never enough on its own. Binds the orchestrator, Jen,
Civi (a design claim about another game's screens, flow or layout) and every research dispatch.

- **Images:** fetch or locate the actual images (store screenshots, press kits, image-search
  results, user-supplied files) into the game directory (`refs/…`, credited in `refs/CREDITS.md`)
  and open each one with Read. An image-search result counts only once the image itself is opened.
- **Video:** never reason from the title, description or transcript. Extract frames with
  `video-read.mjs` (the `video-read` skill: `init` + `run`, cited `f_####` frames; ffmpeg preflight
  is `jen-frames-ffmpeg.mjs`) and open the frames you draw conclusions from.
- **Detail:** `jen-zoom.mjs --in <png> --box x,y,w,h --scale 4` for a HUD element, glyph or edge.
- **Genre reference screens and competitor boards.** A genre's pd-gdk reference screens:
  `gdk-reference-screens.mjs <saved gdk_list_reference_screens answer, or genre details> --fetch`
  caches every one and prints its path.
  A screen's pattern (what to borrow, what must differ) is a checked spec, `pattern-check.mjs screen`
  (`ui-concept-generation` Step 1.6). A competitor study follows `_competitor-study.md`; its boards
  live in `.playdreams/var/<owner>/refs/<study>/`, not the game directory's `refs/` above.
- **Name what you looked at.** Every answer or proposal built on references lists the visuals examined
  (paths or URLs of the opened images/frames). An inspiration record carries them in `visualSources`
  — `jen-inspiration-check.mjs` FAILS a record whose directions cite `references` without existing
  image/frame paths there (so the Gate A stamp refuses it too).
- **Attributable images of the states that matter.** Each image has a source you can name (a store
  page, a press kit, a wiki, a video frame with its time) and the claim rests on images that show
  the relevant states: for a crafting UI, the empty, partly filled, ready and failed states and how
  you reach it, not one hero shot. Per screen, write what you saw (layout, hierarchy, feedback), cite
  the images, and list the **gaps**: states you found no image for. A gap is said, never filled in
  from text or memory. Many studies give a reference board (the images side by side, labelled).
- **PDFs: view the figures.** A PDF with figures, diagrams or screenshots is read as pages, not as
  extracted text: open it with Read and its `pages` range (the pages arrive as images), or render the
  pages first when your tool cannot. Text extraction drops exactly the diagrams the claim needs.
- **Research copies stay research.** Third-party screenshots stay out of anything published (store
  images, marketing, a shared page). The harness gitignores `refs/` by default (repo root and a
  one-level game dir); to commit them, add `!/refs/` and `!/*/refs/` to `.gitignore`. Credit them where
  they are kept and give the user the source links. A mock-up adapts the PATTERN in the game's own style, never the art.
- **None reachable → stop and say so.** No images found, a paywall, a video you cannot extract: tell
  the user what you could not see and ask for screenshots or a clip. Do not proceed from text.
- **Text-only solely on the user's explicit say-so** in this conversation; record their words in
  `visualSources.textOnlyApprovedByUser` and say in the answer that it rests on text.

## Reference Image Analysis

Save structured analysis to `docs/ref-images/analysis.json`:
```json
{
  "images": [{
    "file": "reference1.png",
    "type": "reference",
    "camera": { "type": "2d", "angle": "side-view", "config": "Camera2D, zoom 1.5" },
    "colors": [
      { "hex": "#2D1B2E", "role": "background" },
      { "hex": "#5FCF80", "role": "primary" }
    ],
    "artStyle": "pixel",
    "scale": "player 1/8 screen height",
    "mood": ["mysterious", "lush"],
    "use": "style reference"
  }]
}
```

## Genre UI Strategy

| Genre | UI Density | Key Elements | Panel Style |
|-------|-----------|-------------|-------------|
| Casual puzzle | Minimal, bottom HUD | Score, moves, level | Rounded, soft shadow |
| Platformer | Top HUD bar | Health, lives, score | Angular, thin border |
| RPG | Dense, multiple panels | HP, MP, inventory | Dark panels, ornate trim |
| Shooter | Minimal, corners only | Ammo, health, score | Transparent overlay |
| Tower Defense | Side panel + top bar | Gold, wave, tower menu | Opaque, grid-like |

**Mobile targets:** genre density is the start; sizes, safe areas, aspects and the F2P screen
patterns live in the mobile pack — `_mobile-ui.md` (index), `_mobile-ui-patterns.md`,
`_mobile-ui-resources.md`. Audit a screen with the `mobile-ui-audit` skill (`mobile-ui-check.mjs`).

## Theme Generation

Jen creates `resources/game_theme.tres` from art-direction.json palette:
- Button colors from palette primary/accent
- Panel backgrounds from palette background (desaturated)
- Font choice matching art style (pixel font for pixel art, sans-serif for vector)
- Apply to root CanvasLayer so all children inherit

## Theme Resource Generation Recipe

Generate `resources/game_theme.tres` from `.playdreams/var/jen/art-direction.json`. Apply to root Control or CanvasLayer so all children inherit.

```gdscript
# theme_generator.gd — generate once during setup, apply to root UI node
extends Node

func generate_theme(palette: Dictionary) -> Theme:
	var theme: Theme = Theme.new()
	# Panel
	var panel_sb: StyleBoxFlat = StyleBoxFlat.new()
	panel_sb.bg_color = Color(palette["ui_panel"])
	panel_sb.set_corner_radius_all(4)
	theme.set_stylebox("panel", "PanelContainer", panel_sb)
	# Button normal
	var btn_sb: StyleBoxFlat = StyleBoxFlat.new()
	btn_sb.bg_color = Color(palette["primary"])
	btn_sb.set_corner_radius_all(3)
	btn_sb.content_margin_left = 12.0
	btn_sb.content_margin_right = 12.0
	btn_sb.content_margin_top = 6.0
	btn_sb.content_margin_bottom = 6.0
	theme.set_stylebox("normal", "Button", btn_sb)
	# Button hover
	var btn_hover: StyleBoxFlat = btn_sb.duplicate()
	btn_hover.bg_color = Color(palette["accent"])
	theme.set_stylebox("hover", "Button", btn_hover)
	# Text colors
	theme.set_color("font_color", "Label", Color(palette["ui_text"]))
	theme.set_color("font_color", "Button", Color(palette["ui_text"]))
	return theme
```

**Font choice logic:**
- `artStyle == "pixel"` -> use a pixel font (e.g. m5x7, Press Start 2P)
- `artStyle == "vector" or "stylized"` -> use a clean sans-serif (Noto Sans, Open Sans)
- `artStyle == "low-poly"` -> use a geometric sans-serif (Montserrat, Rajdhani)

**Apply to scene tree:**
```gdscript
# In your main scene _ready():
func _ready() -> void:
	var theme: Theme = ThemeGenerator.generate_theme(palette)
	$UI.theme = theme  # All UI children inherit
```

## WorldEnvironment Color Grading Recipe

Add a `WorldEnvironment` node to your main scene for global color grading. This tints all library assets to match your palette without modifying sprites.

```gdscript
# color_grading.gd — attach to a WorldEnvironment node
extends WorldEnvironment

func setup_color_grading(vibe: String, palette: Dictionary) -> void:
	var env: Environment = Environment.new()
	env.background_mode = Environment.BG_CANVAS
	env.adjustment_enabled = true
	env.adjustment_brightness = 1.0
	env.adjustment_contrast = 1.0
	env.adjustment_saturation = 1.0

	match vibe:
		"pixel-retro":
			env.adjustment_contrast = 1.15
			env.adjustment_saturation = 0.85
			env.glow_enabled = true
			env.glow_intensity = 0.3
			env.glow_bloom = 0.1
		"clean-modern":
			env.adjustment_brightness = 1.05
			env.adjustment_saturation = 0.95
		"dark-moody":
			env.adjustment_brightness = 0.85
			env.adjustment_contrast = 1.2
			env.adjustment_saturation = 0.7
		"bright-playful":
			env.adjustment_brightness = 1.1
			env.adjustment_saturation = 1.25

	self.environment = env
```

**Usage:** Add a `WorldEnvironment` node at the top of your main scene tree, attach this script, and call `setup_color_grading()` in `_ready()` with the vibe from `art-direction.json`.

## Shader Recipe Starters

For library-asset differentiation shaders (CRT/retro, palette-swap, outline, glow, transitions), do NOT
write from scratch: query `search_recipes(category: shader)` on the `pd-godot-engineering` MCP
(pre-built: `godotshaders-crt-retro`, `godotshaders-outlines-glow`, `godotshaders-color-grading`,
`godotshaders-2d-special`, `godotshaders-transitions`, …) and see `_godot-shader-specialist.md` for
web-export (GL Compatibility) constraints, uniform patterns, and palette-uniform integration. Apply via
`CanvasItem.material` on sprites or as a screen-space effect on a `ColorRect`.

**Apply a shader to a sprite:**
```gdscript
var mat: ShaderMaterial = ShaderMaterial.new()
mat.shader = load("res://shaders/outline.gdshader")
mat.set_shader_parameter("outline_color", Color(palette["accent"]))
$Sprite2D.material = mat
```

## Android adaptive icons — the launcher geometry

An app icon is the one asset whose delivered form is **not** the file you author, and getting this
wrong is invisible to every existing check: the source PNGs are correct, the assets are packaged, the
Tier 0 manifest gate and Tier 0.5 package audit both pass, and the launcher icon is still destroyed.
A verification that only applies circle/squircle **masks** to the artwork reports "0% loss" for a
catastrophically cropped icon, because **masking is the LAST pipeline stage and the viewport crop
happens before it**.

### The three nested rectangles

| Region | Size | Of the canvas | What it is |
|--------|------|---------------|------------|
| Canvas | **108 × 108 dp** | 100% | what you author. Godot: `432 × 432 px` (108 dp @ xxxhdpi, 4×) |
| Reserved band | **18 dp per side** | — | held back by the system for parallax/pulse; **discarded** |
| **Viewport** | **72 × 72 dp** | 66.67% linear, **44.4% by area** | the only region ever composited. 288 px on a 432 canvas |
| **Safe zone** | **66 × 66 dp** | 61.1% linear | survives every OEM mask shape. 264 px on a 432 canvas |

A circle mask inscribed in the viewport keeps π/4 = 78.5% of the viewport — about **34.9% of the
authored canvas**. Sources: [Create adaptive icons](https://developer.android.com/develop/ui/views/launch/icon_design_adaptive)
("Size all layers to 108x108 dp"; "The outer 18 dp on each of the four sides of the layers is reserved
for masking and to create visual effects such as parallax or pulsing"; "the inner 66x66 dp of the icon
appears within the masked viewport") and
[`AdaptiveIconDrawable`](https://developer.android.com/reference/android/graphics/drawable/AdaptiveIconDrawable)
(`getExtraInsetFraction()` = ¼ of the viewport per side → 72 × 0.25 = 18).

So a **full-bleed design dropped into `adaptive_foreground` is cropped to its central 66.67% and
scaled ~1.5× on device.** That shipped a launcher icon showing two giant tiles with the ground, brand
band and wordmark gone — past every green gate.

### 1. METHOD — fill the viewport exactly

Scale the approved master to **exactly fill the 72 dp viewport** (288 × 288 centred on 432 × 432) so
the system's viewport crop returns the master unchanged. This is also the only operation an approved
image permits — scale + placement (see *Approved art is FROZEN*).

- **Do NOT inset smaller** — the art then floats on the background field (visually rejected).
- **Do NOT full-bleed** — that is the bug.
- **Background is ONE FLAT SOLID COLOUR**, sampled from the artwork's ground. **Never bleed the
  artwork's edge pixels outward** — it reads as smearing on device.

Don't do the arithmetic by hand; the tool does it:

```bash
node .playdreams/scripts/marketing-shots.mjs adaptive build --icon art/marketing/icon-master.png
# → art/marketing/android/adaptive_foreground_432x432.png + adaptive_background_432x432.png
#   + adaptive-icon.json (master sha256, geometry, background colour)
```

### 2. SLOT MATRIX — only two slots are viewport-scaled

| Slot | Treatment |
|------|-----------|
| `adaptive_foreground` / `adaptive_background` | **viewport-scaled** — the method above |
| Legacy pre-adaptive launcher icon (Godot `main_192x192`) | **full-bleed**, unchanged |
| Play Store 512 × 512 | **full-bleed**, unchanged |
| Entire iOS set | **full-bleed**, unchanged |
| `adaptive_monochrome` | by spec a **flat single-colour system-tinted silhouette** — it cannot carry colour, gradients or a wordmark |

### 3. VERIFICATION — render the real pipeline, on the packaged artifact

Composite foreground over background on the 108 dp canvas → **crop to the 72 dp viewport** → scale →
**then** mask. Inspect at true launcher sizes, across the density buckets the export emits (rounding
drift between mipmaps is real), and **on the packaged artifact, not the source PNGs**.

```bash
node .playdreams/scripts/marketing-shots.mjs adaptive check \
  --foreground <fg.png> --background <bg.png> [--monochrome <mono.png>] --icon <approved-master.png>
```

Exit 1 on any of: `layers_identical` (foreground and background byte-identical — the bug's exact
signature, and trivially assertable in a package audit too), `foreground_exceeds_viewport`,
`foreground_underfills_viewport`, `background_not_flat`, `background_transparent`,
`monochrome_not_single_colour`, `master_altered`. It warns on `safe_zone_spill` when >25% of the
foreground rides outside the 66 dp circle — check no wordmark or brand band lives there.

## Visual proofs are REAL RENDERS, never composites

When asked for a before/after visual proof of a proposed art/UI change: **implement the change, render
it in-engine, and capture it through the runtime capture harness** (`run-capture.mjs` /
`unity-capture` / `run-web-capture.mjs`). Report the returned absolute `pngPath`.

**2D photo-compositing over a gameplay screenshot is forbidden as a stand-in for a render.** It is
artifact-prone (stray frames on masked edges, cropped/overlapping elements, grey boxes behind text,
faded blooms on buttons) and — the structural problem — it **cannot demonstrate asset-level changes at
all**: glyph size, sprite size, atlas swaps. So the proof misrepresents the proposal and gives a false
read on direction. A whole composite-based mockup batch was rejected 100% by the director for exactly
this.

2D image editing is legitimate for **arranging real renders side by side** (a before/after strip, a
contact sheet, callout arrows over a genuine capture) — never for faking the change itself. If a
change is too expensive to render, say so and propose the cheapest real render instead; do not
substitute a composite.

## Type: never slice a rendered wordmark per letter

Splitting a rendered raster wordmark into clean per-letter layers is a **known-weak path — do not
attempt it.** Anti-aliased rendered type has touching letters, a shared drop shadow and soft edges, so
raster-glyph slicing produces torn, clipped, low-quality glyphs; across many art dispatches over hours
it never converged and was abandoned.

- Need per-letter animation? **Author each letter as a first-class element from the start** — vector
  or text nodes, or separately generated glyphs, each with its own transform.
- Otherwise **animate the whole wordmark as one image**.

Decide this before the wordmark is rendered. After it is a flat raster, the choice is already made.

## First Playable Visual Quality Bar

Four requirements, in order of importance:
1. **Consistent art style** -- every element looks like it belongs in the same game
2. **A color palette** -- 4-6 colors used throughout, with role assignments
3. **Readable game state** -- player can see: where they are, what they interact with, what hurts them, score/progress
4. **One "juice" effect** -- screen shake, particle burst, scale bounce, or camera zoom
