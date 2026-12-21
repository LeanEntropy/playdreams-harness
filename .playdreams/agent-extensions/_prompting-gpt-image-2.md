# Prompting GPT-Image-2 for Game Art

How Jen writes prompts for the `openai` backend (`gpt-image-2`). The mechanics (CLI, cost gate,
transparency flow) live in `_image-generation.md`; this is the *craft*. The tool already auto-applies a
de-sloppify pass + (for GPT-Image-2) a bounded style descriptor + asset-type framing — see "What the tool
adds for you" — so write a plain, content-first prompt and let the scaffold finish it.

## Paradigm
GPT-Image-2 is an **instruction-following natural-language** model — describe a scene in plain prose, do
NOT stack tags or quality boosters (`8K`, `masterpiece`). It is strong at rendering text, coherent
multi-object scenes, and following layout instructions.

**Master rule — content-first and bounded.** Keep the per-asset prompt short and about the *subject*.
Long prompts dilute and can *override* the intended style. GPT-Image-2 has **no usable seed and no
trained-style artifact**, so a concise prompt-level style anchor is its only consistency lever — say the
style once, briefly, and lead with content.

## Prompt anatomy (skeleton)
`subject → action/pose → composition/framing → [short] style → palette → lighting → background → render constraints`
Lead with the subject; keep style/lighting/background as concise trailing modifiers.

## Per-asset recipes
For each asset type below, the tool auto-appends these framing clauses when you pass `--asset-type`.
Author the subject; the recipe supplies framing/background/lighting/constraints.

<!-- RECIPES:gpt-image-2:start -->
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
<!-- RECIPES:gpt-image-2:end -->

## Worked examples
You author the **subject**; the scaffold (de-sloppify + palette + `style:` + recipe clauses) finishes it.

- **Enemy sprite** — `--asset-type sprite`, prompt: `a squat goblin warrior gripping a rusty cleaver, snarling`. The scaffold adds the sprite framing (single subject, centered, full body, plain flat background, even flat lighting, no text/UI/ground shadow) + palette + `readable at 64px` + the project style. You wrote only the creature and pose.
- **Ability icon** — `--asset-type icon`, prompt: `a flame burst inside a circular crest`. Becomes a bold, centered, minimal-detail flat icon on a solid background — legible at 32–64px in a hotbar.
- **Roster consistency (no seed)** — first: `--asset-type character`, prompt: `a young mage in a green hooded tunic, neutral idle`. For the next pose, restate the preserve-list: `the same young mage — same green hooded tunic, same facial features, same proportions, same palette — casting pose`. The restated preserve-list is what holds the character together across poses.
- **Title splash with text** — `--asset-type splash`, prompt: `key art of a lone knight on a cliff at dawn, the title "EMBERFALL" across the top`. GPT-Image-2 renders text well — give the exact title in quotes.

## Game-specific craft
- **Readable at game scale** — the de-sloppify pass already appends `readable at 64px`; design silhouettes that survive downscaling.
- **Single subject, framed** — one entity, centered, in frame; let the recipe constraints kill stray text/UI.
- **View angle** — state it explicitly (top-down / isometric / side-on / three-quarter) and keep it consistent across a set.
- **Authored, not generated** — avoid generic AI smoothness; ask for intentional, hand-crafted shape language consistent with the art direction.
- **Forms before materials** — design so the subject reads as a clear dark silhouette before any material, lighting, or glow; author form → material → lighting → effects in that order.

## Cross-asset / character consistency (the lever, since there's no seed)
Restate a short **preserve-list per variant**: e.g. *"same green hooded tunic, same facial features, same
proportions, same palette."* Repeat it on every pose/expression so the character holds together. (The
`edits`/reference-image path is **not wired** — see below — so the preserve-list is the available lever.)

## Text in images
GPT-Image-2 renders text well. Give the **exact string in quotes** and say where it goes; when you don't
want lettering, add `no text` (most recipes already do).

## Transparency / sprites (native alpha)
The allowlisted GPT-Image model ids — `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`,
`gpt-image-2.5-flare` (the default), `gpt-image-2.5-sunburst`, and the dated snapshots `gpt-image-2.5-flare-2026-09-08` and
`gpt-image-2.5-sunburst-2026-09-08` — support a **native transparent background**.
**`gpt-image-2` does not:** it returns HTTP 400 on `background: transparent`, so a cutout on it
takes the flat-key path below (a flat key-colour backdrop, keyed out afterwards).
**The recipe decides:** `--asset-type sprite|character|item|vfx` defaults to transparent;
`icon`, `background` and every other or unspecified type defaults to opaque. Override with
`--background transparent|opaque` (`--transparency` is an alias for transparent). The harness never
sends `auto` — nondeterministic alpha is not something it will promise around.

