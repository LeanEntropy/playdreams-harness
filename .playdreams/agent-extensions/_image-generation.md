# Image Generation Guide

AI image generation runs through the harness tool `jen-generate.mjs`, NOT a
hosted service. The pd-asset-bank MCP is still the place to **search** for CC0 art —
it is no longer the generation path.

> **Per-backend prompt-craft:** for how to *write* a strong prompt per tool, read `_prompting-<family>.md` (today: `_prompting-gpt-image-2.md` for the `openai` backend, `_prompting-flux.md` for `runcomfy`/FLUX, `_prompting-nano-banana.md` for `google`/Nano Banana).

## When to Generate (vs. source)

Generation is **one of three user-selectable sources** (asset-bank · web CC0 · GenAI). First resolve
the source — *Art Source Selection* in `_art-direction.md`: ask the user once; **default GenAI on
defer**. Generate here only when the chosen source is `genai` (or no existing asset matches within
the chosen source). The other sources:

- **Asset-bank CC0** — pd-asset-bank MCP `search_assets` (free, instant); `styleScore >= 65` ⇒ use it.
- **Web CC0** — fetch from a URL/category page via `jen-fetch-web.mjs` (`_web-art-sourcing.md`).
- **User-uploaded reference images** — if the user supplied game-ready art, import it directly.

Generation **costs money** and is logged to the cost ledger — honor the cost gate (below).
**Generate with `node .playdreams/scripts/art-gen.mjs`**. It is the one recorded path, and the studio
page does not need to be open. Commands, flags, models, costs and errors are in `_art-studio.md`
(the Art Studio help). A hook **denies** a raw call to a paid generation API, and it also denies an
agent's direct `jen-generate-cli.mjs` call; the deny prints the matching art-gen command.

## Backends

`jen-generate.mjs` is one interface over three backends, selected by
`JEN_DEFAULT_ART_TOOL` in `.env` (legacy `JEN_BACKEND` still honored; resolved via `jen-config.mjs`):

- `runcomfy` — RunComfy Models API (default; key `RUNCOMFY_TOKEN`).
- `comfyui-local` — a local ComfyUI instance (no per-image cost).
- `openai` — OpenAI-direct GPT-Image (default `gpt-image-2.5-flare`; `gpt-image-2.6-sunburst`,
  `gpt-image-2.6-flare`, `gpt-image-2.5-sunburst` and `gpt-image-2` via `--model`; key
  `OPENAI_API_KEY`). Quality tiers are PER MODEL: the 2.5 and 2.6 families take
  `low|medium|high|xhigh|max|auto`, `gpt-image-2` takes `low|medium|high|auto`. Every model and tier
  from `low` to `max` is priced from OpenAI's own cost calculator (`lib/openai-image-pricing.mjs`).
  `auto` has no price (its cost depends on the image), so it needs `--allow-unpriced-spend <usd>`,
  which only the human can approve.
- `google` — direct Google Gemini "Nano Banana" (`gemini-nano-banana-3`, `gemini-nano-banana-2.1`,
  `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image`, `gemini-3-pro-image`; key `GEMINI_API_KEY`).
  Google quotes are one total: image output + estimated input and thinking tokens. After each call
  the cost ledger records what Google billed (usageMetadata), and that is the figure shown.

**Per-model facts live in ONE module:** `image-model-profiles.mjs` (data in
`image-model-profiles-openai.mjs` and `-google.mjs`) holds each model's API, ref cap, alpha method,
sizes, quality tiers, extra capabilities, prompting do's and don'ts and official source URLs. The
generator, the transparency policy, the pricing registry, the studio catalogue and the prompt
builder all read it; a test fails any catalogue model without a complete entry.

### Prompting per model

