// The per-model knowledge module: every catalogue model fully described, and every consumer (ref
// caps, sizes, alpha routing, pricing, the prompt builder) reading it. No network, no spend.
import assert from "node:assert/strict";
import { test } from "node:test";
import { priceKnown } from "./cost-ledger.mjs";
import {
  assertModelRequest,
  canonicalModelId,
  IMAGE_MODEL_PROFILES,
  profileFor,
  REQUIRED_PROFILE_FIELDS,
  REQUIRED_PROMPTING_FIELDS,
  refPreambleFor,
  TRANSPARENCY_METHODS,
} from "./image-model-profiles.mjs";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { assertLiveReady, shapePrompt } from "./jen-generate.mjs";
import { SIZE_TO_GEMINI } from "./jen-generate-gemini.mjs";
import { estimateBatchUsd, IMAGE_MODELS, modelEntry, SIZES } from "./sprite-studio-backends.mjs";
import { alphaStrategyFor } from "./transparency.mjs";

const OFFICIAL =
  /^https:\/\/(developers\.openai\.com|aistudio\.google\.com|cloud\.google\.com|docs\.cloud\.google\.com)\//;
const cfg = resolveConfig(buildConfig({}), {});
const pricing = cfg.costLedger.pricing;

test("every openai/google catalogue model has a complete knowledge entry", () => {
  const profiled = IMAGE_MODELS.filter((m) => m.backend === "openai" || m.backend === "google");
  assert.ok(profiled.length >= 9);
  for (const m of profiled) {
    const p = profileFor(m.id);
    assert.ok(p, `${m.id} has no profile in image-model-profiles.mjs`);
    for (const f of REQUIRED_PROFILE_FIELDS) assert.ok(p[f] !== undefined, `${m.id}: missing ${f}`);
    for (const f of REQUIRED_PROMPTING_FIELDS)
      assert.ok(p.prompting[f] !== undefined, `${m.id}: prompting missing ${f}`);
    assert.ok(p.prompting.dos.length && p.prompting.donts.length, `${m.id}: empty do's/don'ts`);
    assert.ok(TRANSPARENCY_METHODS.includes(p.transparency), `${m.id}: transparency`);
    assert.ok(Number.isInteger(p.maxRefs) && p.maxRefs >= 0, `${m.id}: maxRefs`);
    // OpenAI sizes are the shared studio sizes; a Google size is one the Gemini shaper can send.
    const known = m.backend === "google" ? Object.keys(SIZE_TO_GEMINI) : SIZES;
    assert.ok(p.sizes.length && p.sizes.every((s) => known.includes(s)), `${m.id}: sizes`);
    assert.ok(p.api.generate && p.api.edit, `${m.id}: api`);
    assert.ok(p.sources.length && p.sources.every((u) => OFFICIAL.test(u)), `${m.id}: sources`);
    assert.equal(m.maxRefs, p.maxRefs, `${m.id}: catalogue cap differs from its profile`);
    assert.deepEqual(m.sizes, p.sizes, `${m.id}: catalogue sizes differ from its profile`);
  }
});

test("the owner's model list is in the catalogue", () => {
  for (const id of [
    "gpt-image-2.6-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.5-flare",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-3.1-flash-lite-image",
  ])
    assert.ok(
      IMAGE_MODELS.some((m) => m.id === id),
      `${id} missing from the catalogue`,
    );
  assert.ok(!IMAGE_MODELS.some((m) => m.id === "gpt-image-2"), "a retired model is not offered");
  assert.equal(profileFor("gpt-image-2").label, "GPT-Image 2", "old records keep their name");
});

test("refs above a model's cap are refused before any spend", () => {
  const refs = (n) => Array.from({ length: n }, () => ({ role: "style" }));
  for (const p of IMAGE_MODEL_PROFILES.filter((m) => !m.retired)) {
    assert.doesNotThrow(() => assertModelRequest({ model: p.id, refs: refs(p.maxRefs) }));
    assert.throws(
      () => assertModelRequest({ model: p.id, refs: refs(p.maxRefs + 1) }),
      new RegExp(`at most ${p.maxRefs} reference`),
    );
  }
  const lite = { backend: "google", model: "gemini-3.1-flash-lite-image", size: "1024x1024" };
  assert.throws(() => assertLiveReady({ ...lite, refs: refs(4) }), /at most 3 reference/);
});

test("sizes are per model: Nano Banana 2 Lite is square only", () => {
  const lite = { backend: "google", model: "gemini-3.1-flash-lite-image" };
  assert.throws(() => assertLiveReady({ ...lite, size: "1536x1024" }), /does not take size/);
  assert.doesNotThrow(() => assertLiveReady({ ...lite, size: "1024x1024" }));
  assert.deepEqual(modelEntry("google", lite.model).sizes, ["1024x1024"]);
});

test("transparency routes per model: native alpha only where the profile says so", () => {
  for (const p of IMAGE_MODEL_PROFILES)
    for (const id of [p.id, ...p.snapshots]) {
      const got = alphaStrategyFor({ backend: p.backend, model: id, background: "transparent" });
      assert.equal(got, p.transparency === "native-alpha" ? "native" : "flat-key", id);
    }
  assert.equal(profileFor("gpt-image-2.6-sunburst").transparency, "native-alpha");
  assert.equal(profileFor("gpt-image-2").transparency, "flat-key+jen-remove-bg");
  assert.equal(profileFor("gemini-nano-banana-2.1").transparency, "flat-key+jen-remove-bg");
});

