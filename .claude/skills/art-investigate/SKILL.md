---
name: art-investigate
description: Diagnose a rejected generated image against the failure catalogue and apply the matching corrective action before any retry. Run after a generated image is rejected (by QA or a human), before regenerating.
---
<!-- GENERATED from .playdreams/skills/art-investigate/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Art Investigate

When a generated image (studio `art_generate_image` / `art-gen.mjs generate`) is rejected, do NOT re-run with the same prompt
and a new seed and hope. Each retry spends real budget (logged to
`.playdreams/var/jen/cost-ledger.jsonl` via `cost-ledger.mjs`). Diagnose first, fix the actual
failure mode, then regenerate once.

## When to Use

- **First, measure:** `node .playdreams/scripts/jen-asset-qa.mjs --in <png> [--grid CxR]`. Its
  findings are facts, not opinions: `halo` and `holes` map to entry 7, `clipped` and `no-alpha` to a
  re-crop or a background pass, and a failing cell in a `--grid` run is entry 12.
- A generated concept/asset was rejected by the director or by screenshot review.
- A generated result is visibly wrong (fried, off-palette, unreadable,
  haloed, generic).
- BEFORE generating a second time on the same asset (every retry is a new paid studio request).

## The 3-Strike Cap

You get **three** corrective attempts on one asset. Each attempt = one diagnosis
from the catalogue below + the matching fix + one regenerate. After the third
failed attempt, **STOP** and surface to the user: report what you tried, what the
catalogue said, the running cost (`node .playdreams/scripts/cost-ledger.mjs --report`),
and ask for direction (different backend, manual reference, different model, or
abandon the generation path for asset-bank search). Do not silently keep burning.

## Failure Catalogue

Match the symptom, apply the one corrective action, regenerate once. If the same
mode recurs after its fix, it counts as a strike — move on, do not repeat the
identical fix.

### 1. Seed collapse
- **Diagnostic:** the image is (near) identical regardless of the `seed` you pass.
- **Fix:** the seed is not reaching the backend, or the prompt is so
  over-constrained it has one solution. Vary the seed AND restructure the prompt
  (reorder clauses, swap synonyms, change the composition phrasing) so the
  sampler has room to move.

### 2. CFG overcook
- **Diagnostic:** fried / oversaturated / crunchy edges / blown highlights.
- **Fix:** lower `cfg` (guidance scale). The model is being forced too hard onto
  the prompt. Drop a step or two and regenerate.

### 3. Palette hijack
- **Diagnostic:** the model ignores the art-direction palette and invents its own
  colors.
- **Fix:** restate the palette **concretely** — name the hex values and what they
  are for ("background #2b2b2b, primary #c0392b") and move the palette clause to
  the **head** of the prompt, not the tail. The de-sloppify pass already appends
  `palette:`; if it is being ignored, lead with it.

### 4. Tiling seam (seamless textures only)
- **Diagnostic:** a visible seam where the texture is meant to tile edge-to-edge.
- **Fix (two routes, pick one):**
  - **At generation:** the backend's seamless / tiling workflow (ComfyUI tiling
    node or the seamless flag) rather than a plain text-to-image call; check the
    VAE — a mismatched VAE introduces edge artifacts that break tiling.
  - **After generation (no regenerate):** `node .playdreams/scripts/jen-make-tileable.mjs
    <in.png> --out <out.png>` — a mean-preserving half-offset cross-fade plus a
    low-frequency colour flatten for irregular textures (grass, rock, noise);
    `--regular` for bricks, tiles and grids (resize only, never blended, with an
    edge-alignment check). It writes `<out>.3x3.png` to look at and reports the
    `jen-seam-check.mjs` measure.

### 5. 64px readability failure
- **Diagnostic:** the asset looks fine full-size but the silhouette breaks,
  details mud together, or it is unidentifiable at game scale (64px).
- **Fix:** simplify — strip fine detail, increase contrast between the subject
  and its surroundings, strengthen the silhouette. This is ART_ETHOS principle 10
  (silhouette and color ARE the art at game scale). Re-prompt for a bolder,
  simpler shape, not more detail.
- Triggered by a Visual Scorecard reject for unreadable state (weak silhouette / figure-ground — low Hero/player or UI/HUD score).

### 6. Generic AI slop
- **Diagnostic:** despite the de-sloppify pre-pass, the result is generic,
  smooth, "AI-looking," with no authored character.
