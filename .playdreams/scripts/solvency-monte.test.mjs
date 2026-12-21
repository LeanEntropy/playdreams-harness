import assert from "node:assert/strict";
import { test } from "node:test";
import { monteCarloPass, mulberry32, percentile } from "./solvency-monte.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

// Minimal model (the solvency-sim fixture shape): solvent at base, tight enough that band jitter
// can push individual runs into findings.
const model = (over = {}) => ({
  version: 1,
  currencies: [{ id: "coins", kind: "soft", start: 200 }],
  faucets: [
    { id: "win-reward", currency: "coins", amount: 20, per: "level_complete" },
    { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
  ],
  drains: [
    {
      id: "booster",
      currency: "coins",
      amount: 45,
      per: "level_attempt",
      probability: 0.5,
      optional: true,
    },
  ],
  progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
  segments: [
    {
      id: "payer",
      share: 1,
      sessionsPerDay: 3,
      minutesPerSession: 8,
      iap: { packId: "starter", propensityPerDay: 0.05 },
    },
  ],
  monetization: {
    iapCatalog: [{ id: "starter", usd: 2.99, grants: [{ currency: "coins", amount: 300 }] }],
    ads: { interstitialPerSession: 1, ecpmUsd: 10, rewardedEcpmUsd: 18 },
  },
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
  ...over,
});

test("mulberry32: deterministic per seed, distinct across seeds, uniform in [0,1)", () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const c = mulberry32(43);
  const seqA = Array.from({ length: 8 }, a);
  const seqB = Array.from({ length: 8 }, b);
  const seqC = Array.from({ length: 8 }, c);
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of [...seqA, ...seqC]) assert.ok(v >= 0 && v < 1);
});

test("percentile: linear interpolation over a sorted array", () => {
  assert.equal(percentile([], 0.5), 0);
  assert.equal(percentile([7], 0.05), 7);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentile([1, 2, 3, 4, 5], 0), 1);
  assert.equal(percentile([1, 2, 3, 4, 5], 1), 5);
  assert.equal(percentile([10, 20], 0.5), 15);
});

test("monteCarloPass: N runs, joint jitter within the bands, input model never mutated", () => {
  const m = model();
  const before = structuredClone(m);
  const seen = [];
  const r = monteCarloPass(
    m,
    (variant) => {
      seen.push({
        sessions: variant.segments[0].sessionsPerDay,
        winRate: variant.progression.tiers[0].winRate,
        propensity: variant.segments[0].iap.propensityPerDay,
      });
      return { verdict: "solvent", ltvUsd: variant.segments[0].sessionsPerDay };
    },
    { runs: 50, seed: 7 },
  );
  assert.equal(r.runs, 50);
  assert.equal(seen.length, 50);
  assert.deepEqual(m, before, "input model untouched");
  // Every draw stays inside its band; the draws actually vary (joint, not one-at-a-time).
  for (const s of seen) {
    assert.ok(s.sessions >= 3 * 0.8 - 1e-9 && s.sessions <= 3 * 1.2 + 1e-9);
    assert.ok(s.winRate >= 0.8 * 0.85 - 1e-9 && s.winRate <= Math.min(1, 0.8 * 1.15) + 1e-9);
    assert.ok(s.propensity >= 0.05 * 0.7 - 1e-9 && s.propensity <= 0.05 * 1.3 + 1e-9);
  }
  assert.ok(new Set(seen.map((s) => s.sessions)).size > 40, "draws vary run to run");
  assert.deepEqual(r.verdictCounts, { solvent: 50 });
  assert.ok(r.ltvUsd.p5 <= r.ltvUsd.p50 && r.ltvUsd.p50 <= r.ltvUsd.p95);
});

test("monteCarloPass: deterministic per seed, different across seeds; band overrides respected", () => {
  const run = (variant) => ({ verdict: "solvent", ltvUsd: variant.segments[0].sessionsPerDay });
  const a = monteCarloPass(model(), run, { runs: 30, seed: 1 });
  const b = monteCarloPass(model(), run, { runs: 30, seed: 1 });
  const c = monteCarloPass(model(), run, { runs: 30, seed: 2 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.ltvUsd, c.ltvUsd);
  // A zero band pins the parameter: every run returns the base value.
  const pinned = monteCarloPass(model(), run, {
    runs: 10,
    seed: 3,
    bands: { sessionsPerDay: 0, winRate: 0, propensityPerDay: 0 },
  });
  assert.deepEqual(pinned.ltvUsd, { p5: 3, p50: 3, p95: 3 });
});

test("solvencyVerdict opts.runs: monteCarlo block present, deterministic, epistemics intact", () => {
  const r1 = solvencyVerdict(model(), { runs: 25, seed: 11 });
  const r2 = solvencyVerdict(model(), { runs: 25, seed: 11 });
  assert.deepEqual(r1.monteCarlo, r2.monteCarlo);
  assert.equal(r1.monteCarlo.runs, 25);
  assert.equal(r1.monteCarlo.seed, 11);
  assert.equal(
    Object.values(r1.monteCarlo.verdictCounts).reduce((a, x) => a + x, 0),
    25,
  );
  assert.ok(r1.monteCarlo.ltvUsd.p5 <= r1.monteCarlo.ltvUsd.p95);
  assert.match(r1.monteCarlo.note, /modeled relative LTV under declared assumptions/);
  assert.ok(!/forecast/i.test(JSON.stringify(r1)));
  // Off by default: no monteCarlo key without opts.runs.
  assert.ok(!("monteCarlo" in solvencyVerdict(model())));
});
