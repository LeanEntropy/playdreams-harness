// .playdreams/scripts/sprite-studio-backends.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import {
  billingBasisFor,
  DEFAULT_BACKEND,
  DEFAULT_MODEL,
  estimateBatchUsd,
  IMAGE_MODELS,
  listBackends,
  QUALITIES,
  SIZES,
} from "./sprite-studio-backends.mjs";

const cfgWith = (env) => resolveConfig(buildConfig(env), env);

test("the reference default is Flare, and Sunburst is offered with its warning", () => {
  assert.equal(DEFAULT_BACKEND, "openai");
  assert.equal(DEFAULT_MODEL, "gpt-image-2.5-flare");
  const flare = IMAGE_MODELS.find((m) => m.id === "gpt-image-2.5-flare");
  const sunburst = IMAGE_MODELS.find((m) => m.id === "gpt-image-2.5-sunburst");
  assert.equal(flare.nativeAlpha, true);
  assert.equal(flare.refCapable, true);
  assert.equal(sunburst.note, "slower — hero art, not iteration");
  assert.deepEqual(SIZES, ["1024x1024", "1024x1536", "1536x1024"]);
  assert.deepEqual(QUALITIES, ["low", "medium", "high", "xhigh", "max", "auto"]);
});

test("a backend with no key is listed but disabled, naming its env var", () => {
  const rows = listBackends(cfgWith({}));
  const openai = rows.find((r) => r.backend === "openai");
  assert.equal(openai.keyEnv, "OPENAI_API_KEY");
  assert.equal(openai.keyPresent, false);
  assert.equal(
    openai.disabledReason,
    "no token for openai: set OPENAI_API_KEY in the project .env",
  );
  assert.equal(rows.find((r) => r.backend === "google").keyEnv, "GEMINI_API_KEY");
  assert.equal(rows.find((r) => r.backend === "runcomfy").keyEnv, "RUNCOMFY_TOKEN");
});

test("a present key enables the backend and only openai/google are ref-capable", () => {
  const rows = listBackends(cfgWith({ OPENAI_API_KEY: "sk-x", GEMINI_API_KEY: "g-x" }));
  const openai = rows.find((r) => r.backend === "openai");
  assert.equal(openai.keyPresent, true);
  assert.equal(openai.disabledReason, null);
  assert.equal(openai.refCapable, true);
  assert.equal(rows.find((r) => r.backend === "google").refCapable, true);
  assert.equal(rows.find((r) => r.backend === "runcomfy").refCapable, false);
  assert.equal(rows.find((r) => r.backend === "comfyui-local").refCapable, false);
});

test("the batch upper bound multiplies the table's per-image price by the count", () => {
  const cfg = cfgWith({ OPENAI_API_KEY: "sk-x" });
  const one = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "high",
    count: 1,
    cfg,
  });
  const two = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "high",
    count: 2,
    cfg,
  });
  assert.ok(one.upperBoundUsd > 0);
  assert.equal(Number((two.upperBoundUsd / one.upperBoundUsd).toFixed(3)), 2);
  assert.equal(two.basis, "table");
});

test("a model the pricing table cannot price is refused BEFORE any spend", () => {
  const cfg = cfgWith({ OPENAI_API_KEY: "sk-x" });
  assert.throws(
    () =>
      estimateBatchUsd({
        backend: "openai",
        model: "gpt-image-9-imaginary",
        size: "1024x1024",
        quality: "high",
        count: 1,
        cfg,
      }),
    (e) => e.code === "UNPRICED_MODEL" && /gpt-image-9-imaginary/.test(e.message),
  );
});

// The 2.5 family is priced by OpenAI's own calculator (lib/openai-image-pricing.mjs): same
// per-token rate as gpt-image-2 but fewer output tokens per tier, so its own, lower figures.
test("a 2.5 cell prices from the calculator, not a copy of gpt-image-2, basis table", () => {
  const cfg = cfgWith({ OPENAI_API_KEY: "sk-x" });
  const measured = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "high",
    count: 3,
    cfg,
  });
  const copied = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2.5-flare",
    size: "1024x1024",
    quality: "high",
    count: 3,
    cfg,
  });
  assert.equal(copied.basis, "table");
  assert.equal(measured.upperBoundUsd, 0.633);
  assert.equal(copied.upperBoundUsd, 3 * 0.05268);
});

