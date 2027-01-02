// The studio and the chat price image generation through ONE table, and the studio only offers what
// that table can price. Regression: the studio's Create form opened on gpt-image-2.6-sunburst at
// "high" (the first catalogue entry), which has no price, so Generate refused UNPRICED_MODEL while
// the chat (default gpt-image-2.5-flare) priced fine. Also "Same as original" sizing, and the
// prices added from OpenAI's calculator and RunComfy's pages (checked 2026-12-09). No spend.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { jobQuote } from "./art-gen-job-plan.mjs";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { OPTS, okCli, store } from "./lib/sprite-studio-image-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { parseEstimateBody, parseGenerateBody } from "./sprite-studio-api-image-body.mjs";
import { createBodies, fitHint, renderCreate } from "./sprite-studio-assets/images-view.js";
import { estimateBatchUsd, IMAGE_MODELS, listBackends } from "./sprite-studio-backends.mjs";
import { allocateImageIds, putImage, readImage } from "./sprite-studio-collection.mjs";
import { estimateImageRequest, generateImage } from "./sprite-studio-images.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { coverCrop, fitSize, resolveOriginalSize } from "./sprite-studio-size-fit.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const env = { OPENAI_API_KEY: "sk-x", GEMINI_API_KEY: "g-x", RUNCOMFY_TOKEN: "r-x" };
const cfg = resolveConfig(buildConfig(env), env);
const backends = listBackends(cfg);
const offered = backends.flatMap((b) => b.models);
const combos = offered.flatMap((m) =>
  m.sizes.flatMap((size) => m.qualities.map((quality) => ({ m, size, quality }))),
);

test("every model x size x quality the studio can send has a PRICING entry", () => {
  assert.ok(combos.length > 0);
  for (const { m, size, quality } of combos) {
    const body = parseEstimateBody({ backend: m.backend, model: m.id, size, quality, count: 1 });
    const q = estimateBatchUsd({ ...body, cfg });
    assert.ok(Number.isFinite(q.upperBoundUsd), `${m.id}/${size}/${quality} is unpriced`);
  }
});

test("newly priced models and tiers are offered; auto is not; the form opens on the default", () => {
  const byId = Object.fromEntries(offered.map((m) => [m.id, m]));
  const all = ["low", "medium", "high", "xhigh", "max"];
  for (const id of [
    "gpt-image-2.6-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.5-flare",
    "gpt-image-2.5-sunburst",
  ])
    assert.deepEqual(byId[id]?.qualities, all, id);
  assert.equal(byId["gpt-image-2"], undefined, "retired");
  assert.ok(byId["blackforestlabs/flux-2/dev/edit"], "FLUX.2 dev edit has its published price");
  assert.ok(
    IMAGE_MODELS.some((m) => m.qualities?.includes("auto")),
    "auto is in the catalogue",
  );
  for (const m of offered) assert.ok(m.backend !== "openai" || !m.qualities.includes("auto"));
  const html = renderCreate({ backends });
  assert.match(html, /<option value="openai\|gpt-image-2\.5-flare" selected>/);
  assert.match(html, /gpt-image-2\.6-sunburst/);
  assert.equal(createBodies({}, backends).estimate.model, "gpt-image-2.5-flare");
});

test("new cells quote OpenAI's calculator figures and RunComfy's published rates", () => {
  const usd = (backend, model, size, quality) =>
    estimateBatchUsd({ backend, model, size, quality, count: 1, cfg }).upperBoundUsd;
  assert.equal(usd("openai", "gpt-image-2.6-sunburst", "1024x1024", "low"), 0.02472);
  assert.equal(usd("openai", "gpt-image-2.6-flare", "1536x1024", "medium"), 0.03396);
  assert.equal(usd("openai", "gpt-image-2.6-flare", "1024x1536", "max"), 0.16464);
  assert.equal(usd("openai", "gpt-image-2.5-sunburst", "1024x1024", "xhigh"), 0.09366);
  assert.equal(usd("runcomfy", "blackforestlabs/flux-2/dev/edit", "1024x1024", "auto"), 0.026);
  const flux2 = "blackforestlabs/flux-2/dev/text-to-image";
  assert.equal(usd("runcomfy", flux2, "1024x1024", "auto"), 0.013);
});

// The studio and chat bodies still accept only the profile's standard sizes (BAD_FIELD otherwise);
// a custom size reaches the price table through jen-generate-cli, which prices it here.
test("a valid custom size prices by the calculator; an invalid one stays unpriced", () => {
  const req = {
    backend: "openai",
    model: "gpt-image-2.5-flare",
    size: "1536x864",
    quality: "high",
  };
  assert.equal(estimateBatchUsd({ ...req, count: 1, cfg }).upperBoundUsd, 0.03234);
  assert.throws(
    () => jobQuote({ ...req, prompt: "a red dragon" }, { studio: { cfg } }),
    (e) => e.code === "BAD_FIELD",
  );
  for (const size of ["512x512", "1000x1000", "3840x1024"])
    assert.throws(
      () => estimateBatchUsd({ ...req, size, count: 1, cfg }),
      (e) => e.code === "UNPRICED_MODEL",
      size,
    );
});

