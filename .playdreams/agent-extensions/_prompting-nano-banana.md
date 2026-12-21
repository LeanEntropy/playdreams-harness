# Prompting Nano Banana (Gemini 3 Image) for Game Art

How Jen writes prompts for the `google` backend (Gemini Nano Banana: `gemini-3-pro-image` default, or
`gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image` via
`--model`/`JEN_GEMINI_MODEL`; per-model facts in `image-model-profiles-google.mjs`). Mechanics (CLI, cost gate, transparency) live
in `_image-generation.md`; this is the *craft*. The tool already auto-applies a de-sloppify pass + a
bounded style descriptor + asset-type framing (natural-language family) — write a content-first prompt.

## Paradigm
Nano Banana is an instruction-following **natural-language** model — Google: *"describe the scene, don't
just list keywords."* Same family as GPT-Image-2: prose over tags, quality-slop tokens (`masterpiece`/`8k`)
do nothing (de-sloppify strips them). Pro is a "Thinking" model that reads the prompt like a creative brief.

## Scaffold
`[Subject] + [Composition] + [Action] + [Location/context] + [Style]`, in plain descriptive sentences.

## No negative prompts
The Gemini API has **no negative-prompt parameter** (sending one → HTTP 400). Use positive/semantic
negatives: *"an empty, deserted street with no traffic"* — not *"no cars"*.

## Reference images — the standout (wired)
Pass references with **`--ref <role>:<path>`** (roles: `pose`, `style`, `background`, `character`,
`object`; repeatable). The tool prepends a role preamble (*"Using the reference images (image 1: pose,
image 2: style, …)"*) and attaches them to the request. Great for **character/style consistency** across
assets. Caps the tool enforces: **14** on Nano Banana 2.1 and 2 (up to 10 object + 4 character
images), **14** on Pro (6 object + 5 character + 3 style; 5 at high fidelity), **3** on 2 Lite
(Google calls it "not optimized for multiple reference inputs"). MIME: png/jpeg/webp/heic/heif.

## In-image text (best-in-class)
Enclose exact strings in quotes (`"URBAN EXPLORER"`) + describe typography. Say `no text` for sprites/icons.
Small text / long paragraphs can garble (worse at low res, non-English). For text-heavy hero/splash art, draft the text concept in conversation first, then request the full image (Google's "text-first" tip).

## Per-asset recipes
Auto-appended with `--asset-type` (shared natural-language recipe set):

<!-- RECIPES:nano-banana:start -->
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
<!-- RECIPES:nano-banana:end -->

## Nano Banana 3 (`gemini-nano-banana-3`)
Google's own guide (cloud.google.com/blog/products/ai-machine-learning/ultimate-prompting-guide-for-nano-banana, 2026-12-09):
- Narrative prose as above. Positive phrasing first; a targeted exclusion or removal ("remove the
  watermark") is fine.
- **Cutouts:** describe the subject "isolated on a transparent background" (the tool adds this). Never
  write floor, plinth, checkerboard, white or solid background, not even negated: they get painted.
- **Edits:** [Change] + [Target] + [Details] + a keep clause ("keep the pose, palette and outline").
- **Text:** quote the exact words, name the font style, give hex colours.
- **2K** costs 1.5x 1K. Use it for dense text, fine texture or a hero asset; 1K for drafts, icons and volume.
- Live test 2026-12-09: real RGBA, but alpha on glass, smoke and splashes needs checking; an
  "edge to edge" icon came back as an inset rounded tile.

## Transparency
`gemini-nano-banana-3` has native alpha (`imageConfig.background`), no keying. The other models — Google: "The model does not support generating a transparent background." Use the flat-key flow in `_image-generation.md` (`transparency: true` →
`jen-remove-bg.mjs`); avoid the literal word "transparent" in the prompt. The key color is `generation.gemini.flatKeyColor` (default `#FF00FF`, shared env `JEN_FLATKEY_COLOR`) — with `--asset-type`, the recipe's background clause is rewritten to name that exact resolved color, so the prompt and the keyer cannot disagree; without `--asset-type`, name it yourself.

## Sizing & models
`--size` maps to Google's real output sizes: 1024x1024 (1:1) everywhere; 2:3 / 3:2 are 848x1264 /
1264x848 on 2.1, 2 and Pro, and 832x1248 / 1248x832 on Nano Banana 3, which also offers 2K (2048x2048,
1664x2496, 2496x1664). The shared 1024x1536 / 1536x1024 labels resolve to the model's own size.
`gemini-3-pro-image` (default) for hero/text/UI; `gemini-nano-banana-3` for cutouts;
`gemini-nano-banana-2.1` and `gemini-3.1-flash-image` for volume; `gemini-3.1-flash-lite-image` is
square-only, since Google lists no aspect ratios for it. Prices: PRICING in `jen-config.mjs`; quotes add
estimated input and thinking tokens, the ledger records what Google billed.

## What the tool adds for you
De-sloppify (strips `8k`/`masterpiece`/`ultra-detailed`/`by <Artist>`) + palette + `readable at 64px` +
bounded `style:` + asset-type recipe clauses + the reference role preamble (only when `--ref` is passed). Write the subject.

Perception (a mask, normals or depth map of an existing image) sends a fixed template instead:
`_art-perception.md`.

## Sources
Google primary: ai.google.dev/gemini-api/docs (image-generation, models, pricing), blog.google
(nano-banana-pro prompting tips), cloud.google.com (ultimate prompting guide), DeepMind model page —
3-vote-verified in the 2026-06-16 nano-banana prompt-craft research (harness repo only). Vendor
heuristics, not independent benchmarks. Models, caps, aspect ratios, prices and the no-transparency
statement re-checked 2026-11-17 against https://aistudio.google.com/docs/image-generation?generate-content=true
and https://aistudio.google.com/docs/pricing.