// auto is deliberately unpriced (its cost depends on the generated image) — the route must
// refuse it the same way it refuses an unknown model id, with no UI escape hatch.
test("auto is unpriced on every openai model — no route around it", () => {
  const cfg = cfgWith({ OPENAI_API_KEY: "sk-x" });
  for (const quality of ["auto"]) {
    assert.throws(
      () =>
        estimateBatchUsd({
          backend: "openai",
          model: "gpt-image-2.5-flare",
          size: "1024x1024",
          quality,
          count: 1,
          cfg,
        }),
      (e) => e.code === "UNPRICED_MODEL",
    );
  }
});

// The plan's billingBasis vocabulary is fixed at three values (measured | declared | none) and
// is a BILLING state — "has a run actually reported a figure" — never true at estimate time. The
// generator's five-valued basis is a separate CONFIDENCE annotation for the UI (was this cell
// measured or copied?) and both must be visible: billingBasisFor collapses the former without
// touching the latter.
test("billingBasisFor collapses every pre-spend basis to declared, and rejects unknown", () => {
  assert.equal(billingBasisFor("table"), "declared");
  assert.equal(billingBasisFor("flat"), "declared");
  assert.equal(billingBasisFor("provisional"), "declared");
  assert.equal(billingBasisFor("declared"), "declared");
  assert.throws(
    () => billingBasisFor("unknown"),
    (e) => e.code === "UNPRICED_MODEL" && /unknown/.test(e.message),
  );
});

test("estimateBatchUsd reports both the raw basis and the collapsed billingBasis", () => {
  const cfg = cfgWith({ OPENAI_API_KEY: "sk-x" });
  const table = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "high",
    count: 1,
    cfg,
  });
  assert.equal(table.basis, "table");
  assert.equal(table.billingBasis, "declared");

  const calculator = estimateBatchUsd({
    backend: "openai",
    model: "gpt-image-2.5-flare",
    size: "1024x1024",
    quality: "xhigh",
    count: 1,
    cfg,
  });
  assert.equal(calculator.basis, "table");
  assert.equal(calculator.billingBasis, "declared");
});

test("every openai catalogue entry's qualities come from the model's own tier list", () => {
  const gptImage2 = IMAGE_MODELS.find((m) => m.id === "gpt-image-2");
  const flare = IMAGE_MODELS.find((m) => m.id === "gpt-image-2.5-flare");
  assert.deepEqual(gptImage2.qualities, ["low", "medium", "high", "auto"]);
  assert.deepEqual(flare.qualities, QUALITIES);
  // Dated snapshots are a pinning mechanism, not a separate menu entry.
  assert.equal(
    IMAGE_MODELS.find((m) => m.id === "gpt-image-2.5-flare-2026-09-08"),
    undefined,
  );
});

test("FLUX.3 image-edit and gemini-3.1-flash-image are in the catalogue, priced from the table", () => {
  const flux3 = IMAGE_MODELS.find((m) => m.id === "blackforestlabs/flux-3/image-edit");
  const flash = IMAGE_MODELS.find((m) => m.id === "gemini-3.1-flash-image");
  assert.equal(flux3?.backend, "runcomfy");
  assert.equal(flash?.backend, "google");
  const cfg = cfgWith({});
  const est = (m) =>
    estimateBatchUsd({
      backend: m.backend,
      model: m.id,
      size: SIZES[0],
      quality: "auto",
      count: 1,
      cfg,
    });
  assert.equal(est(flux3).upperBoundUsd, 0.055);
  // Google's published 1K figure plus the estimated input (250) and thinking (1,600) tokens at its
  // listed rates, $0.50 and $3 per 1M (aistudio.google.com/docs/pricing, 2026-12-09).
  assert.equal(est(flash).upperBoundUsd, 0.071925);
});

test("per-model maxRefs comes from the transport's registries; refs reach RunComfy edit models", () => {
  const byId = (id) => IMAGE_MODELS.find((m) => m.id === id);
  assert.equal(byId("gpt-image-2.5-flare").maxRefs, 16);
  assert.equal(byId("blackforestlabs/flux-3/image-edit").maxRefs, 10);
  assert.equal(byId("blackforestlabs/flux-3/image-edit").refCapable, true);
  assert.equal(byId("blackforestlabs/flux-3/image-edit").refsRequired, true);
  assert.equal(byId("blackforestlabs/flux-2/dev/text-to-image").refCapable, false);
  assert.equal(byId("blackforestlabs/flux-2/dev/text-to-image").maxRefs, 0);
  assert.equal(byId("local").maxRefs, 0);
  for (const m of IMAGE_MODELS) assert.equal(m.refCapable, m.maxRefs !== 0, m.id);
});