test("the studio generate path and the chat path quote the same price for the same request", () => {
  for (const { m, size, quality } of combos) {
    if (m.refsRequired) continue; // edit models need a ref; the shared estimator is still covered
    const req = { backend: m.backend, model: m.id, size, quality };
    const studio = estimateImageRequest(null, { ...req, count: 1, cfg }).upperBoundUsd;
    const chat = jobQuote({ ...req, prompt: "a red dragon" }, { studio: { cfg } }).usd;
    assert.equal(chat, studio, `${m.id}/${size}/${quality}`);
  }
});

test("fitSize keeps an exact priced size and otherwise picks the closest aspect ratio", () => {
  const sizes = ["1024x1024", "1024x1536", "1536x1024"];
  assert.deepEqual(fitSize(sizes, 1024, 1536), { size: "1024x1536", exact: true });
  assert.deepEqual(fitSize(sizes, 64, 64), { size: "1024x1024", exact: false });
  assert.deepEqual(fitSize(sizes, 400, 250), { size: "1536x1024", exact: false });
  assert.deepEqual(fitSize(sizes, 90, 160), { size: "1024x1536", exact: false });
  assert.deepEqual(fitSize(["1024x1024"], 300, 100), { size: "1024x1024", exact: false });
});

test("coverCrop fills the target exactly, keeping the aspect and the alpha", () => {
  const w = 30;
  const h = 20;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([200, 10, 10, i % w < 15 ? 255 : 0], i * 4);
  const out = coverCrop({ width: w, height: h, data }, 12, 12);
  assert.equal(out.width, 12);
  assert.equal(out.height, 12);
  assert.equal(out.data.length, 12 * 12 * 4);
  assert.equal(out.data[3], 255, "left edge stays opaque");
  assert.equal(out.data[(12 - 1) * 4 + 3], 0, "right edge stays transparent");
  assert.equal(out.data[0], 200, "colour is not darkened by premultiplication");
});

function storeWith(w, h) {
  const root = join(makeTempDir("ss-size-fit-"), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  const now = () => "2026-12-08T10:00:00.000Z";
  const [imageId] = allocateImageIds(root, 1, { now }).imageIds;
  putImage(root, {
    imageId,
    pngBytes: encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 9) }),
    slug: "src",
    displayName: "Src",
    source: "generated",
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    w,
    h,
    now,
  });
  return { root, imageId };
}

test('"Same as original" generates the closest priced size and prices that size', () => {
  const { root, imageId } = storeWith(300, 200);
  const raw = { backend: "openai", size: "original", quality: "medium", fromImageId: imageId };
  const est = resolveOriginalSize(raw, { root, cfg }, { forEstimate: true });
  assert.deepEqual(est.fit, {
    sourceSize: "300x200",
    generatedSize: "1536x1024",
    targetSize: { w: 300, h: 200 },
  });
  const b = parseEstimateBody(est.body);
  assert.equal(b.model, "gpt-image-2.5-flare");
  assert.equal(b.size, "1536x1024");
  const priced = estimateBatchUsd({ ...b, cfg }).upperBoundUsd;
  const direct = estimateBatchUsd({ ...b, size: "1536x1024", cfg }).upperBoundUsd;
  assert.equal(priced, direct);
  const gen = resolveOriginalSize({ ...raw, prompt: "p", subject: "src" }, { root, cfg });
  assert.equal(parseGenerateBody(gen.body).fromImageId, imageId);
  assert.match(fitHint(est.fit), /generates 1536x1024.*crops it to 300x200/);
});

test('"Same as original" keeps the original size when the model offers it', () => {
  const { root, imageId } = storeWith(1024, 1536);
  const raw = { backend: "openai", size: "original", fromImageId: imageId };
  const { body, fit } = resolveOriginalSize(raw, { root, cfg }, { forEstimate: true });
  assert.equal(body.size, "1024x1536");
  assert.equal(fit.targetSize, null);
  assert.equal(body.fromImageId, undefined, "the estimate body carries no fromImageId");
  assert.throws(
    () =>
      resolveOriginalSize({ ...raw, model: "gpt-image-2" }, { root, cfg }, { forEstimate: true }),
    (e) => e.code === "BAD_FIELD" && /gpt-image-2 can't be used any more/.test(e.message),
  );
  const html = renderCreate({ backends, form: { fromImageId: imageId, size: "original" } });
  assert.match(html, /<option value="original" selected>Same as original<\/option>/);
  assert.equal(
    createBodies({ fromImageId: imageId, size: "original" }, backends).estimate.fromImageId,
    imageId,
  );
});

test("a targetSize stores the generated image cover-cropped to the original's exact dimensions", async () => {
  const root = store("ss-size-fit-gen-");
  const r = await generateImage(
    root,
    { ...OPTS, targetSize: { w: 24, h: 12 } },
    { runCli: okCli() },
  );
  assert.equal(r.results[0].ok, true, JSON.stringify(r.results[0]));
  const image = readImage(root, r.imageIds[0]);
  assert.equal(image.w, 24);
  assert.equal(image.h, 12);
  assert.equal(image.generation.fittedTo, "24x12");
  assert.equal(image.generation.size, OPTS.size, "the record keeps the size actually generated");
});
