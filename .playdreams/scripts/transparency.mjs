// The alpha/transparency policy for generated art — one module for a set of rules that only work
// while they AGREE with each other, and that were previously spread across jen-generate.mjs and
// prompt-recipes.mjs with nothing but care keeping them consistent. Four questions, in the order the
// pipeline asks them:
//
//   1. Which models can deliver alpha natively   -> NATIVE_ALPHA_MODELS / hasNativeAlpha
//      Which output formats can carry it         -> ALPHA_FORMATS / assertAlphaCapableFormat
//   2. Which asset types WANT it                 -> CUTOUT_ASSET_TYPES / resolveBackground
//   2b. So WHICH MECHANISM applies here          -> alphaStrategyFor   (1 + 2, one answer)
//   3. What DEFEATS the request                  -> detectBackdropLanguage / warnBackdropLanguage
//   4. Did it actually arrive                    -> finishNativeAlpha
//
// Pure policy: no config read, no filesystem, no network at import time. The pixel work it needs
// (decode / crop / encode) is DELEGATED to png-codec + jen-remove-bg, never reimplemented here — the
// decisions live here, the codec lives there. Nothing in this module may import jen-generate.mjs.
import { canonicalModelId, nativeAlphaIds, openaiQualityTiers } from "./image-model-profiles.mjs";
import { DEFAULT_OPENAI_IMAGE_MODEL } from "./jen-config.mjs";
import { cropAlphaMargins } from "./jen-remove-bg.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { RUNCOMFY_GPT_IMAGE_2 } from "./runcomfy-models.mjs";

// Which openai model ids actually carry the GPT-image parameter set (background/output_format) and
// native alpha. The CLI accepts an arbitrary --model, so an id outside this set would 400 on those
// fields while the docs promised transparency (the dall-e-2/dall-e-3 generation, retired 2026-05-12,
// is why the allowlist exists). Anything not listed falls back to the flat-key flow instead of
// claiming alpha it cannot deliver — the rule is the ALLOWLIST, not any particular id.
// gpt-image-2 is NOT listed: it returns HTTP 400 "not supported for this model" on
// background:"transparent" (field report, 2026-11), so it takes the flat-key path. It still carries
// the rest of the GPT-image parameter set — see hasGptImageParams.
// Derived from image-model-profiles.mjs (transparency "native-alpha", dated snapshots included):
// the gpt-image-2.5 and 2.6 families.
export const NATIVE_ALPHA_MODELS = new Set(nativeAlphaIds("openai"));
// Google models whose profile says native alpha (Nano Banana 3: imageConfig.background). Kept apart
// from NATIVE_ALPHA_MODELS, which is the OpenAI allowlist and a subset of the OpenAI registry.
export const GOOGLE_NATIVE_ALPHA_MODELS = new Set(nativeAlphaIds("google"));

export function hasNativeAlpha({ backend, model } = {}) {
  if (backend === "google") return GOOGLE_NATIVE_ALPHA_MODELS.has(canonicalModelId(model ?? ""));
  return backend === "openai" && NATIVE_ALPHA_MODELS.has(model ?? DEFAULT_OPENAI_IMAGE_MODEL);
}

// Does this model take the GPT-image parameter set (quality, output_format, an explicit opaque
// background)? Wider than native alpha: gpt-image-2 has the parameters but not transparency.
export function hasGptImageParams({ backend, model } = {}) {
  return (
    backend === "openai" &&
    Object.hasOwn(QUALITY_TIERS_BY_MODEL, model ?? DEFAULT_OPENAI_IMAGE_MODEL)
  );
}

// The output_format vocabulary the GPT-image models accept. The CLI validates --output-format
// against this at parse time; whether a given one may be paired with a TRANSPARENT background is a
// separate, narrower question — see ALPHA_FORMATS.
export const OUTPUT_FORMATS = ["png", "jpeg", "webp"];

// The `quality` vocabulary, PER MODEL — not one global list. gpt-image-2.5 added `xhigh` and `max`;
// gpt-image-2 never had them, so a global list would happily send `max` to a model that 400s on it.
// Lives beside OUTPUT_FORMATS because it is the same kind of thing: a GPT-image parameter
// vocabulary the CLI must reject typos against BEFORE any spend. Whether a tier can be PRICED is a
// separate, narrower question the cost gate answers (auto is deliberately unpriced).
// Per model, read from image-model-profiles.mjs.
const GPT_IMAGE_25_TIERS = ["low", "medium", "high", "xhigh", "max", "auto"];
const QUALITY_TIERS_BY_MODEL = openaiQualityTiers();

// The UNION, for the parse-time typo check only. parseGenerateArgs cannot know the model (flags
// arrive in any order and batch items carry their own), so it catches an outright typo and leaves
// the per-model judgement to assertQuality once the request is assembled.
export const QUALITY_TIERS = GPT_IMAGE_25_TIERS;

