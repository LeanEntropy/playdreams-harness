import assert from "node:assert/strict";
import { test } from "node:test";
import { provenanceSummary, sensitivityPass, survivalAt } from "./solvency-report.mjs";
import { simulateSegment, solvencyVerdict } from "./solvency-sim.mjs";

// -- fixture models: one per verdict ------------------------------------------------------------
const base = (over = {}) => ({
  version: 1,
  currencies: [{ id: "coins", kind: "soft", start: 200 }],
  faucets: [
    { id: "win-reward", currency: "coins", amount: 20, per: "level_complete" },
    { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
  ],
  drains: [],
  progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
  segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
  ...over,
});

// Solvent: income ~178/day vs an optional booster EV ~180/day — hovers, never starves, never inflates.
const solventModel = () =>
  base({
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
  });

// Starved: a non-optional entry fee (240/day) against ~146/day income — coins hit 0 and block.
const starvedModel = () =>
  base({
    faucets: [
      { id: "win-reward", currency: "coins", amount: 15, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
    ],
    drains: [
      { id: "entry-fee", currency: "coins", amount: 30, per: "level_attempt", optional: false },
    ],
  });

// Inflationary: massive faucets, token sink — end balance >> 20x the largest drain, trending up.
const inflationaryModel = () =>
  base({
    faucets: [
      { id: "win-reward", currency: "coins", amount: 100, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 200, per: "day" },
    ],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 10,
        per: "level_attempt",
        probability: 0.2,
        optional: true,
      },
    ],
  });

// Grind-wall: tier 2 is a 0.1-win-rate 10-minute slog — thousands of expected minutes to tier 3.
const grindWallModel = () =>
  base({
    drains: [{ id: "gate", currency: "coins", amount: 100, per: "tier_advance", optional: false }],
    progression: {
      unit: "level",
      tiers: [
        { upTo: 10, winRate: 0.8, minutesPerAttempt: 3 },
        { upTo: 30, winRate: 0.1, minutesPerAttempt: 10 },
        { upTo: 100, winRate: 0.5, minutesPerAttempt: 3 },
      ],
    },
    thresholds: { inflationMultiple: 50 },
  });

// Paywall: a 50-gem non-optional gate with zero gem faucets — f2p is permanently blocked; the
// whale converts (expected wait 1/propensity) and passes.
const paywallModel = () =>
  base({
    currencies: [
      { id: "coins", kind: "soft", start: 200 },
      { id: "gems", kind: "hard", start: 20 },
    ],
    drains: [
      // EV 240/day vs ~178/day income — the wallet runs dry within days, recording spend pressure.
      {
        id: "booster",
        currency: "coins",
        amount: 60,
        per: "level_attempt",
        probability: 0.5,
        optional: true,
      },
      { id: "gate", currency: "gems", amount: 50, per: "tier_advance", optional: false },
    ],
    progression: {
      unit: "level",
      tiers: [
        { upTo: 5, winRate: 0.8, minutesPerAttempt: 3 },
        { upTo: 50, winRate: 0.8, minutesPerAttempt: 3 },
      ],
    },
    segments: [
      { id: "f2p", share: 0.95, sessionsPerDay: 3, minutesPerSession: 8, iap: null },
      {
        id: "whale",
        share: 0.05,
        sessionsPerDay: 3,
        minutesPerSession: 8,
        iap: { packId: "mega", propensityPerDay: 0.15 },
      },
    ],
    monetization: {
      iapCatalog: [{ id: "mega", usd: 49.99, grants: [{ currency: "gems", amount: 300 }] }],
      ads: { interstitialPerSession: 1, ecpmUsd: 10, rewardedEcpmUsd: 18 },
    },
  });

