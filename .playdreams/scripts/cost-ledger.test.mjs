import assert from "node:assert/strict";
import { test } from "node:test";
import {
  estimateCost,
  estimateCostDetailed,
  hasUnknownCost,
  isProvisionalPriceCell,
  makeCostEntry,
  overBudget,
  priceKnown,
  summarizeCost,
} from "./cost-ledger.mjs";
import { buildConfig, DEFAULT_OPENAI_IMAGE_MODEL, mergePerImagePricing } from "./jen-config.mjs";

const pricing = {
  runcomfy: { perImageUsd: 0.03 },
  "gpt-image-2": { "1024x1536": { high: 0.165, medium: 0.041, low: 0.006 } },
};

test("estimateCost: runcomfy per-image times n", () => {
  assert.equal(estimateCost({ provider: "runcomfy", n: 2, pricing }), 0.06);
});

test("estimateCost: gpt-image-2 by size+quality", () => {
  assert.equal(
    estimateCost({
      provider: "openai",
      model: "gpt-image-2",
      size: "1024x1536",
      quality: "high",
      pricing,
    }),
    0.165,
  );
});

test("estimateCost: local comfyui is free", () => {
  assert.equal(estimateCost({ provider: "comfyui-local", pricing }), 0);
});

test("makeCostEntry stamps ts; an unknown outcome becomes other + a capped note (plan 1.6)", () => {
  const e = makeCostEntry(
    {
      provider: "openai",
      model: "gpt-image-2",
      operation: "generate",
      estCostUsd: 0.165,
      outcome: "pass",
    },
    () => "T",
  );
  assert.equal(e.ts, "T");
  assert.equal(e.actualCostUsd, null);
  assert.equal(e.note, undefined, "a known outcome adds no note");
  const odd = makeCostEntry({ provider: "x", outcome: "ok" }, () => "T");
  assert.equal(odd.outcome, "other");
  assert.equal(odd.note, "outcome: ok");
  const long = makeCostEntry({ provider: "x", outcome: "z".repeat(500) }, () => "T");
  assert.ok(long.note.length <= 120);
  assert.throws(() => makeCostEntry({ provider: "x" }, () => "T"), /missing/);
});

test("summarizeCost + overBudget", () => {
  const rows = [
    { provider: "openai", estCostUsd: 0.165, actualCostUsd: 0.165 },
    { provider: "runcomfy", estCostUsd: 0.03, actualCostUsd: null },
  ];
  const s = summarizeCost(rows);
  assert.equal(s.count, 2);
  assert.equal(Number(s.totalUsd.toFixed(3)), 0.195);
  assert.equal(s.byProvider.openai, 0.165);
  assert.equal(overBudget(rows, 0.1), true);
  assert.equal(overBudget(rows, 1.0), false);
});

test("estimateCost: google uses per-model perImageUsd", () => {
  const pricing = { "gemini-3-pro-image": { perImageUsd: 0.139 } };
  assert.equal(
    estimateCost({ provider: "google", model: "gemini-3-pro-image", n: 1, pricing }),
    0.139,
  );
  assert.equal(
    estimateCost({ provider: "google", model: "gemini-3-pro-image", n: 2, pricing }),
    0.278,
  );
  // An unpriced model is UNKNOWN, not $0. $0 is a claim about money, and it was never true — it
  // entered the ledger weighing nothing and silently shrank every later budget check.
  assert.equal(estimateCost({ provider: "google", model: "unknown", n: 1, pricing }), null);
});

test("priceKnown: true for runcomfy and comfyui-local regardless of the pricing table", () => {
  assert.equal(priceKnown({ provider: "runcomfy", pricing: {} }), true);
  assert.equal(priceKnown({ provider: "comfyui-local", pricing: {} }), true);
});

test("priceKnown: openai gpt-image-2 with a priced size+quality is known", () => {
  assert.equal(
    priceKnown({
      provider: "openai",
      model: "gpt-image-2",
      size: "1024x1536",
      quality: "high",
      pricing,
    }),
    true,
  );
});

test("priceKnown: openai dall-e-3 (absent from the pricing table) is NOT known", () => {
  assert.equal(
    priceKnown({
      provider: "openai",
      model: "dall-e-3",
      size: "1024x1024",
      quality: "high",
      pricing,
    }),
    false,
  );
});

test("priceKnown: google model absent from the pricing table is NOT known", () => {
  assert.equal(priceKnown({ provider: "google", model: "some-new-model", pricing }), false);
});

test("priceKnown: google model present in the pricing table is known", () => {
  const p = { "gemini-3-pro-image": { perImageUsd: 0.139 } };
  assert.equal(priceKnown({ provider: "google", model: "gemini-3-pro-image", pricing: p }), true);
});