// The tiers this model accepts, or null when the question does not apply: a non-openai backend
// (no `quality` field is built for it at all — see shapeRequest) or an openai id the harness has
// no vocabulary for. null means "assertQuality cannot judge this — warn, don't stay silent, and
// never throw" — a new model id must not be blocked here before the registry catches up.
export function qualityTiersFor({ backend, model } = {}) {
  if (backend === "runcomfy" && model === RUNCOMFY_GPT_IMAGE_2.id)
    return RUNCOMFY_GPT_IMAGE_2.qualities;
  if (backend !== "openai") return null;
  return QUALITY_TIERS_BY_MODEL[model ?? DEFAULT_OPENAI_IMAGE_MODEL] ?? null;
}

// Reject a tier the model cannot take, before the spend. A backend that has no quality parameter
// gets a WARNING instead of a refusal — the value is inert there, and saying so out loud matches
// how --output-format is already handled rather than breaking callers who pass a harmless flag.
// An openai model id absent from QUALITY_TIERS_BY_MODEL gets a WARNING too, for the same reason —
// NOT a silent pass: buildGenerateReq runs before the --allow-unpriced-spend path bypasses the
// price gate, so an unrecognized model id plus a garbage quality string would otherwise reach the
// live API with nothing local to catch it. Never a throw here — allowlisting model ids themselves
// is a separate, larger change this task does not make.
export function assertQuality({ backend, model, quality } = {}, { log = console.error } = {}) {
  if (quality == null || quality === "") return;
  const tiers = qualityTiersFor({ backend, model });
  if (!tiers) {
    if (backend !== "openai")
      log(
        `[jen-generate] warning: --quality ${quality} is ignored on the ${backend} backend (it does not take a quality parameter); the backend's own setting applies.`,
      );
    else
      log(
        `[jen-generate] warning: --quality ${quality} could not be checked against model "${model}" (unrecognized openai model id — add it to QUALITY_TIERS_BY_MODEL in transparency.mjs); sending it unvalidated.`,
      );
    return;
  }
  if (!tiers.includes(quality))
    throw new Error(
      `quality "${quality}" is not accepted by model "${model ?? DEFAULT_OPENAI_IMAGE_MODEL}"; use one of ${tiers.join("|")}`,
    );
}

// The formats a TRANSPARENT request may ask for. png only — deliberately NARROWER than "formats
// that carry alpha", because carrying alpha is not the bar. The native path owes the caller two
// things nothing downstream can do (finishNativeAlpha): detect a fully-opaque result, and crop the
// dead margins that crash Godot 4.6's PNG importer at exit 127 and abort the whole project import.
// BOTH need the returned bytes DECODED, and the bundled codec is PNG-only (png-codec.mjs; zero
// dependencies is policy, and a VP8/VP8L decoder is not a 300-line file). Permitting webp meant
// decodePng threw, the catch returned the bytes untouched, and both protections vanished silently.
// Refuse rather than half-support: the rest of the pixel toolchain (jen-remove-bg, cropAlphaMargins,
// the crop audits) is PNG-only too, so a transparent webp had nothing downstream that could read it.
export const ALPHA_FORMATS = new Set(["png"]);

// Carries alpha in principle — used ONLY to explain why a refusal happened, never to permit one.
const CARRIES_ALPHA = new Set(["png", "webp"]);

// STRUCTURAL, not a comment. Fail here rather than at the API with an opaque 400 (jpeg), or —
// worse — succeed with the verification and the crop both silently skipped (webp).
export function assertAlphaCapableFormat(background, outputFormat) {
  if (background !== "transparent" || ALPHA_FORMATS.has(outputFormat)) return;
  const why = CARRIES_ALPHA.has(outputFormat)
    ? `output_format "${outputFormat}" carries alpha, but the harness cannot verify or crop it — the bundled codec is PNG-only, so the fully-opaque check and the Godot-crash margin crop would both be skipped`
    : `output_format "${outputFormat}" cannot carry alpha`;
  throw new Error(`${why}; use ${[...ALPHA_FORMATS].join(" or ")} with a transparent background`);
}

// Asset types that are CUT OUT of their background by nature, so the recipe defaults them to
// transparent. Everything else (icon, background, ui_panel, splash, portrait, tileset) and every
// unknown/absent type defaults to OPAQUE — conservative on purpose: a store icon must be full-bleed
// with no alpha, and alpha corners get flattened or platform-masked.
export const CUTOUT_ASSET_TYPES = new Set(["sprite", "character", "item", "vfx"]);

// The recipe decides; the caller overrides. Three-state by design — a boolean cannot say "let the
// recipe decide" AND "force opaque". `auto` is deliberately NOT offered: it makes alpha
// nondeterministic and removes any promise about compositing behaviour.
export function resolveBackground({ assetType, background, transparency } = {}) {
  if (background === "transparent" || background === "opaque") return background;
  if (background != null && background !== "")
    throw new Error(`--background must be "transparent" or "opaque"; got "${background}"`);
  if (transparency) return "transparent"; // legacy boolean == an explicit request for transparent
  return CUTOUT_ASSET_TYPES.has(assetType) ? "transparent" : "opaque";
}