// Near-boundary: solvent at base win-rate, starved at -15% — the sensitivity flip fixture.
const flipModel = () =>
  base({
    faucets: [
      { id: "win-reward", currency: "coins", amount: 33, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
    ],
    drains: [
      { id: "entry-fee", currency: "coins", amount: 30, per: "level_attempt", optional: false },
    ],
    thresholds: { inflationMultiple: 50 },
  });

// -- verdicts ------------------------------------------------------------------------------------
test("verdicts: each fixture lands its verdict", () => {
  assert.equal(solvencyVerdict(solventModel()).verdict, "solvent");
  assert.equal(solvencyVerdict(starvedModel()).verdict, "starved");
  assert.equal(solvencyVerdict(inflationaryModel()).verdict, "inflationary");
  assert.equal(solvencyVerdict(grindWallModel()).verdict, "grind-wall");
  const pw = solvencyVerdict(paywallModel());
  assert.equal(pw.verdict, "paywall");
  assert.ok(pw.findings.some((f) => f.verdict === "paywall" && f.segment === "f2p"));
  // The whale converts through the gate — no paywall finding for it.
  assert.ok(!pw.findings.some((f) => f.verdict === "paywall" && f.segment === "whale"));
  assert.ok(pw.perSegment.whale.spendUsd > 0);
});

test("findings carry segment, day, tier, and reason; all fired findings are reported", () => {
  const r = solvencyVerdict(starvedModel());
  const f = r.findings.find((x) => x.verdict === "starved");
  assert.equal(f.segment, "f2p");
  assert.ok(f.at.day >= 1 && f.at.tier >= 1);
  assert.match(f.reason, /coins at 0/);
});

test("determinism: two runs on the same model are deep-equal", () => {
  assert.deepEqual(solvencyVerdict(paywallModel()), solvencyVerdict(paywallModel()));
});

test("threshold knobs are advisory and tunable: raising them clears the verdict", () => {
  const s = starvedModel();
  s.thresholds = { starvedDays: 99, inflationMultiple: 50 };
  assert.equal(solvencyVerdict(s).verdict, "solvent");
  const g = grindWallModel();
  g.churn.grindWallMinutes = 1e6;
  assert.equal(solvencyVerdict(g).verdict, "solvent");
});

// -- sensitivity (the credibility layer) ---------------------------------------------------------
test("sensitivity: a near-boundary model flips at -15% win-rate and names the flip", () => {
  const r = solvencyVerdict(flipModel());
  assert.equal(r.verdict, "solvent");
  const wr = r.sensitivity.find((s) => s.param === "winRate");
  assert.equal(wr.verdictStable, false);
  assert.equal(wr.low.verdict, "starved");
  assert.ok(wr.flips.some((f) => /winRate -15% -> starved/.test(f)));
  assert.match(r.summary, /FLIPS/);
});

test("sensitivity: 2n+1 shape — three params, each with low/base/high", () => {
  const r = solvencyVerdict(solventModel());
  assert.deepEqual(
    r.sensitivity.map((s) => s.param),
    ["sessionsPerDay", "winRate", "propensityPerDay"],
  );
  for (const s of r.sensitivity) for (const k of ["low", "base", "high"]) assert.ok(s[k].verdict);
});

test("sensitivityPass never mutates the input model", () => {
  const m = solventModel();
  const before = structuredClone(m);
  sensitivityPass(m, () => ({ verdict: "solvent", ltvUsd: 0 }));
  assert.deepEqual(m, before);
});

// -- epistemics: wording is enforced, never 'forecast' -------------------------------------------
test("LTV/retention wording: strict labels present, 'forecast' never appears", () => {
  const r = solvencyVerdict(paywallModel());
  assert.ok(r.summary.includes("modeled relative LTV under declared assumptions"));
  assert.ok(r.summary.includes("assumption-modeled retention"));
  assert.equal(r.monetization.ltvNote, "modeled relative LTV under declared assumptions");
  assert.equal(r.assumptions.retentionLabel, "assumption-modeled retention");
  assert.ok(!/forecast/i.test(JSON.stringify(r)));
});

// -- monetization read + provenance --------------------------------------------------------------
test("monetization read: spend pressure, ad breaks, sessions-to-first-purchase, relative LTV", () => {
  const r = solvencyVerdict(paywallModel());
  assert.ok(r.monetization.spendPressure.length > 0, "booster skips should record spend pressure");
  assert.equal(r.monetization.sessionsToFirstPurchase.f2p, null);
  assert.ok(r.monetization.sessionsToFirstPurchase.whale > 0);
  assert.equal(r.monetization.ltvShape.whale, 1);
  assert.ok(r.monetization.ltvShape.f2p < 1);
  assert.ok(r.monetization.adBreaks.f2p.interstitialsPerDay > 0);
});

test("provenance summary counts sources and lists unlabeled fields", () => {
  const m = paywallModel();
  m.segments[0].sessionsPerDay = { value: 3, source: "genre-guide" };
  const p = provenanceSummary(m);
  assert.equal(p["genre-guide"], 1);
  assert.ok(p.assumption > 0);
  assert.ok(p.unlabeled.includes("segments.whale.sessionsPerDay"));
  assert.ok(!p.unlabeled.includes("segments.f2p.sessionsPerDay"));
  const r = solvencyVerdict(m);
  assert.deepEqual(r.provenance, p);
});

// -- mechanics ------------------------------------------------------------------------------------
test("simulateSegment: timelines run day0..horizon and day0 is the start balance", () => {
  const m = solventModel();
  const e = simulateSegment(m, m.segments[0]);
  assert.equal(e.wallets.coins.length, 31);
  assert.equal(e.wallets.coins[0], 200);
  assert.equal(e.progression.length, 31);
  assert.ok(e.progression[30] > e.progression[0]);
});

test("tier_advance faucets credit currency on a boundary crossing (and zero without one)", () => {
  const m = base({
    currencies: [{ id: "coins", kind: "soft", start: 0 }],
    faucets: [{ id: "rank-up-gold", currency: "coins", amount: 500, per: "tier_advance" }],
    progression: {
      unit: "level",
      tiers: [
        { upTo: 5, winRate: 1, minutesPerAttempt: 1 },
        { upTo: 100000, winRate: 1, minutesPerAttempt: 1 },
      ],
    },
  });
  // The single boundary (upTo 5) is crossed on day 1 — the rank-up faucet pays exactly once.
  const crossed = simulateSegment(m, m.segments[0]);
  assert.equal(crossed.wallets.coins[30], 500);

  // No boundary in reach (one tier, no crossings) — the same faucet contributes nothing.
  const noCross = base({
    currencies: [{ id: "coins", kind: "soft", start: 0 }],
    faucets: [{ id: "rank-up-gold", currency: "coins", amount: 500, per: "tier_advance" }],
    progression: { unit: "level", tiers: [{ upTo: 100000, winRate: 1, minutesPerAttempt: 1 }] },
  });
  const flat = simulateSegment(noCross, noCross.segments[0]);
  assert.equal(flat.wallets.coins[30], 0);
});

test("survivalAt interpolates the declared retention points exactly", () => {
  const b = { d1: 0.45, d7: 0.2, d30: 0.08 };
  assert.equal(survivalAt(b, 0), 1);
  assert.ok(Math.abs(survivalAt(b, 1) - 0.45) < 1e-9);
  assert.ok(Math.abs(survivalAt(b, 7) - 0.2) < 1e-9);
  assert.ok(Math.abs(survivalAt(b, 30) - 0.08) < 1e-9);
  assert.ok(survivalAt(b, 15) < 0.2 && survivalAt(b, 15) > 0.08);
});

test("friction days depress retention/LTV: starved model retains worse than solvent", () => {
  const s = solvencyVerdict(starvedModel()).perSegment.f2p;
  const ok = solvencyVerdict(solventModel()).perSegment.f2p;
  assert.ok(s.retention.d30 < ok.retention.d30);
  assert.ok(s.blockedDays > 0);
  assert.equal(ok.blockedDays, 0);
});

test("horizon override via opts", () => {
  const r = solvencyVerdict(solventModel(), { horizonDays: 7 });
  assert.equal(r.assumptions.horizonDays, 7);
  assert.equal(r.perSegment.f2p.wallets.coins.length, 8);
});