test("BLOCKER: an unpriceable spend is recorded UNKNOWN, never $0", () => {
  // The corruption: the override let the call through, estimateCost warned and returned 0, and the
  // successful generation was appended weighing nothing. The ledger then under-reported real money
  // and every later budget check was wrong by that amount — the override did not bypass the gate
  // once, it corrupted the running total permanently.
  const { estCostUsd, basis } = estimateCostDetailed({
    provider: "openai",
    model: "no-such-image-model",
    size: "1024x1024",
    quality: "high",
    pricing,
  });
  assert.equal(estCostUsd, null);
  assert.equal(basis, "unknown");
  const row = makeCostEntry(
    { provider: "openai", estCostUsd, costBasis: basis, outcome: "pass" },
    () => "T",
  );
  assert.equal(row.estCostUsd, null, "an unknown cost must not be written as 0");
  assert.equal(row.costBasis, "unknown");
  assert.equal(hasUnknownCost(row), true);
});

test("BLOCKER: a declared per-image cost makes an unpriced spend ordinary auditable data", () => {
  const { estCostUsd, basis } = estimateCostDetailed({
    provider: "openai",
    model: "no-such-image-model",
    size: "1024x1024",
    quality: "high",
    n: 3,
    pricing,
    declaredUnitCostUsd: 0.04,
  });
  assert.equal(Number(estCostUsd.toFixed(4)), 0.12); // per IMAGE, times n
  assert.equal(basis, "declared");
  // A real table price always wins over a declared one — the operator cannot talk the price down.
  const priced = estimateCostDetailed({
    provider: "openai",
    model: "gpt-image-2",
    size: "1024x1536",
    quality: "high",
    pricing,
    declaredUnitCostUsd: 0.0001,
  });
  assert.equal(priced.basis, "table");
  assert.equal(priced.estCostUsd, 0.165);
});

test("BLOCKER: overBudget FAILS CLOSED on a ledger containing an unpriceable spend", () => {
  const known = [{ provider: "openai", estCostUsd: 0.01, actualCostUsd: null }];
  assert.equal(overBudget(known, 10), false);
  // One unknown row makes the total a lower bound, so "under budget" can no longer be asserted.
  const withUnknown = [...known, { provider: "openai", estCostUsd: null, actualCostUsd: null }];
  assert.equal(overBudget(withUnknown, 10), true, "unknown must block, not count as free");
  // Recording what it actually cost clears it — the documented way back.
  const resolved = [...known, { provider: "openai", estCostUsd: null, actualCostUsd: 0.02 }];
  assert.equal(overBudget(resolved, 10), false);
  // A row that genuinely cost 0 (comfyui-local) is NOT unknown and must not block.
  assert.equal(overBudget([...known, { provider: "comfyui-local", estCostUsd: 0 }], 10), false);
});

test("summarizeCost reports the unknown count beside the total it could not include", () => {
  const s = summarizeCost([
    { provider: "openai", estCostUsd: 0.165, actualCostUsd: 0.165 },
    { provider: "openai", estCostUsd: null, actualCostUsd: null },
  ]);
  assert.equal(s.unknownCount, 1);
  assert.equal(Number(s.totalUsd.toFixed(3)), 0.165); // the total of what IS known
  assert.equal(s.count, 2);
});

test("mergePerImagePricing: measured wins per CELL, provisional fills the rest", () => {
  const merged = mergePerImagePricing(
    { m1: { "1024x1024": { high: 0.3 } } },
    { m1: { "1024x1024": { medium: 0.05, high: 0.211 } }, m2: { "1024x1024": { low: 0.006 } } },
  );
  // Per-cell, not per-model: measuring `high` must not silently bless `medium` as measured too.
  assert.equal(merged.m1["1024x1024"].high, 0.3);
  assert.equal(merged.m1["1024x1024"].medium, 0.05);
  assert.equal(merged.m2["1024x1024"].low, 0.006);
});

test("estimateCostDetailed: 2.5 prices come from OpenAI's calculator, basis 'table', own figures", () => {
  const pricing = buildConfig({}).costLedger.pricing;
  const measured = estimateCostDetailed({
    provider: "openai",
    model: "gpt-image-2",
    size: "1024x1536",
    quality: "high",
    pricing,
  });
  assert.equal(measured.basis, "table", "gpt-image-2's figures were measured");
  for (const model of ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"]) {
    const r = estimateCostDetailed({
      provider: "openai",
      model,
      size: "1024x1536",
      quality: "high",
      pricing,
    });
    // The calculator's own 2.5 figure (base 48 at high), not a copy of gpt-image-2's (base 96).
    assert.equal(r.estCostUsd, 0.04116, model);
    assert.equal(r.basis, "table", model);
  }
});

