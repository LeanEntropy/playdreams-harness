import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateCostUsd, tierOf } from "./run-cost.mjs";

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

test("fable is its own tier, priced at its own list rate (10/50), never as opus", () => {
  // claude.com pricing page, read 2026-09-05: Fable 5.1 = $10 in / $50 out per MTok;
  // Opus 5 = $5 / $25. Before this tier existed every fable dispatch was costed as opus.
  assert.equal(tierOf("claude-fable-5-1"), "fable");
  assert.equal(tierOf("fable"), "fable");
  assert.equal(tierOf("claude-opus-5"), "opus");
  assert.equal(estimateCostUsd({ model: "fable", inputTokens: 1e6, outputTokens: 1e6 }), 60);
  assert.equal(estimateCostUsd({ model: "opus", inputTokens: 1e6, outputTokens: 1e6 }), 30);
  assert.equal(estimateCostUsd({ model: "sonnet", inputTokens: 1e6, outputTokens: 1e6 }), 12);
  assert.equal(estimateCostUsd({ model: "haiku", inputTokens: 1e6, outputTokens: 1e6 }), 6);
});

test("estimateCostUsd falls back to a duration heuristic when tokens are absent", () => {
  const c = estimateCostUsd({ model: "opus", durationMs: 60_000 });
  assert.ok(c >= 0); // never NaN, never throws on unknown shape
  assert.ok(Number.isFinite(c));
});

test("unknown model does not throw; returns 0 and is caller-flaggable", () => {
  assert.equal(estimateCostUsd({ model: "mystery", inputTokens: 10 }), 0);
});

test("no tokens and no duration → 0 (never NaN)", () => {
  assert.equal(estimateCostUsd({ model: "sonnet" }), 0);
});