// WHICH MECHANISM this request gets: "native" (the model returns real alpha), "flat-key" (paint one
// exact colour and key it back out afterwards) or "none" (opaque; no cutout was asked for).
//
// ONE resolver, and every consumer must ask IT. The prompt path and the request-body path used to
// answer this question separately and phrase it differently: the prompt asked the prompt FAMILY
// (`family === "gpt-image-2"`, which is really "the backend is openai") while the body asked the
// MODEL (hasNativeAlpha). They disagree for every reachable `--backend openai --model <id outside
// NATIVE_ALPHA_MODELS> --asset-type sprite`: the prompt dropped its background clause as though
// native alpha were coming, the body requested none (a non-allowlisted id 400s on those fields),
// needsBgRemoval came back true, and the keyer was handed an image whose background colour the
// prompt had never named.
// Nothing errored and the sprite shipped with its background intact. Native alpha is a property of
// the MODEL, so the answer is derived once, here — never re-derived from the transport.
export function alphaStrategyFor(req = {}) {
  if (resolveBackground(req) !== "transparent") return "none";
  return hasNativeAlpha(req) ? "native" : "flat-key";
}

// Backdrop language defeats a transparent request: per OpenAI, prompt instructions take priority
// over background:"transparent". Dropping the recipe's background clause only fixes OUR half - the
// author's prompt and the art-direction text pass through unmodified, so "a knight on a moonlit
// stone floor", or a visualVibe of "misty forest scene", still defeats the flag. A warning, never a
// block: the author may have meant it.
//
// Scanned against the AUTHORED text only, never the composed prompt - our own recipe constraints
// include "no ground shadow", which would otherwise warn on every single transparent sprite.
const BACKDROP_RE =
  /\b(backgrounds?|backdrops?|scenery|scene|landscape|skyline|sky|horizon|floor|ground|wall|room|forest|meadow|street|indoors?|outdoors?|in (a|the) [a-z]+)\b/i;

// A negated mention is a constraint, not a backdrop: "no background", "without a backdrop".
const NEGATED_RE = /\b(no|without|never|remove|minus)\s+(an?\s+|the\s+)?$/i;

export function detectBackdropLanguage(text) {
  const s = String(text ?? "");
  for (const m of s.matchAll(new RegExp(BACKDROP_RE.source, "gi")))
    if (!NEGATED_RE.test(s.slice(0, m.index))) return m[0];
  return null;
}

// The two externally supplied sources - neither is ours to rewrite, both can defeat the flag.
export function authoredText({ prompt, artDirection } = {}) {
  const ad = artDirection ?? {};
  return [prompt, ad.visualVibe, ad.artStyle, ad.mood].filter(Boolean).join(" | ");
}

export function warnBackdropLanguage(req) {
  const hit = detectBackdropLanguage(authoredText(req));
  if (!hit) return null;
  const label = req.label ?? req.assetType ?? "";
  console.error(
    `[jen-generate] warning: transparent background requested but the prompt or art direction describes a background ("${hit}")${label ? ` for ${label}` : ""}. Prompt instructions OUTRANK background:"transparent" - the model will likely paint that background and the result will NOT have alpha. Describe only the subject.`,
  );
  return hit;
}

// Post-process a NATIVE-alpha PNG: verify it actually came back transparent, then crop the dead
// margins. Cropping is not cosmetic — Godot 4.6's PNG importer silently crashes (exit 127) on large
// fully-transparent margins and aborts the whole project import; measured native margins ran
// 10.5%-37.3%. Keying is deliberately NOT done here: native output may contain legitimate
// key-colored pixels. Any decode failure returns the original bytes — never lose the generation.
// `alphaFloor` (a model profile's, e.g. Nano Banana 3) zeroes the faint background haze some models
// leave under real alpha; it runs before the crop so the haze cannot hold the margins open.
export function finishNativeAlpha(bytes, label, { alphaFloor = 0 } = {}) {
  let png;
  try {
    png = decodePng(bytes);
  } catch {
    return { bytes, cropped: false, transparent: null };
  }
  let anyTransparent = false;
  for (let i = 3; i < png.data.length; i += 4)
    if (png.data[i] === 0) {
      anyTransparent = true;
      break;
    }
  if (!anyTransparent) {
    console.error(
      `[jen-generate] warning: transparent background was requested but the returned image is fully opaque${label ? ` (${label})` : ""} — the prompt almost certainly described a background. Re-prompt with the subject only; do NOT chroma-key this, it was not generated against a flat key.`,
    );
    return { bytes, cropped: false, transparent: false };
  }
  let floored = false;
  for (let i = 3; alphaFloor > 0 && i < png.data.length; i += 4)
    if (png.data[i] > 0 && png.data[i] < alphaFloor) {
      png.data[i] = 0;
      floored = true;
    }
  const out = cropAlphaMargins(png);
  if (!out.cropped)
    return { bytes: floored ? encodePng(png) : bytes, cropped: false, transparent: true };
  return {
    bytes: encodePng({ width: out.width, height: out.height, data: out.data }),
    cropped: true,
    transparent: true,
  };
}
