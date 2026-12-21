# Prompting FLUX for Game Art

How Jen writes prompts for the `runcomfy` backend (FLUX-2-dev). Mechanics (CLI, cost gate, transparency)
live in `_image-generation.md`; this is the *craft*. The tool already auto-applies a de-sloppify pass +
(for FLUX, a natural-language family) a bounded style descriptor + asset-type framing — see "What the
tool adds for you" — so write a plain, content-first prompt and let the scaffold finish it.

## Paradigm
FLUX (FLUX.1-dev / FLUX.2-dev) is an instruction-following **natural-language** model. Write descriptive
**prose**, NOT comma-separated keyword/tag stacks — Black Forest Labs labels the keyword style ("woman,
portrait, 8k, detailed") as *Less Effective*. Strong at coherent multi-object scenes and text.

## Structure
`Subject → Action → Style → Context [→ Lighting]`, **front-loaded** (FLUX weights earlier words more),
target **~30–80 words**. Commas separate descriptive *phrases* within prose — what's discouraged is bare
keyword stacking. *(Vendor heuristic, unbenchmarked: BFL says lighting has outsized impact on quality.)*

## What NOT to do
- **No negative prompts** — FLUX.2 doesn't support them. Describe positively: `no blur` → `sharp focus`,
  `no people` → `empty scene`.
- **No token weighting** — `(token:1.2)` is a **no-op** on FLUX's encoder; don't write it. (FLUX.1 had a
  dual encoder — `clip_l` for keywords/style + `t5xxl` for natural language; FLUX.2 is a single Mistral
  encoder — don't carry FLUX.1 tricks over.)
- **No quality boosters** — `masterpiece`, `8k`, `ultra-detailed` do nothing; the de-sloppify pass strips
  them (correct for FLUX).

## Per-asset recipes
The tool auto-appends these framing clauses when you pass `--asset-type`. Author the subject; the recipe
supplies framing/background/lighting/constraints.

<!-- RECIPES:flux:start -->
| Asset type | Framing | Background | Lighting | Constraints |
|---|---|---|---|---|
| sprite | single subject, centered, full body in frame | plain flat background | even flat lighting | no text, no UI, no ground shadow |
| character | single character, centered, full body, neutral idle pose | plain flat background | | no text |
| portrait | head-and-shoulders portrait, centered, facing camera | simple backdrop | | no text |
| icon | single flat icon, centered, bold simple silhouette | solid background | | no text, minimal detail |
| item | single game item, centered, three-quarter view | plain background | soft studio lighting | no text |
| ui_panel | game UI panel mockup, clean layout, crisp edges | | | |
| background | wide environment scene, no focal character, depth and atmosphere | | | no text, no UI |
| tileset | seamless tileable texture, top-down, no perspective | | uniform lighting | no text, edges align for tiling |
| vfx | single visual effect element, centered | pure black background, effect drawn in white and light colours | | no text |
| splash | key art cover composition, strong focal subject | | | |
<!-- RECIPES:flux:end -->

## Knobs (doc-only guidance)
FLUX uses a distilled **`guidance` ≈ 3.5–4** (CFG=1; not true CFG). This is NOT wired — the harness's `runcomfy` request
sends `prompt`/`image_size` (+ `output_format`/`seed`) but no `guidance` param (RunComfy's `flux-2/dev`
endpoint exposes none) — so it's
advice, not something the tool sets.

## Transparency
FLUX native-alpha support is unsettled; use the existing flat-key flow in `_image-generation.md`
(`transparency: true` → `jen-remove-bg.mjs`). Avoid the literal word "transparent" in the prompt (an
unverified failure mode can paint a checkerboard) — flat-key is the safe default regardless. With
`--asset-type`, the recipe's background clause is rewritten to name the resolved key color, so the
prompt asks for exactly what `jen-remove-bg.mjs` strips. The colour comes from
`generation.runcomfy.flatKeyColor` (default `#FF00FF`, shared env `JEN_FLATKEY_COLOR`) — FLUX has no
native alpha, so it leans on the flat key harder than any other backend and gets its own override.

## What the tool adds for you (don't hand-write these)
De-sloppify strips slop (`8k`, `masterpiece`, `ultra-detailed`, `by <Artist>`) + appends palette + `readable at 64px`. For
FLUX, `shapePrompt` then appends a bounded `style: <artStyle, visualVibe>` descriptor and (with
`--asset-type`) the recipe clauses above. Write the subject; not the boilerplate.

## SDXL is different — and NOT wired
Tag-based SDXL models (Pony / Illustrious / NoobAI) use the OPPOSITE conventions (comma tags,
load-bearing `score_9…` / `masterpiece` quality prefixes, negative baselines). They are **not reachable**
through the harness yet (RunComfy's Models API doesn't host them; that needs RunComfy Serverless). Do NOT
apply FLUX rules to them (researched 2026-06-16, harness repo only).

## Sources
Black Forest Labs skills repo (`github.com/black-forest-labs/skills`) + docs.bfl.ml (FLUX.2 guide, unified
basics) + help.bfl.ai (negative prompting) + docs.comfy.org (ClipTextEncodeFlux) — 3-vote-verified in the
research doc above. Vendor heuristics, not independent benchmarks.