| Model | Template the builder uses | Refs named as | Transparency |
|---|---|---|---|
| `gpt-image-2.6-sunburst` / `-flare` | labeled sections: `Scene:` `Subject:` `Details:` `Constraints:` | "Image 1 is the pose reference; …" (max 16) | native; the prompt also asks for an "isolated subject on a fully transparent background" |
| `gpt-image-2.5-flare` / `-sunburst` | comma clauses | numbered roles (max 16) | native; no background clause in the prompt |
| `gpt-image-2` | comma clauses | numbered roles (max 16) | flat key, colour named in the prompt |
| Nano Banana 3 | comma clauses, rich scene description | "Using the reference images (image 1: pose, …)" (max 14) | native (`imageConfig.background`); the prompt asks for the subject "isolated on a transparent background" |
| Nano Banana 2.1 / 2 / Pro | as above | as above (max 14) | flat key; Google: "does not support generating a transparent background" |
| Nano Banana 2 Lite | as above, square `1024x1024` only | max 3 (Google gives no cap) | flat key |

Do's for every model: describe the subject specifically, number references with their role, say
what to keep in an edit, quote any wording. Don'ts: no backdrop words on a cut-out (prompt text
outranks the background field), no negative lists on Gemini (describe the empty street, not "no
cars"), no checkerboard "transparency". The full lists are the `prompting.dos`/`donts` of each
profile, shown in the studio as the model's tips.

Secrets come from the environment (`.env` / `.env.local`), never from the config
file. Check `secretsPresent` before relying on a backend:

```bash
node -e "import('./.playdreams/scripts/jen-config.mjs').then(m=>{const c=m.loadJenConfig('.');console.log(JSON.stringify(c.secretsPresent))})"
```

**Backend preference (once the source is `genai`): ComfyUI first.** Generate real mockups + assets
through `runcomfy` or `comfyui-local`. Only if NO ComfyUI backend is reachable, fall back to the
harness's own deterministic SVG / derive-from-generator path — placeholder-grade, NOT a preferred
method: when you resort to it, **flag the user explicitly** ("no ComfyUI backend available — using
deterministic SVG placeholders; wire RUNCOMFY_TOKEN or a local ComfyUI to generate real art, or pick
the asset-bank / web CC0 source instead").

## How to Generate

Every generation goes through `art-gen.mjs`, whether or not the studio is open. It records the
plan before the spend and the outputs after, and every run shows up on the Images page. Quote
first, then generate; the art direction is pinned automatically:

```bash
node .playdreams/scripts/art-gen.mjs quote    --prompt "a red dragon facing right, idle pose" --size 1024x1536
node .playdreams/scripts/art-gen.mjs generate --prompt "a red dragon facing right, idle pose" --size 1024x1536 \
  --out art/dragon.png
```

**Layered scene for idle animation.** The lobby example is one job:

```bash
node .playdreams/scripts/art-gen.mjs generate --prompt "a cozy game lobby" --model gpt-image-2.5-flare \
  --quality medium --out art/lobby/lobby.png --label lobby \
  --layer lamp:"a hanging paper lamp" --layer cat:"a cat asleep on the sofa"
```

It writes:
- `lobby.png`, the composite;
- `lobby.background.png`, the plate with the elements removed;
- `lobby.lamp.png` and `lobby.cat.png`, each element on a transparent canvas the size of the composite;
- `lobby.layers.json`, giving each element's `bbox`, `anchor`, `z` and `alphaMethod`.

**Prompting a layered scene:**
- Write the scene prompt so the elements are clearly separable: no overlap, nothing cropped by the frame.
- Give each element a short visual description.

Costs, approvals and every flag are covered in `_art-studio.md`.

**You never approve your own spend.**
- **At or below the approval threshold:** the job runs.
- **Above it:** it refuses with `APPROVAL_REQUIRED` (exit 5), or, if the studio is open, it shows the card. Ask the human.
- **An agent's `--approve-usd`:** refused as `SELF_APPROVAL`, and the hook denies the command.
- **No provider key:** exits **3**.

**Under the hood.** `jen-generate-cli.mjs` is art-gen's engine: art-gen records the run, then spawns
the CLI. Agents may not run the CLI directly (hook-denied), because art-gen takes every one of its
flags. Only that CLI may import `generate()` from `jen-generate.mjs`, and an import-graph test
enforces this. The engine:
- runs the **de-sloppify pre-pass** automatically (strips quality-slop tokens —
  `8K`, `masterpiece`, `ultra-detailed`, `by <Artist>` — and appends the palette
  from the art direction plus a `readable at 64px` anchor). Write a plain
  descriptive prompt; do not hand-add quality adjectives.
- shapes the request per backend, calls it, and writes the image — sniffing the real format and
  correcting the extension if needed (use the returned `imagePath`, which may differ from `--out`).
- appends one line to the **cost ledger** (`.playdreams/var/jen/cost-ledger.jsonl`) and one line
  to the run-log.
- returns `{ imagePath, requestId, estCostUsd, success, needsBgRemoval }`.

## Transparency

**The recipe decides; you override.** `--asset-type` sets the default, because a cutout asset and a
full-bleed asset want opposite things:

| Asset type | Default |
|---|---|
| `sprite`, `character`, `item`, `vfx` | **transparent** |
| `icon`, `background`, `portrait`, `ui_panel`, `tileset`, `splash` | **opaque** |
| unspecified / unknown | **opaque** (conservative — never guess alpha) |

Override explicitly with **`--background transparent|opaque`**. It is three-state on purpose: a
boolean cannot say both "let the recipe decide" and "force opaque". `--transparency` still works as
an alias for `--background transparent`.

**There is no `auto`.** The API offers it; the harness never sends it. `auto` makes alpha
nondeterministic and removes any promise about compositing — and a store icon must be *reliably*
full-bleed, since alpha corners get flattened or platform-masked.

Which mechanism you get is then decided by the MODEL, not by the backend and not by you. One
resolver answers it — `alphaStrategyFor` in `transparency.mjs`, returning `native` / `flat-key` /
`none` — and both the prompt shaping and the request body read that same answer, so they cannot
disagree about which mechanism is in play:

### Native alpha — the `openai` backend (preferred)

The allowlisted GPT-Image models support a **native transparent background**. The request carries
`background: "transparent"` and the response is a PNG with **real alpha**. `needsBgRemoval` comes back
`false` — do **not** run `jen-remove-bg.mjs` over it; native output may contain legitimate
key-colored pixels and keying would delete them.

**Only allowlisted model ids get this** (`NATIVE_ALPHA_MODELS` in `transparency.mjs`, derived from the
profiles: `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, `gpt-image-2.5-flare`,
`gpt-image-2.5-sunburst`, and the dated snapshots `gpt-image-2.5-flare-2026-09-08` and
`gpt-image-2.5-sunburst-2026-09-08`). **`gpt-image-2` is NOT native alpha:** it takes the GPT-image
parameter set (quality, output format, an explicit opaque background) but not transparency, so it
runs the flat-key flow like any other non-native model. Pass an
`--model` outside that set and the request omits `background`/`output_format` entirely (they would
400), the whole request falls back to the flat-key flow — `needsBgRemoval` comes back `true` **and
the prompt names the key colour**, exactly as it does on any other flat-key backend. (The dall-e-2 /
dall-e-3 generation, retired 2026-05-12, is why the allowlist exists; the rule is the allowlist, not
any one id, so it holds for whatever OpenAI ships next.)

> The prompt used to be shaped by the prompt FAMILY (backend-shaped) while the body was shaped by the
> MODEL, so any `--backend openai --model <non-allowlisted> --asset-type sprite` dropped the
> background clause as though native alpha were coming, requested none, and then sent the caller to a
> keyer with no key colour anywhere in the prompt. Nothing errored; the sprite shipped its background.
> Capability is a property of the model, so it is resolved once, from the model.

Two things the harness does for you on this path, because nothing downstream can:

- **Dead margins are cropped automatically.** Measured native output carried 10.5%–37.3% fully
  transparent border. Godot 4.6's PNG importer silently crashes (exit 127, no backtrace) on large
  transparent margins and aborts the *whole* project import, and the crop used to live only inside
  the keyer — which this path skips. `cropTransparentMargins` / `cropAlphaMargins` in
  `jen-remove-bg.mjs` are the crop-only entry points if you need them by hand.
- **A fully-opaque result is reported, not swallowed.** If a transparent request comes back with no
  transparent pixel at all, that is a detected failure and you get a loud warning — re-prompt, do
  not chroma-key it.

> **Prompt precedence — the one way this fails.** *Prompt instructions take priority over
> `background="transparent"`. If the prompt describes a backdrop, scene, color, or other background,
> the model may generate that background instead of producing transparency.* So when you want alpha,
> **do not describe a background at all** — no "on a dark stone floor", no "against a blue sky", no
> "plain flat background". Describe only the subject.

The harness covers its own half and warns about yours: the recipe's **background clause is dropped**
on the native-alpha path (not merely "on openai" — a non-native openai model keeps and names it), and your prompt plus the art-direction text (`visualVibe`, `artStyle`,
`mood` — a vibe of "misty forest scene" is enough) are scanned for backdrop language, with a loud
warning when it is found. The warning is never a block; the text is yours, not the harness's, to fix.

**A transparent request must be `png`** — `--output-format png|jpeg|webp` sets it (openai only;
default `png`), validated at parse time, and both other values are rejected **before the call**
rather than at the API. The check runs for *every* openai model, not only the native-alpha ones:
the rule is about what the harness can do with the result, and the flat-key path's keyer is PNG-only
too. They are refused for different reasons, and the error says which:

- **jpeg** cannot carry alpha at all.
- **webp** can carry alpha — and is still refused, because this path owes you the two protections
  above (the fully-opaque check and the dead-margin crop) and BOTH need the returned bytes decoded.
  The bundled codec is PNG-only (zero dependencies is policy), so a transparent webp used to slip
  through with the decode throwing, the bytes handed back untouched, and both protections silently
  skipped. The rest of the pixel toolchain (`jen-remove-bg`, the crop audits) is PNG-only too.

The field is only ever *sent* for an allowlisted model (others would 400) and only on the openai
backend — runcomfy hardcodes png, google and comfyui-local have no such field — so passing it
anywhere else **warns** rather than pretending it was honoured. With `--batch`, per-item settings
come from the file: set `outputFormat` per item in the JSON, and a per-item flag passed alongside
`--batch` is reported as ignored rather than silently dropped.

`--dry-run` runs this same validation, so a dry run rejects exactly what the live call would reject.

**Reference images (`--ref`) work on `google`, `openai` and RunComfy edit models.** Google sends
them as `inline_data` parts; openai sends them as `image[]` multipart parts on `/v1/images/edits`
(one part per ref, max 16, `image/png|jpeg|webp` only). On `runcomfy`, pick an edit model with
`--model` — `blackforestlabs/flux-3/image-edit` (1-10 refs, $0.055 at 1k) or
`blackforestlabs/flux-2/dev/edit` (1-3 refs); registry in `runcomfy-models.mjs`. A local ref goes
as a data URI, `--ref role:https://…` passes a hosted URL through; name images by position in the
prompt ("image 1", "image 2"). A RunComfy text-to-image model and `comfyui-local` take no refs: the
CLI warns and drops them, and the library refuses such a request rather than billing a text-only
generation.

**An edit that changes the canvas SHAPE is an early reject.** On an edit, the output's aspect is
compared with the base image (the first ref). Off by more than 2% (a 1672x941 base back as
1448x1086), the subject was redrawn: the result carries `earlyReject` (`reason: "canvas-mismatch"`,
`base`, `output`, `detail`) and the ledger row is `partial` / `canvas-mismatch`. The check is
**aspect-only**: a uniform rescale (32x18 to 64x36) is accepted, because it moves nothing relative
to the frame. A hosted-URL ref has no bytes to read, so it is not checked.

**What a dry run can and cannot catch.** It runs every precondition decidable *without a network*:
the format/background rules, an unknown backend, a `comfyui-local` request with no `workflow`, a
refs on a model that takes none (or an edit model with none), and a ref request that breaks
the transport's own limits (more than 16 refs, a ref with no bytes, an unsupported MIME type).
It cannot know anything needing the network — whether a key is valid, whether a model
exists, quota, whether the backend is up — and it deliberately skips the CLI's key/probe/fallback
preflight, which makes backend calls. A dry run is a proof about the *request*, never the *service*.

**What native alpha is and is not good for.** Measured against the real API: soft edges and
silhouette quality are a large, real win (45,665 partial-alpha pixels on a fur subject). **Translucent
materials are a null result** — asked for glass, the model painted it opaque (370 partial-alpha
pixels inside the silhouette). Use it for cutouts, not to get see-through materials.

**No native-alpha pixel is fully opaque.** Measured max alpha is **254**, mode **253** — every native
sprite is ~0.8% transparent everywhere, including deep interior. Rendering impact is negligible, but
**any check written as `alpha === 255` will false-fail on every native asset**, and stacked sprites
faintly show through one another. Write such checks with a tolerance. (The one exact-255 check in the
harness, the Android adaptive-icon background layer in `marketing-shots.mjs`, is deliberately left
strict: that slot genuinely must be fully opaque, and `background`/`icon` default to opaque anyway.)

### Flat key-color flow — everything without a native alpha param

Applies to **every backend without native alpha** — `google`/Nano Banana, `runcomfy`/FLUX,
`comfyui-local`, and a non-allowlisted openai model id — and to any art **Jen did not generate** (web
CC0 fetches, asset-bank imports, user-supplied images) that needs cutting out. `needsBgRemoval` is
`true` for all of them; it is not a google-only signal.

Generate against a flat key color, then strip it:

1. Generate transparent (recipe default, or `--background transparent`). With `--asset-type`, the
   recipe's background clause is **rewritten to name the resolved key colour** (e.g.
   `solid #FF00FF background`), so the prompt asks for exactly what the keyer will strip.
   Without `--asset-type` there is no recipe to rewrite — name the colour in your prompt yourself.
2. Remove the key color to alpha:
   ```bash
   node .playdreams/scripts/jen-remove-bg.mjs art/sprite.png art/sprite.png
   ```
   Called with **no explicit colour, the remover resolves the same configured colour the generator
   painted** — the per-backend entry, else the shared `JEN_FLATKEY_COLOR`, else `#FF00FF`. (It used
   to default to the bare constant, so `JEN_FLATKEY_COLOR=#00FF00` painted green while the keyer
   stripped magenta: nothing was removed and the auto-crop found no margin to tighten.) Pass a hex
   as the third argument only to override it.

   If a colored halo remains, raise the tolerance (fourth argument); if part of the subject
   disappears, change the key colour to one absent from the palette and
   regenerate (see the `art-investigate` skill, failure mode 7).
   `--from-border` keys only the key colour connected to the frame edge, so key-coloured pixels
   inside the art (a logo's counter, an eye) survive; it refuses when the border is not mostly the
   key colour (`--min-border` lowers the bar) and `--holes <px>` also clears big enclosed gaps.
3. A soft effect (glow, spark, smoke) loses its falloff to any colour key: generate it
   `--asset-type vfx --background opaque` (white/light on pure black) and cut it with
   `jen-remove-bg.mjs in.png out.png --alpha-from-luma` (normal blend; additive needs no cut).

RunComfy / ComfyUI workflows that already produce alpha do not need this step either.

## Store / launcher icons (full-bleed square)

Store and launcher icons are a special case: **full-bleed, edge-to-edge, square, at the exact dims**
(512×512 Play, 1024×1024 App Store), **no rounded-corner mask**, and **no alpha where the slot requires
opaque** — the store applies its OWN corner rounding, so a pre-rounded icon double-rounds and looks
wrong.

**Generator gotcha:** the `google` (Gemini / Nano Banana) backend imposes a rounded "sticker" mask and
a lossy JPG output — both wrong for a hard-edge square icon. The `openai` (GPT-Image) backend outputs a
clean full-bleed PNG. **Prefer the `openai` backend for icons**, regardless of the project's default art
tool.

**The Android launcher icon is NOT this slot.** `adaptive_foreground`/`adaptive_background` are
viewport-scaled: only the inner 72 dp of a 108 dp canvas is ever composited, so a full-bleed master
dropped in there is cropped to its central 66.67% on device — invisible to every packaging gate. Read
*Android adaptive icons* in `_art-direction.md` and build the layers with `marketing-shots.mjs
adaptive build` before shipping an Android icon.

## Verification read budget (self-verification is not free)

Reading generated PNGs back is how an art dispatch burns its budget: one real run spent 13 of 19 Read
calls re-reading generated/intermediate images (3.85 MB, including a single 561.7 KB file) and 54% of
its wall clock on model reasoning between tool calls rather than on generation. Generation was the
cheap part.

- **Cap image reads at 1–2 per asset.** Read the final result, not each intermediate.
- **Downscale before you Read.** A thumbnail answers "did it come out?"; full resolution is for the
  one judgement call that needs it.
- **Never re-read a reference image you have already seen this run.** It has not changed.
- **Prefer a measurement to a look.** Dimensions, alpha, corner alphas, content bounds and palette
  checks are script output (`marketing-shots.mjs`, `store-spec.mjs`, `surface-validate.mjs`) — cheap,
  exact, and repeatable. Spend the reads on taste, not on facts a script already knows.

## Cost approval gate

Every generation costs money. `art-gen.mjs quote` (or `generate --dry-run`) prices the job, and
art-gen enforces the gate itself. The limits are in `.playdreams/config.json` under `costLedger`;
an env var can only lower one. The full rules are in `_art-studio.md` § Cost and approvals:

- `requireApprovalAboveUsd`: above it, the job answers `APPROVAL_REQUIRED`. **Ask the human.**
- `monthlyBudgetUsd`, `perRunUsd`, `perDayUsd`: over any of them, the job answers `BUDGET_EXCEEDED`.
  Never raise one yourself: file `budget.mjs request` and ask the human (§ Budget requests there).
- Report spend with `node .playdreams/scripts/cost-ledger.mjs --report`.

## RunComfy reliability (built into `jen-generate`)

FLUX-2-dev on RunComfy fails transiently a lot (field data: empty `output.image`, or
`status:'completed'` whose result body carries `status:'failed'`+code 3043). `jen-generate`
now handles this so callers don't see opaque failures or corrupt files:

- **Transient retry/requeue** — a failed/empty result is classified `retryable` and a fresh job
  is requeued (`maxAttempts`, default 3); the poll waits past the result-body lag (timeout 240s).
- **A wall-clock budget across the WHOLE retry loop** — `totalBudgetMs`, default **360 s**. A
  per-attempt timeout is not a budget: a reachable-but-stuck backend fails every job, so 3 × 240 s
  (plus a caller's second pass) burned ~40 min for nothing. No attempt now *starts* past the
  deadline and each poll is clamped to what remains, so the loop fails within `totalBudgetMs` with
  `RunComfy budget exhausted after Xms (limit Yms)` rather than `maxAttempts × timeoutMs`.
- **Real errors surface** — a `failed` result reports its `errorCode` (e.g. 3043), not a generic
  "no output.image".
- **Format is verified on write** — RunComfy returns JPEG even when PNG is requested; the writer
  sniffs magic bytes and saves under the correct extension (use the **returned `imagePath`**, which
  may differ from the requested `outPath`), so Godot never hits `ERR_FILE_CORRUPT`.
- **Failures aren't billed** — a failed generation records `actualCostUsd:0`, so the monthly budget
  gate isn't inflated by phantom spend.

When the backend is down across attempts, prefer the deterministic path (e.g. `recolor.mjs` for
faction-twin assets) and flag the user, rather than burning the attempt budget.

A cutout the flat key cannot separate, a normal map for lit 2D art, or a depth map for parallax
comes from Nano Banana 3 perception: `_art-perception.md`.

## After generating — import into the engine

Run the import-preset writer so the asset lands with correct Godot settings
(texture filter, mipmaps, sRGB vs. linear, WebGL2-safe compression — auto-detected
from the path):

```bash
node .playdreams/scripts/jen-import-presets.mjs art/dragon_enemy.png
```

Unity: the import rules ship with the harness install (`unity-art-import.mjs install`, see
`_unity-art-import.md`); generated textures then import with the right sprite mode, PPU, filter and
compression on first import.

**Provenance.** `jen-generate` registers every image it writes in the art registry (model, prompt,
refs, cost). Art made anywhere else — by hand or in an external tool — is registered with
`art-studio.mjs register`. Registry, CLI and Gallery: `_art-studio.md`.

## Rules

- **Source first, then ComfyUI** — only generate when the chosen source is `genai`; then prefer `runcomfy` / `comfyui-local`; the deterministic SVG / derive fallback is a last resort, and you must flag the user when you use it.
- **Single-frame only** — never request sprite sheets or animations.
- **Always pass `--art-direction`** so palette/style stay consistent across assets.
- **One output image per item** — each generate call/batch item yields one image; a batch may contain multiple items.
- **Honor the cost gate** — approval above `requireApprovalAboveUsd`; stop at budget.
- **Exact text is never generated** — render it with the `text-overlay` skill and composite it. The CLI refuses a prompt that quotes words and calls them text — a sign, title, label, caption (`--allow-painted-text` only for deliberate unreadable in-world text).
- **Tileable textures and 360° skyboxes are measured** — `node .playdreams/scripts/jen-seam-check.mjs --tile <png>` (left/right + top/bottom) or `--wrap <png>` (equirect skybox: left/right only) before the verdict; a FAIL is a visible seam.
- **Editing an existing image** — name the ONE change and state that everything else stays the same; anything unnamed may drift.
  Apply edits in order: reshape/resize, then colour grade, then grain/sharpen last — a later resize smears the grain away.
- **Measured before the verdict** — the CLI runs `jen-asset-qa` (alpha, halo, holes, clipping) on every PNG it writes and fails the item on a hard finding; the file is kept for `art-investigate`.
- **A glyph is graded against its master** — `jen-asset-qa.mjs --in <glyph.png> --master <master.png>` crops both to their ink and resamples the candidate onto the master's ink box (position and scale do not count), then fails `glyph-iou` when the silhouette IoU is below `--glyph-min-iou` (default **0.8**: dots merged, missing or moved) and `glyph-ink` when the ink area is off by more than `--glyph-ink-tol` (default **±0.2**: too heavy or thin). Both defaults are heuristics, not measured from a glyph corpus — override per set. Ink = alpha >= 128, or on an opaque image any pixel far from the top-left (paper) colour. A missing, unreadable or inkless master is `unverifiable`, never a pass.
- **A painted drop shadow is censused, not trusted** — `jen-asset-qa` warns `painted-shadow` when a soft (alpha < 200), dark (luminance <= 80), flat band reaches 2+ rows below the opaque core's foot row and spans >= 75% of the foot; `--json` carries each unit's `shadow` census (`foot`, `band`, `boxWithBand`, `boxWithoutBand`) — anchor on `boxWithoutBand`, and strip the band if the engine draws its own shadow. Only the soft-pixel component touching the foot counts (disjoint dark decorations are ignored). The census is **advisory** (`advisory: true`, never moves the verdict): a fully transparent or all-soft image (glows, particles) or a core under 4 rows is `unverifiable`, never clean, and the pass detail counts those units. Thresholds are heuristics (`jen-asset-qa-shadow.mjs`).
- **Diagnose, don't blind-retry** — on a rejected output, use the `art-investigate`
  skill (3-strike cap) instead of regenerating with a fresh seed.

## Style Consistency

Every generated image should match the project's art direction:
- Read `.playdreams/var/jen/art-direction.json` (the only art-direction path) for
  `palette`, `artStyle`, `visualVibe`, and `mood`.
- Pass it via `--art-direction`; the de-sloppify pass injects the palette into the
  prompt head so the model honors it.
- Don't mix sourced (asset-bank) and generated sprites in the same visual category
  — single source per layer.