On the transparent path the returned PNG carries real alpha, is **auto-cropped** of dead margins
(they crash Godot's PNG importer), and needs **no** `jen-remove-bg.mjs` pass.

**Only an allowlisted MODEL takes this path, and the prompt follows the model, not the backend.**
`--backend openai` with a `--model` outside `NATIVE_ALPHA_MODELS` is a FLAT-KEY request: the recipe
keeps its background clause and names the configured key colour, and `needsBgRemoval` comes back
`true` so you key it afterwards.
(It used to drop the clause as though native alpha were coming and name no colour at all, so the
keyer had nothing to strip and the sprite shipped with its background.) One resolver decides this —
`alphaStrategyFor` in `transparency.mjs` — and both the prompt and the request body read it.

`--output-format` is `png` (default), `jpeg` or `webp`, and **a transparent request must be `png`**.
jpeg cannot carry alpha at all; webp can, but the harness has to DECODE the result to detect a
fully-opaque failure and to crop the dead margins, and the bundled codec is PNG-only — so a
transparent webp would silently lose both protections. Both are refused before the call.

**The prompt outranks the flag.** Per OpenAI: *if the prompt describes a backdrop, scene, color, or
other background, the model may generate that background instead of producing transparency.* So the
craft rule is not about a forbidden word — it is: **when you want alpha, do not describe a background
at all.** Write the subject only; drop "on a dark stone floor", "against a blue sky", "plain flat
background". The `--asset-type` recipes already drop their own background clause, and your prompt +
art direction are scanned for backdrop language with a warning — but the text stays yours to fix.
A transparent request that returns a fully-opaque image is detected and reported; re-prompt rather
than reaching for the keyer, which was never a flat key.

Still ask for a **crisp silhouette, geometry preserved** — that is what makes the cut-out usable.
**Soft edges are the win; translucency is not.** Measured: fur/hair produce tens of thousands of
partial-alpha pixels, but glass came back painted opaque. Do not expect see-through materials.
*(The "remove background only, do not restyle" instruction applies only to the `edits` path — see
Reference images below.)*

## GPT-Image 2.6 (Sunburst and Flare)
Sunburst is the base model for detail and precise edits; Flare is the smaller, faster one with the
same parameters. The builder writes their prompts as labeled sections (`Scene:`, `Subject:`,
`Details:`, `Constraints:`), as OpenAI's guide asks for complex requests, and for a cut-out it names
an "isolated subject on a fully transparent background" as well as setting the background field.
Both also take `complexity` (low/medium/high, default high), markup-guided edits, SVG output
(generations only, n=1) and animated GIF output (`output_format: "gif"`, 2-16 frames, 20-2000 ms per
frame); the harness does not send those yet. No per-image price is published, so every 2.6 spend
needs `--allow-unpriced-spend`. Source: https://developers.openai.com/api/docs/guides/image-prompting

## Reference images
`--ref` is wired on this backend: refs switch the request to `/v1/images/edits`, sent as
`multipart/form-data` with one `image[]` part per reference. Limits the tool enforces before
spending: **at most 16** refs, and each must be `image/png`, `image/jpeg` or `image/webp`. The prompt
is prefixed with one line naming each ref by number and role ("Image 1 is the pose reference; Image
2 is the style reference."), as OpenAI's prompting guide asks. Note:
`gpt-image-2` always applies high input fidelity (the `input_fidelity` param is dropped), so a ref
constrains the result strongly — say what to preserve and what to change.

## Sizing
Default / cost-table sizes: `1024x1024`, `1024x1536` (portrait), `1536x1024` (landscape); `auto` allowed.
`quality ∈ {low, medium, high, auto}`. The API accepts more constrained sizes than these three, but the
cost-ledger pricing enumerates them — verify size **and** pricing before using a non-standard size.

## What the tool adds for you (don't hand-write these)
The de-sloppify pass strips slop tokens (`8K`, `masterpiece`, `ultra-detailed`, `by <Artist>`) and appends
the palette + `readable at 64px`. For `gpt-image-2`, `shapePrompt` additionally appends a bounded
`style: <artStyle, visualVibe>` descriptor and, with `--asset-type`, the recipe clauses above. So: write
the subject; don't add quality adjectives, palette hex, or the framing boilerplate yourself.

## Failure modes
On a rejected output, do NOT blind-retry — use the `art-investigate` skill (3-strike cap) to diagnose
(wrong framing, halo on key-out, style drift from an over-long prompt, unwanted text).

## Sources
Findings synthesized in the 2026-06-15 per-tool art-prompting design doc §2.5, over 2026-06-12 per-tool research (both harness repo only). OpenAI image-generation guide: https://developers.openai.com/api/docs/guides/image-generation
