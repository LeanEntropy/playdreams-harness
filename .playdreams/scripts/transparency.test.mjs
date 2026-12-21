import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_OPENAI_IMAGE_MODEL, OPENAI_IMAGE_MODEL_IDS } from "./jen-config.mjs";
import { encodePng } from "./png-codec.mjs";
import {
  alphaStrategyFor,
  assertAlphaCapableFormat,
  assertQuality,
  authoredText,
  detectBackdropLanguage,
  finishNativeAlpha,
  hasGptImageParams,
  hasNativeAlpha,
  NATIVE_ALPHA_MODELS,
  OUTPUT_FORMATS,
  QUALITY_TIERS,
  qualityTiersFor,
  resolveBackground,
} from "./transparency.mjs";

// ── relocated from prompt-recipes.test.mjs (the symbols moved; only the imports had followed) ──

test("resolveBackground: the RECIPE decides — cutout types transparent, everything else opaque", () => {
  for (const t of ["sprite", "character", "item", "vfx"])
    assert.equal(resolveBackground({ assetType: t }), "transparent", `${t} defaults transparent`);
  for (const t of ["icon", "background", "portrait", "ui_panel", "tileset", "splash"])
    assert.equal(resolveBackground({ assetType: t }), "opaque", `${t} defaults opaque`);
  // Unknown / absent asset type is conservatively opaque, never a guess at transparent.
  assert.equal(resolveBackground({}), "opaque");
  assert.equal(resolveBackground({ assetType: "made-up" }), "opaque");
});

test("resolveBackground: explicit --background overrides the recipe both ways", () => {
  assert.equal(resolveBackground({ assetType: "sprite", background: "opaque" }), "opaque");
  assert.equal(resolveBackground({ assetType: "icon", background: "transparent" }), "transparent");
  // The legacy boolean still means "transparent"; an explicit value outranks it.
  assert.equal(resolveBackground({ assetType: "icon", transparency: true }), "transparent");
  assert.equal(
    resolveBackground({ assetType: "sprite", transparency: true, background: "opaque" }),
    "opaque",
  );
});

test("resolveBackground: 'auto' is REJECTED, not silently accepted", () => {
  assert.throws(
    () => resolveBackground({ background: "auto" }),
    /must be "transparent" or "opaque"/,
  );
  assert.throws(() => resolveBackground({ background: "clear" }), /got "clear"/);
});

test("hasNativeAlpha: only allowlisted openai model ids; every other backend is flat-key", () => {
  assert.equal(hasNativeAlpha({ backend: "openai", model: "gpt-image-2.5-flare" }), true);
  assert.equal(hasNativeAlpha({ backend: "openai" }), true); // defaults to gpt-image-2.5-flare
  assert.equal(hasNativeAlpha({ backend: "openai", model: "no-such-image-model" }), false);
  for (const backend of ["google", "runcomfy", "comfyui-local"])
    assert.equal(hasNativeAlpha({ backend, model: "gpt-image-2" }), false);
});

// ── relocated from jen-generate.test.mjs (same three symbols, same reason) ──

test("detectBackdropLanguage flags leaked backdrop text (prompt OUTRANKS the transparent flag)", () => {
  assert.equal(detectBackdropLanguage("a knight on a moonlit stone floor"), "floor");
  assert.equal(detectBackdropLanguage("a hero, misty forest scene"), "forest");
  assert.equal(detectBackdropLanguage("style: painterly, dark background"), "background");
  assert.equal(detectBackdropLanguage("a red dragon facing right, idle pose"), null);
  assert.equal(detectBackdropLanguage(""), null);
  // Two false positives it must NOT produce: our own recipe constraint, and a negated mention.
  assert.equal(detectBackdropLanguage("single subject, no text, no UI, no ground shadow"), null);
  assert.equal(detectBackdropLanguage("a knight, no background"), null);
});

test("authoredText scans the art direction too — visualVibe can defeat the flag on its own", () => {
  const req = { prompt: "a knight", artDirection: { visualVibe: "misty forest scene" } };
  assert.equal(detectBackdropLanguage(authoredText(req)), "forest");
  assert.equal(detectBackdropLanguage(authoredText({ prompt: "a knight" })), null);
});

test("finishNativeAlpha crops native output and flags a fully-opaque result instead of proceeding", () => {
  const w = 6,
    h = 6;
  const data = Buffer.alloc(w * h * 4, 0);
  const i = (3 * w + 2) * 4;
  data[i] = 10;
  data[i + 3] = 255;
  const cropped = finishNativeAlpha(encodePng({ width: w, height: h, data }), "t");
  assert.equal(cropped.transparent, true);
  assert.equal(cropped.cropped, true);
  // A fully opaque PNG from a transparent request is a detectable failure, reported not swallowed.
  const opaque = finishNativeAlpha(encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 255) }));
  assert.equal(opaque.transparent, false);
  assert.equal(opaque.cropped, false);
  // Undecodable bytes never lose the generation.
  const junk = Buffer.from([1, 2, 3, 4]);
  assert.equal(finishNativeAlpha(junk).bytes, junk);
});