test("every model is priced or explicitly unpriced (and an unpriced one refuses to quote)", () => {
  for (const p of IMAGE_MODEL_PROFILES) {
    const provider = p.backend;
    const quality = p.qualities ? "high" : "auto";
    const known = priceKnown({ provider, model: p.id, size: p.sizes[0], quality, pricing });
    if (p.unpriced) {
      assert.equal(known, false, `${p.id} is declared unpriced but carries a price`);
      assert.throws(
        () =>
          estimateBatchUsd({
            backend: p.backend,
            model: p.id,
            size: p.sizes[0],
            quality,
            count: 1,
            cfg,
          }),
        (e) => e.code === "UNPRICED_MODEL",
      );
    } else assert.equal(known, true, `${p.id}: no price and not declared unpriced`);
  }
});

test("google prices are Google's published 1K figures", () => {
  assert.equal(pricing["gemini-nano-banana-2.1"].perImageUsd, 0.0336);
  assert.equal(pricing["gemini-3.1-flash-image"].perImageUsd, 0.067);
  assert.equal(pricing["gemini-3.1-flash-lite-image"].perImageUsd, 0.0336);
  assert.equal(pricing["gemini-3-pro-image"].perImageUsd, 0.134);
  // Nano Banana 3: $0.0336 at 1K, the 2K output tier $0.0504 (1,680 tokens x $30 / 1M).
  assert.equal(pricing["gemini-nano-banana-3"].perImageUsd, 0.0336);
  for (const size of ["2048x2048", "1664x2496", "2496x1664"])
    assert.equal(pricing["gemini-nano-banana-3"].bySize[size], 0.0504, size);
});

test("Nano Banana 3: native alpha, Google's real 1K and 2K sizes, no price in its note", () => {
  const p = profileFor("gemini-nano-banana-3");
  assert.equal(p.transparency, "native-alpha");
  assert.equal(p.maxRefs, 14);
  assert.deepEqual(p.sizes, [
    "1024x1024",
    "832x1248",
    "1248x832",
    "2048x2048",
    "1664x2496",
    "2496x1664",
  ]);
  assert.equal(modelEntry("google", p.id).nativeAlpha, true);
  assert.equal(modelEntry("google", "gemini-3-pro-image").nativeAlpha, false);
  // The other Google models' portrait/landscape labels are their real 1K output.
  for (const id of ["gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image"])
    assert.deepEqual(profileFor(id).sizes, ["1024x1024", "848x1264", "1264x848"], id);
  // Prices live only in PRICING.
  for (const g of IMAGE_MODEL_PROFILES.filter((x) => x.backend === "google"))
    assert.doesNotMatch(g.note ?? "", /\$/, g.id);
});

test("retired preview ids resolve to today's ids", () => {
  assert.equal(canonicalModelId("gemini-3.1-flash-image-preview"), "gemini-3.1-flash-image");
  assert.equal(canonicalModelId("gemini-3-pro-image-preview"), "gemini-3-pro-image");
  assert.equal(canonicalModelId("gpt-image-2.5-flare"), "gpt-image-2.5-flare");
  assert.equal(modelEntry("google", "gemini-3-pro-image-preview")?.id, "gemini-3-pro-image");
  assert.equal(profileFor("gpt-image-2-2026-04-21")?.id, "gpt-image-2");
});

test("gpt-image-2.6 records SVG and animated GIF output", () => {
  const gif = profileFor("gpt-image-2.6-flare").capabilities.gif;
  assert.equal(gif.outputFormat, "gif");
  assert.deepEqual(gif.frameCount, { min: 2, max: 16, default: 9 });
  assert.ok(modelEntry("openai", "gpt-image-2.6-sunburst").capabilities.svg);
  assert.equal(profileFor("gpt-image-2.5-flare").capabilities.gif, undefined);
});

test("the prompt builder follows each model's guidance", () => {
  const opts = { family: "gpt-image-2", assetType: "sprite", alphaStrategy: "native" };
  const p26 = shapePrompt("a red dragon", { ...opts, model: "gpt-image-2.6-sunburst" });
  assert.match(p26, /^Scene: isolated subject on a fully transparent background$/m);
  assert.match(p26, /^Subject: a red dragon,.* single subject, centered/m);
  assert.match(p26, /^Constraints: no text/m);
  const p25 = shapePrompt("a red dragon", { ...opts, model: "gpt-image-2.5-flare" });
  assert.doesNotMatch(p25, /\n|background/);
  const nb = shapePrompt("a red dragon", {
    family: "nano-banana",
    assetType: "sprite",
    alphaStrategy: "flat-key",
    flatKeyColor: "#FF00FF",
    model: "gemini-nano-banana-2.1",
  });
  assert.match(nb, /solid #FF00FF background/);
  const refs = [{ role: "pose" }, { role: "style" }];
  assert.equal(
    refPreambleFor(refs, "gpt-image-2.6-flare"),
    "Image 1 is the pose reference; Image 2 is the style reference. ",
  );
  assert.equal(
    refPreambleFor(refs, "gemini-3.1-flash-image"),
    "Using the reference images (image 1: pose, image 2: style), ",
  );
});