test("estimateCostDetailed: an unpriced tier (auto) is 'unknown', and 'declared' ONLY with a value", () => {
  const pricing = buildConfig({}).costLedger.pricing;
  const args = {
    provider: "openai",
    model: DEFAULT_OPENAI_IMAGE_MODEL,
    size: "1024x1024",
    quality: "auto",
    pricing,
  };
  const bare = estimateCostDetailed(args);
  assert.equal(bare.estCostUsd, null, "an unpriced tier is null, never 0");
  assert.equal(bare.basis, "unknown");
  const declared = estimateCostDetailed({ ...args, declaredUnitCostUsd: 0.4, n: 2 });
  assert.equal(declared.estCostUsd, 0.8);
  assert.equal(declared.basis, "declared");
});

test("summarizeCost reports the provisional count beside the total it is folded into", () => {
  const s = summarizeCost([
    { provider: "openai", estCostUsd: 0.165, actualCostUsd: 0.165 },
    { provider: "openai", estCostUsd: 0.165, actualCostUsd: null, costBasis: "provisional" },
  ]);
  assert.equal(s.provisionalCount, 1);
  assert.equal(s.unknownCount, 0); // a provisional row HAS a number; it is not an unknown row
  assert.equal(Number(s.totalUsd.toFixed(3)), 0.33);
});

test("estimateCostDetailed: openai with model UNDEFINED prices AND bases off the SAME fallback model", () => {
  // Fix-round-1 finding 1: the cell lookup and the basis lookup must fall back to the SAME model,
  // or a caller that omits `model` gets one model's price stamped with another model's basis.
  // The default is gpt-image-2.5-flare, so the omitted-model call prices AND bases off Flare, not
  // off the measured gpt-image-2 table.
  const pricing = buildConfig({}).costLedger.pricing;
  const explicit = estimateCostDetailed({
    provider: "openai",
    model: DEFAULT_OPENAI_IMAGE_MODEL,
    size: "1024x1536",
    quality: "high",
    pricing,
  });
  const implicit = estimateCostDetailed({
    provider: "openai",
    size: "1024x1536",
    quality: "high",
    pricing,
  });
  assert.equal(
    implicit.estCostUsd,
    explicit.estCostUsd,
    "the omitted-model call must price off the SAME cell as the explicit default-model call",
  );
  assert.equal(implicit.basis, explicit.basis);
  assert.equal(implicit.estCostUsd, 0.04116, "Flare's calculator figure, not gpt-image-2's 0.165");
});

test("estimateCostDetailed: a google spend's basis stays 'table' — never 'provisional'", () => {
  // Fix-round-1 finding 2: the google fix (provider !== "google") had no regression coverage —
  // nothing would catch its reintroduction. This pins it down directly.
  const pricing = buildConfig({}).costLedger.pricing;
  const r = estimateCostDetailed({
    provider: "google",
    model: "gemini-3-pro-image",
    pricing,
  });
  assert.ok(r.estCostUsd > 0);
  assert.equal(r.basis, "table", "google's flat perImageUsd price is measured, never provisional");
});

test("isProvisionalPriceCell: a hypothetical third provider's measured price is never provisional — registry membership, not a provider-name special case", () => {
  // Fix-round-1 finding 3: `provider !== "google"` is a name-based denylist that silently sweeps in
  // the NEXT provider added, whatever its pricing shape. isProvisionalPriceCell takes no `provider`
  // at all — it is correct by construction for a provider that does not exist yet: a model must be
  // POSITIVELY listed in PROVISIONAL_PRICING (jen-config.mjs) to ever report provisional.
  assert.equal(
    isProvisionalPriceCell("some-future-providers-model", "1024x1024", "high"),
    false,
    "a model nobody has added to PROVISIONAL_PRICING must never be labelled provisional",
  );
  // Official calculator cells and measured cells are never provisional.
  assert.equal(isProvisionalPriceCell("gpt-image-2.5-flare", "1024x1024", "high"), false);
  assert.equal(isProvisionalPriceCell("gpt-image-2", "1024x1024", "high"), false);
});

test("estimateCostDetailed: an explicit OpenAI model with NO provider still prices (legacy callers)", () => {
  // A shipped, callable signature: consumers pass a model and omit provider. Narrowing this to the
  // current default would return null for them, and one null row makes overBudget() fail closed on
  // every later approval — a silent freeze of an unrelated project's art budget.
  const pricing = buildConfig({}).costLedger.pricing;
  const legacy = estimateCostDetailed({
    model: "gpt-image-2",
    size: "1024x1536",
    quality: "high",
    pricing,
  });
  assert.equal(legacy.estCostUsd, 0.165);
  assert.equal(legacy.basis, "table");
  const current = estimateCostDetailed({
    model: DEFAULT_OPENAI_IMAGE_MODEL,
    size: "1024x1536",
    quality: "high",
    pricing,
  });
  assert.equal(current.estCostUsd, 0.04116);
  assert.equal(current.basis, "table");
});