// ── alphaStrategyFor: the ONE resolver the prompt path and the body path must both consult ──

test("alphaStrategyFor: the MECHANISM follows the model, not the backend/prompt family", () => {
  // The bug this exists to make impossible: an openai model id OUTSIDE NATIVE_ALPHA_MODELS is still
  // prompt family gpt-image-2, but has NO native alpha — so it is a flat-key request. The id below is
  // deliberately fictional: the rule is the allowlist, not any one model, and the dall-e-* family
  // that originally motivated it was retired on 2026-05-12.
  assert.equal(alphaStrategyFor({ backend: "openai", assetType: "sprite" }), "native");
  assert.equal(
    alphaStrategyFor({ backend: "openai", model: "gpt-image-2.5-flare", assetType: "sprite" }),
    "native",
  );
  assert.equal(
    alphaStrategyFor({ backend: "openai", model: "no-such-image-model", assetType: "sprite" }),
    "flat-key",
  );
  for (const backend of ["google", "runcomfy", "comfyui-local"])
    assert.equal(alphaStrategyFor({ backend, assetType: "sprite" }), "flat-key", backend);
});

test("alphaStrategyFor: 'none' whenever no cutout was asked for, on every backend", () => {
  assert.equal(alphaStrategyFor({ backend: "openai", assetType: "icon" }), "none");
  assert.equal(alphaStrategyFor({ backend: "runcomfy", assetType: "icon" }), "none");
  assert.equal(alphaStrategyFor({ backend: "openai" }), "none"); // unspecified stays conservative
  // An explicit override decides in both directions, exactly as resolveBackground does.
  assert.equal(
    alphaStrategyFor({ backend: "openai", assetType: "sprite", background: "opaque" }),
    "none",
  );
  assert.equal(
    alphaStrategyFor({ backend: "runcomfy", assetType: "icon", background: "transparent" }),
    "flat-key",
  );
  assert.equal(alphaStrategyFor({ backend: "openai", transparency: true }), "native");
});

test("alphaStrategyFor rejects an invalid --background rather than defaulting it", () => {
  assert.throws(
    () => alphaStrategyFor({ backend: "openai", background: "auto" }),
    /must be "transparent" or "opaque"/,
  );
});

// ── which output formats a transparent request may ask for ──

test("assertAlphaCapableFormat: png only for transparent, and jpeg/webp are refused DIFFERENTLY", () => {
  assert.doesNotThrow(() => assertAlphaCapableFormat("transparent", "png"));
  // jpeg cannot carry alpha at all.
  assert.throws(() => assertAlphaCapableFormat("transparent", "jpeg"), /cannot carry alpha/);
  // webp CAN carry alpha — and is still refused, because the native path must DECODE the result to
  // run the fully-opaque check and the Godot-crash margin crop, and the bundled codec is PNG-only.
  // Permitted, finishNativeAlpha's decodePng threw, the catch handed the bytes back untouched, and
  // both protections were skipped in silence.
  assert.throws(
    () => assertAlphaCapableFormat("transparent", "webp"),
    /carries alpha, but the harness cannot verify or crop it/,
  );
  // None of this constrains an OPAQUE request: no alpha to verify, no dead margin to crop.
  for (const f of OUTPUT_FORMATS) assert.doesNotThrow(() => assertAlphaCapableFormat("opaque", f));
});

test("OUTPUT_FORMATS is the accepted vocabulary, wider than what may carry alpha", () => {
  assert.deepEqual(OUTPUT_FORMATS, ["png", "jpeg", "webp"]);
});

test("hasNativeAlpha: the gpt-image-2.5 family is allowlisted and the default is one of them", () => {
  for (const model of [
    "gpt-image-2.5-flare",
    "gpt-image-2.5-flare-2026-09-08",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.5-sunburst-2026-09-08",
  ])
    assert.equal(hasNativeAlpha({ backend: "openai", model }), true, model);
  // Still an ALLOWLIST, not a denylist: an unlisted id falls back to flat-key rather than
  // claiming alpha it cannot deliver. That property must survive every addition.
  assert.equal(hasNativeAlpha({ backend: "openai", model: "gpt-image-3" }), false);
  assert.equal(hasNativeAlpha({ backend: "openai", model: "no-such-image-model" }), false);
  // The backend still decides first: no openai backend, no native alpha.
  for (const backend of ["google", "runcomfy", "comfyui-local"])
    assert.equal(hasNativeAlpha({ backend, model: "gpt-image-2.5-flare" }), false);
});