- **Fix:** strengthen the classical-movement anchor (name a specific art movement
  or technique from the art direction, per ART_ETHOS "reference classical, not
  contemporary"), and manually strip any remaining quality-words the auto
  de-sloppify missed ("detailed", "beautiful", "stunning", "intricate"). Anchor
  to a concrete visual reference rather than abstract quality adjectives.
- Triggered by the Visual Scorecard Automatic Failure "hero is mostly default primitives plus glow" (generic, unauthored).

### 7. Transparency / flat-key bleed
- **Scope:** the flat-key path only — `google`/Nano Banana, `runcomfy`/FLUX, and art the harness did
  not generate — plus `openai`/`gpt-image-2`, which is NOT native alpha and runs the flat-key flow.
  Only the native-alpha models (`NATIVE_ALPHA_MODELS` in `transparency.mjs`: the gpt-image-2.5
  family) are never chroma-keyed; if one of THOSE came back opaque, the fault is the prompt
  describing a background (prompt outranks `background: "transparent"`) — see
  `_prompting-gpt-image-2.md`, not this entry.
- **Diagnostic:** after `jen-remove-bg.mjs`, the subject has a colored halo / the
  key color bleeds along the edges, OR parts of the subject went transparent.
- **Fix:** if there is a halo, **increase the tolerance** passed to
  `jen-remove-bg.mjs` so the anti-aliased fringe is also keyed out. If part of
  the subject vanished, the subject shares a color with the key — set
  `JEN_FLATKEY_COLOR` in `.env` to a color that does NOT appear in the
  art-direction palette (default `#FF00FF`; pick another off-palette color if the
  subject is magenta-ish), regenerate, and re-key.

### 8. Per-letter wordmark slicing (a path, not a symptom)

- **Diagnostic:** you are trying to split a *rendered* raster wordmark into clean per-letter layers
  and the glyphs come back torn, clipped, or low-quality.
- **Fix:** none — **this is a known-weak path; abandon it, do not spend a strike retrying it.**
  Anti-aliased rendered type has touching letters, a shared drop shadow and soft edges, so raster
  glyph slicing cannot separate them cleanly. It never converged across many dispatches over hours.
  Either **author each letter as a first-class element from the start** (vector/text nodes or
  separately generated glyphs, each with its own transform) or **animate the whole wordmark as one
  image**. Decide before the wordmark is rendered.

### 9. Perceptually uneven set

- **Diagnostic:** each asset passes on its own, but laid out together the set reads uneven — sparse
  items look thin, dense items mud together.
- **Fix:** you applied ONE uniform parameter (stroke ratio, scale) across the set. Equal pixel
  dimensions are not equal perceived weight. Recalibrate the offending assets **individually** to
  the set's perceived target and re-verify at final display size, laid out together (ART_ETHOS
  principle 11 + the Set critique test). Do not re-run the uniform transform.

### 10. Plausibility miss (clean render, impossible object)

- **Diagnostic:** no artifacts, a good score, but the subject is wrong as a whole: mismatched
  wheels, six fingers, a door with no way to open, a sword held by the blade.
- **Fix:** list the parts the subject must have and how they relate, and verify each before any
  quality score. Re-prompt naming the structure ("four matching wheels, two per side"); if it
  recurs, give the model a structural reference image.

### 11. Drift from the reference (never compared item by item)

- **Diagnostic:** the asset looks right on its own but differs from its reference or approved
  baseline in details nobody listed (trim colour, button count, a missing scar).
- **Fix:** compare item by item: write the identity details (or read `identity.mustKeep` from the
  character sheet) and tick each against the output. Regenerate from the APPROVED baseline, never
  from the last attempt: `art-gen.mjs generate --character <name>` for a sheeted character, or
  chain from the approved stored image (`--from-image <i-NNN>`, `fromImageId` on
  `art_generate_image`), never from a rejected one.

### 12. Composite averaged away (score the smallest unit)

- **Diagnostic:** a sheet, set or composite passed because most of it is good, while one cell or
  item would be rejected on its own.
- **Fix:** grade the smallest unit you would reject: `jen-asset-qa.mjs --grid CxR` fails a sheet on
  its worst cell; review cells individually and regenerate only the failing ones.

## Two things that are never a diagnosis

- **Editing an approved image.** If the asset was user-approved, the failure is in the CONTAINER, not
  the artwork — scale and placement are the only operations left to you. Say what the platform does
  and ASK. See `_art-direction.md` "Approved art is FROZEN AT PIXEL LEVEL", and record the outcome in
  `art-direction.json` `rejectedAlternatives` so the next agent does not re-derive it.
- **Compositing the fix over a screenshot to show what it would look like.** A before/after proof is a
  real in-engine render captured through the runtime harness. See `_art-direction.md` "Visual proofs
  are REAL RENDERS".

## Diagnosis costs reads — spend them like budget

Diagnosis means looking, and looking is the expensive part of an art loop (one run: 13 of 19 Read
calls re-reading generated PNGs). **1–2 image reads per asset**, downscale before Read, never re-read
a reference already seen this run, and take facts (dims, alpha, corner alphas, content bounds) from
script output rather than from your own eyes.

## Output

Report like the `validate` skill:
- **DIAGNOSED + FIXED** — name the failure mode, the corrective action you took,
  and the strike count (e.g. "strike 2 of 3").
- **CAP REACHED** — three attempts spent. Surface the running cost and ask the
  user for direction. Do NOT regenerate again on your own.
