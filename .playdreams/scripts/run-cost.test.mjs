import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateCost, estimateCostUsd, priceFor, tierOf } from "./run-cost.mjs";

test("estimateCostUsd is deterministic from model + tokens", () => {
  const c = estimateCostUsd({ model: "sonnet", inputTokens: 1_000_000, outputTokens: 0 });
  assert.ok(c > 0);
  // deterministic: same inputs → same output
  assert.equal(c, estimateCostUsd({ model: "sonnet", inputTokens: 1_000_000, outputTokens: 0 }));
});

test("output tokens cost more than input for the same count", () => {
  const inOnly = estimateCostUsd({ model: "sonnet", inputTokens: 1_000_000, outputTokens: 0 });
  const outOnly = estimateCostUsd({ model: "sonnet", inputTokens: 0, outputTokens: 1_000_000 });
  assert.ok(outOnly > inOnly);
});

test("full model ids map to a tier (claude-opus-* → opus)", () => {
  assert.equal(
    estimateCostUsd({ model: "claude-opus-4-8", inputTokens: 1000, outputTokens: 1000 }),
    estimateCostUsd({ model: "opus", inputTokens: 1000, outputTokens: 1000 }),
  );
});

test("fable is its own tier, priced at its own list rate, never as opus", () => {
  // Before this tier existed every fable dispatch was costed as opus.
  assert.equal(tierOf("claude-fable-5-1"), "fable");
  assert.equal(tierOf("fable"), "fable");
  assert.equal(tierOf("claude-opus-5"), "opus");
});

test("prices are keyed by FAMILY at the current list rate (platform.claude.com pricing, read 2026-12-22)", () => {
  // Pinned on purpose: a price drift is a red test, not a silent mis-report.
  // Fable 5.2 $8/$40 · Opus 5.6 = Opus 5.5 $4/$20 · Sonnet 5.6 = Sonnet 5.5 $2/$10 ·
  // Haiku 5.5 $0.10/$0.50 (prompts up to 100K tokens).
  const both = (model) => estimateCostUsd({ model, inputTokens: 1e6, outputTokens: 1e6 });
  assert.equal(both("fable"), 48);
  assert.equal(both("opus"), 24);
  assert.equal(both("sonnet"), 12);
  assert.ok(Math.abs(both("haiku") - 0.6) < 1e-9, String(both("haiku")));
  assert.deepEqual(priceFor("opus"), { family: "opus", inUsdPerMtok: 4, outUsdPerMtok: 20 });
});

test("any version of a family is priced as the family (5.5, 5.6, a future 6.0)", () => {
  for (const [family, ids] of Object.entries({
    opus: ["claude-opus-5-5", "claude-opus-5-6", "claude-opus-6-0", "opus-5.6"],
    sonnet: ["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-sonnet-6-0"],
    haiku: ["claude-haiku-5-5", "claude-haiku-5-6"],
    fable: ["claude-fable-5-2", "claude-fable-5-3"],
  }))
    for (const id of ids) assert.deepEqual(priceFor(id), priceFor(family), id);
});

test("an unknown model is reported UNPRICED, never as free work", () => {
  for (const model of ["mystery", "inherit", "gpt-6.3-astra", undefined]) {
    assert.equal(priceFor(model), null, String(model));
    const e = estimateCost({ model, inputTokens: 10, outputTokens: 10 });
    assert.equal(e.priced, false, String(model));
    assert.equal(e.usd, null, String(model));
  }
  const ok = estimateCost({ model: "claude-sonnet-5-6", inputTokens: 1e6, outputTokens: 0 });
  assert.deepEqual(ok, { priced: true, family: "sonnet", usd: 2 });
});

test("estimateCostUsd falls back to a duration heuristic when tokens are absent", () => {
  const c = estimateCostUsd({ model: "opus", durationMs: 60_000 });
  assert.ok(c >= 0); // never NaN, never throws on unknown shape
  assert.ok(Number.isFinite(c));
});

test("estimateCostUsd keeps its number contract: an unknown model returns 0 (estimateCost flags it)", () => {
  assert.equal(estimateCostUsd({ model: "mystery", inputTokens: 10 }), 0);
});

test("no tokens and no duration → 0 (never NaN)", () => {
  assert.equal(estimateCostUsd({ model: "sonnet" }), 0);
});
