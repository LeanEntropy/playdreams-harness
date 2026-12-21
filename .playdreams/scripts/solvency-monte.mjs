// solvency-monte — the OPTIONAL seeded Monte-Carlo pass (extension E3) on the same verdict spine:
// N deterministic runs, each jittering ALL sensitivity parameters SIMULTANEOUSLY (uniform within
// their low/high bands, mulberry32-seeded), yielding a p5/p50/p95 distribution over blended LTV and
// a verdict distribution — the joint-variation complement to the one-at-a-time sensitivity pass,
// which stays the default and the contract. Same injection shape as sensitivityPass: run(model) ->
// {verdict, ltvUsd} comes from solvency-sim, so the dependency points one way (sim -> monte).
// Epistemics carry over verbatim: the distribution is modeled relative LTV under declared
// assumptions — the bands themselves are assumptions, so their spread is too.
import { DEFAULT_BANDS, round2, variantsFor } from "./solvency-report.mjs";

// Deterministic 32-bit PRNG (mulberry32): same seed -> same sequence, everywhere.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Linear-interpolation percentile over a SORTED ascending array (p in 0..1).
export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// The pass. Bands resolve exactly like the sensitivity pass (defaults <- model.sensitivity <-
// explicit bands); each run draws one uniform factor per parameter in [1-band, 1+band] and mutates
// a fresh clone via the shared variantsFor(model) set (winRate stays clamped at 1 inside them).
export function monteCarloPass(model, run, { runs = 100, seed = 1, bands } = {}) {
  const b = { ...DEFAULT_BANDS, ...(model.sensitivity ?? {}), ...bands };
  const variants = variantsFor(model);
  const rng = mulberry32(seed);
  const ltvs = [];
  const verdictCounts = {};
  for (let i = 0; i < runs; i++) {
    const variant = structuredClone(model);
    for (const [param, mutate] of Object.entries(variants))
      mutate(variant, 1 + (rng() * 2 - 1) * (b[param] ?? 0));
    const r = run(variant);
    ltvs.push(r.ltvUsd);
    verdictCounts[r.verdict] = (verdictCounts[r.verdict] ?? 0) + 1;
  }
  ltvs.sort((x, y) => x - y);
  // Report the band of exactly the parameters jittered (the 3 canonical + continueAcceptRate only
  // when a rider drain exists) — a rider-free model reports today's exact three-key bands object.
  const reportedBands = {};
  for (const p of Object.keys(variants)) reportedBands[p] = b[p];
  return {
    runs,
    seed,
    bands: reportedBands,
    ltvUsd: {
      p5: round2(percentile(ltvs, 0.05)),
      p50: round2(percentile(ltvs, 0.5)),
      p95: round2(percentile(ltvs, 0.95)),
    },
    verdictCounts,
    note: "seeded Monte-Carlo over the sensitivity bands (joint variation) — modeled relative LTV under declared assumptions",
  };
}