test("the shipped constants agree: the default is allowlisted and every alpha model is registered", () => {
  // Repo invariants, so they are asserted HERE rather than thrown at module load. A throw in
  // transparency.mjs would refuse to load jen-generate.mjs, which jen-generate-cli.mjs imports
  // statically at line 23 — bricking runcomfy, google and comfyui-local runs to protect an
  // OpenAI-only rule. These two lines cannot regress without this test going red.
  assert.equal(
    NATIVE_ALPHA_MODELS.has(DEFAULT_OPENAI_IMAGE_MODEL),
    true,
    "a default outside the allowlist silently degrades every request that names no model",
  );
  assert.equal(hasNativeAlpha({ backend: "openai" }), true); // the no-model path, end to end
  for (const model of NATIVE_ALPHA_MODELS)
    assert.ok(
      OPENAI_IMAGE_MODEL_IDS.includes(model),
      `${model} delivers alpha but is not in OPENAI_IMAGE_MODEL_IDS — the cost ledger would not recognise it without an explicit provider`,
    );
});

test("qualityTiersFor: per-model vocabularies, and null where quality is not a parameter", () => {
  assert.deepEqual(qualityTiersFor({ backend: "openai", model: "gpt-image-2" }), [
    "low",
    "medium",
    "high",
    "auto",
  ]);
  for (const model of ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"])
    assert.deepEqual(qualityTiersFor({ backend: "openai", model }), [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "auto",
    ]);
  // No model named: the default's vocabulary, resolved through the same constant as everything else.
  assert.ok(qualityTiersFor({ backend: "openai" }).includes("max"));
  // An unknown openai id has no known vocabulary, and neither does a non-openai backend.
  assert.equal(qualityTiersFor({ backend: "openai", model: "no-such-image-model" }), null);
  for (const backend of ["runcomfy", "google", "comfyui-local"])
    assert.equal(qualityTiersFor({ backend }), null);
});

test("assertQuality: xhigh and max pass on 2.5, are REJECTED on gpt-image-2, and warn off-openai", () => {
  for (const quality of ["low", "medium", "high", "xhigh", "max", "auto"])
    assert.doesNotThrow(() =>
      assertQuality({ backend: "openai", model: "gpt-image-2.5-flare", quality }),
    );
  // The whole point of a per-model list: gpt-image-2 has no xhigh, so this is a 400 caught locally.
  assert.throws(
    () => assertQuality({ backend: "openai", model: "gpt-image-2", quality: "xhigh" }),
    /quality "xhigh" is not accepted by model "gpt-image-2".*low\|medium\|high\|auto/s,
  );
  assert.throws(
    () => assertQuality({ backend: "openai", model: "gpt-image-2.5-flare", quality: "maxx" }),
    /quality "maxx" is not accepted/,
  );
  // A backend with no quality parameter: never silently applied, never a hard failure either.
  const said = [];
  assert.doesNotThrow(() =>
    assertQuality({ backend: "runcomfy", quality: "high" }, { log: (m) => said.push(m) }),
  );
  assert.equal(said.length, 1);
  assert.match(said[0], /quality .* is ignored on the runcomfy backend/);
  // No quality set is not a question worth asking.
  assert.doesNotThrow(() => assertQuality({ backend: "runcomfy" }));
  assert.deepEqual(QUALITY_TIERS, ["low", "medium", "high", "xhigh", "max", "auto"]);
});

test("assertQuality: an UNRECOGNIZED openai model id warns rather than silently accepting anything", () => {
  // The gap the fix-round exists to close: an openai request naming a model id absent from
  // QUALITY_TIERS_BY_MODEL must not be "anything goes" — it must be visible, not a hard refusal
  // (a new model id should not be blocked before the registry catches up).
  const said = [];
  assert.doesNotThrow(() =>
    assertQuality(
      { backend: "openai", model: "no-such-image-model", quality: "garbage" },
      { log: (m) => said.push(m) },
    ),
  );
  assert.equal(said.length, 1);
  assert.match(said[0], /no-such-image-model/);
  assert.match(said[0], /garbage/);
  // A known model with a valid tier still emits nothing.
  const quiet = [];
  assert.doesNotThrow(() =>
    assertQuality(
      { backend: "openai", model: "gpt-image-2.5-flare", quality: "max" },
      { log: (m) => quiet.push(m) },
    ),
  );
  assert.equal(quiet.length, 0);
  // A known model with an invalid tier still throws (unchanged).
  assert.throws(
    () => assertQuality({ backend: "openai", model: "gpt-image-2", quality: "max" }),
    /quality "max" is not accepted by model "gpt-image-2"/,
  );
});

test("gpt-image-2 400s on a transparent background: flat-key, but keeps the GPT-image parameters", () => {
  assert.equal(NATIVE_ALPHA_MODELS.has("gpt-image-2"), false);
  assert.equal(hasNativeAlpha({ backend: "openai", model: "gpt-image-2" }), false);
  assert.equal(
    alphaStrategyFor({ backend: "openai", model: "gpt-image-2", assetType: "sprite" }),
    "flat-key",
  );
  assert.equal(hasGptImageParams({ backend: "openai", model: "gpt-image-2" }), true);
  assert.equal(hasGptImageParams({ backend: "openai" }), true);
  assert.equal(hasGptImageParams({ backend: "openai", model: "no-such-image-model" }), false);
  assert.equal(hasGptImageParams({ backend: "runcomfy", model: "gpt-image-2" }), false);
});
