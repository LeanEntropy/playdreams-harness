import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amountAt,
  capLossOutput,
  clampCaps,
  continueSetup,
  dayFaucets,
  engagedRiders,
  resolveContinues,
  resolveDayIap,
  share01,
} from "./solvency-continue.mjs";
import { variantsFor } from "./solvency-report.mjs";
import { simulateSegment, solvencyVerdict } from "./solvency-sim.mjs";

// A single-tier moves model with a correctly-shaped continue-offer rider. Single tier => the tier
// (and its winRate/nearWinRate) is constant every day, so continue EV is hand-computable. Gems start
// high enough that continues are always affordable unless a fixture lowers it.
const movesSimModel = (over = {}) => ({
  version: 2,
  currencies: [
    { id: "coins", kind: "soft", start: 0 },
    { id: "gems", kind: "hard", start: 10000 },
  ],
  faucets: [{ id: "win-reward", currency: "coins", amount: 10, per: "level_complete" }],
  drains: [
    {
      id: "continue-moves",
      currency: "gems",
      amount: 9,
      per: "level_fail",
      probability: 0.5,
      optional: true,
      continueOffer: { winAfterContinue: 0.8, adShare: 0.4, movesForCurrency: 5, movesForAd: 3 },
    },
  ],
  progression: {
    unit: "level",
    levelModel: "moves",
    tiers: [{ upTo: 100000, winRate: 0.6, minutesPerAttempt: 4, nearWinRate: 0.4 }],
  },
  segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
  monetization: { ads: { rewardedEcpmUsd: 18 } },
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
  ...over,
});

// -- amountAt: tier-indexed schedule resolver ----------------------------------------------------
test("amountAt resolves a plain benchmark and a byTier schedule (last entry extends)", () => {
  assert.equal(amountAt(9, 0), 9);
  assert.equal(amountAt({ value: 9, source: "assumption" }, 2), 9);
  const sched = { byTier: [80, 50, 30] };
  assert.equal(amountAt(sched, 0), 80);
  assert.equal(amountAt(sched, 1), 50);
  assert.equal(amountAt(sched, 2), 30);
  assert.equal(amountAt(sched, 9), 30); // last entry extends
  assert.equal(amountAt({ byTier: [{ value: 80, source: "x" }] }, 4), 80); // benchmark entries
});

// -- share01: the [0,1] clamp -------------------------------------------------------------------
test("share01 clamps into [0,1] for numbers, benchmarks, and undefined (fail closed)", () => {
  assert.equal(share01(0.4), 0.4);
  assert.equal(share01(1.5), 1);
  assert.equal(share01(-0.2), 0);
  assert.equal(share01({ value: 0.6 }), 0.6);
  assert.equal(share01({ value: 2 }), 1);
  assert.equal(share01(undefined), 0);
});

// -- resolveContinues: t3 partial affordability --------------------------------------------------
test("t3: partial affordability debits exactly the wallet and logs the unmet remainder", () => {
  const wallets = { gems: 45 }; // covers 5 continues at price 9 — half of payTaken (10)
  const riders = [
    {
      id: "continue-moves",
      currency: "gems",
      amount: 9,
      probability: 1,
      optional: true,
      per: "level_fail",
      continueOffer: { winAfterContinue: 1, adShare: 0 },
    },
  ];
  const rc = resolveContinues({
    riders,
    wallets,
    fails: 10,
    tier: { nearWinRate: 1 },
    ti: 0,
    day: 3,
    segmentId: "f2p",
  });
  assert.equal(rc.offered, 10);
  assert.equal(rc.accepted, 10);
  assert.equal(rc.paid, 5); // min(payTaken 10, wallet 45 / price 9 = 5)
  assert.equal(rc.unmet, 5); // payTaken 10 - paid 5
  assert.equal(rc.converted, 5); // (paid 5 + ad 0) * winAfterContinue 1
  assert.equal(wallets.gems, 0); // debited EXACTLY the wallet (5 * 9 = 45)
  assert.equal(rc.rows.length, 1);
  assert.deepEqual(rc.rows[0], {
    day: 3,
    tier: 1,
    drain: "continue-moves",
    segment: "f2p",
    currency: "gems",
    unmet: 5,
  });
});

test("resolveContinues: a fully-afforded day logs no unmet row and never over-debits", () => {
  const wallets = { gems: 1000 };
  const riders = [
    {
      id: "c",
      currency: "gems",
      amount: 9,
      probability: 1,
      optional: true,
      per: "level_fail",
      continueOffer: { winAfterContinue: 0.8, adShare: 0 },
    },
  ];
  const rc = resolveContinues({
    riders,
    wallets,
    fails: 10,
    tier: { nearWinRate: 1 },
    ti: 0,
    day: 1,
    segmentId: "s",
  });
  assert.equal(rc.unmet, 0);
  assert.equal(rc.rows.length, 0);
  assert.equal(rc.paid, 10);
  assert.equal(wallets.gems, 1000 - 90); // 10 continues * 9
});

test("resolveContinues: price <= 0 degenerates to full pay with nothing to debit", () => {
  const wallets = { gems: 0 };
  const riders = [
    {
      id: "c",
      currency: "gems",
      amount: 0,
      probability: 1,
      optional: true,
      per: "level_fail",
      continueOffer: { winAfterContinue: 1, adShare: 0 },
    },
  ];
  const rc = resolveContinues({
    riders,
    wallets,
    fails: 4,
    tier: { nearWinRate: 1 },
    ti: 0,
    day: 1,
    segmentId: "s",
  });
  assert.equal(rc.paid, 4);
  assert.equal(rc.unmet, 0);
  assert.equal(wallets.gems, 0); // nothing debited
  assert.equal(rc.converted, 4);
});

// -- resolveContinues: t5 clamp half -------------------------------------------------------------
test("t5 (clamp): out-of-range shares clamp so converted <= accepted <= offered <= fails, no negative pay", () => {
  const wallets = { gems: 1e6 };
  const riders = [
    {
      id: "c",
      currency: "gems",
      amount: 9,
      probability: 2, // > 1
      optional: true,
      per: "level_fail",
      continueOffer: { winAfterContinue: 1.5, adShare: 1.5 }, // both > 1
    },
  ];
  const fails = 10;
  const rc = resolveContinues({
    riders,
    wallets,
    fails,
    tier: { nearWinRate: 1.5 },
    ti: 0,
    day: 1,
    segmentId: "s",
  });
  // Every share clamps to 1: offered = fails, accepted = fails, adTaken = accepted (adShare -> 1),
  // so payTaken = 0 (never negative), paid = 0, converted = accepted (winAfterContinue -> 1).
  assert.equal(rc.offered, fails);
  assert.equal(rc.accepted, fails);
  assert.equal(rc.adTaken, fails);
  assert.ok(rc.paid >= 0);
  assert.ok(rc.unmet >= 0);
  assert.ok(rc.converted <= rc.accepted && rc.accepted <= rc.offered && rc.offered <= fails);
  assert.equal(rc.converted, fails); // (0 + 10) * 1
});

// -- engagedRiders / continueSetup: the §1 fail-closed guard --------------------------------------
test("engagedRiders returns [] unless levelModel is moves AND the drain is an optional level_fail", () => {
  const m = movesSimModel();
  assert.equal(engagedRiders(m).length, 1);

  const undeclared = movesSimModel();
  delete undeclared.progression.levelModel;
  assert.deepEqual(engagedRiders(undeclared), []);

  const time = movesSimModel();
  time.progression.levelModel = "time";
  assert.deepEqual(engagedRiders(time), []);

  const nonOptional = movesSimModel();
  nonOptional.drains[0].optional = false;
  assert.deepEqual(engagedRiders(nonOptional), []);

  const wrongPer = movesSimModel();
  wrongPer.drains[0].per = "level_attempt";
  assert.deepEqual(engagedRiders(wrongPer), []);
});

test("continueSetup arms the pressure funnel only when the wired pack grants a continue currency", () => {
  const m = movesSimModel();
  const gemPack = { id: "p", usd: 10, grants: [{ currency: "gems", amount: 12 }] };
  const coinPack = { id: "q", usd: 10, grants: [{ currency: "coins", amount: 12 }] };
  assert.equal(continueSetup(m, gemPack).pressurePackArms, true);
  assert.equal(continueSetup(m, coinPack).pressurePackArms, false); // buying coins never relieves a gem continue
  assert.equal(continueSetup(m, null).pressurePackArms, false);
});

// -- applicability regression: fail-closed is bit-for-bit inert -----------------------------------
test("applicability regression: a rider with levelModel removed reproduces the no-rider output bit-for-bit", () => {
  const undeclared = movesSimModel();
  delete undeclared.progression.levelModel; // rider drain present but the guard fails -> inert
  const baseline = movesSimModel();
  delete baseline.progression.levelModel;
  baseline.drains = []; // the rider drain removed entirely

  const eU = simulateSegment(undeclared, undeclared.segments[0]);
  const eB = simulateSegment(baseline, baseline.segments[0]);
  assert.deepEqual(eU, eB); // contributes NOTHING anywhere — fail closed
  assert.equal(eU.continues, undefined); // no `continues` block attached when the machinery is off
});

test("a mis-shaped rider (non-optional drain) is equally inert — nothing anywhere", () => {
  const misshaped = movesSimModel();
  misshaped.drains[0].optional = false; // rider ignored by the engage guard
  const baseline = movesSimModel();
  baseline.drains = [];
  const eM = simulateSegment(misshaped, misshaped.segments[0]);
  const eB = simulateSegment(baseline, baseline.segments[0]);
  // The gem wallet (the rider's currency) is never touched, and no continues block appears.
  assert.deepEqual(eM.wallets.gems, eB.wallets.gems);
  assert.equal(eM.continues, undefined);
});

// -- t6 sim half: converted completions do NOT retro-credit level_complete ------------------------
test("t6 (sim): converted continues advance progression but a level_complete faucet bills raw completes", () => {
  // 24 min/day, mpa 4 -> 6 attempts; winRate 0.6 -> completes 3.6, fails 2.4. nearWin 0.4, acceptRate
  // 0.5, adShare 0.4, winAfterContinue 0.8. Gems huge so continues always afford.
  const m = movesSimModel();
  const e = simulateSegment(m, m.segments[0]);
  // coins fed ONLY by the level_complete faucet (amount 10). Raw completes 3.6/day * 10 * 30 = 1080.
  assert.ok(Math.abs(e.wallets.coins[30] - 1080) < 1e-6);
  // Progression advances by completes + converted (0.384/day) = 3.984/day * 30 = 119.52 (> 108).
  assert.ok(Math.abs(e.progression[30] - 119.52) < 1e-6);
  assert.ok(e.continues.convertedPerDay > 0);
  assert.ok(Math.abs(e.continues.convertedPerDay - 0.38) < 0.01);
});

// -- perSegment.continues shape ------------------------------------------------------------------
test("perSegment.continues carries the horizon-averaged offered/paid/ad/unmet/converted + firstPressureDay", () => {
  const m = movesSimModel();
  const e = simulateSegment(m, m.segments[0]);
  assert.deepEqual(Object.keys(e.continues).sort(), [
    "adPerDay",
    "convertedPerDay",
    "firstPressureDay",
    "offeredPerDay",
    "paidPerDay",
    "unmetPerDay",
  ]);
  assert.ok(e.continues.offeredPerDay > 0);
  assert.ok(e.continues.adPerDay > 0); // adShare 0.4 -> rewarded impressions
  assert.equal(e.continues.firstPressureDay, null); // gems never run dry in this fixture
});

// -- t4: single IAP path per day — a pressure conversion REPLACES the ambient buy -----------------
const pressureModel = (over = {}) => ({
  version: 2,
  currencies: [
    { id: "coins", kind: "soft", start: 0 },
    { id: "gems", kind: "hard", start: 10 }, // low -> continues go unaffordable fast
  ],
  faucets: [{ id: "win-reward", currency: "coins", amount: 10, per: "level_complete" }],
  drains: [
    {
      id: "continue-moves",
      currency: "gems",
      amount: 9,
      per: "level_fail",
      probability: 1,
      optional: true,
      continueOffer: { winAfterContinue: 0.8, adShare: 0 },
    },
  ],
  progression: {
    unit: "level",
    levelModel: "moves",
    tiers: [{ upTo: 100000, winRate: 0.6, minutesPerAttempt: 4, nearWinRate: 1 }],
  },
  segments: [
    {
      id: "whale",
      share: 1,
      sessionsPerDay: 3,
      minutesPerSession: 8,
      iap: { packId: "gem-pack", propensityPerDay: 0.5 },
    },
  ],
  monetization: {
    iapCatalog: [{ id: "gem-pack", usd: 10, grants: [{ currency: "gems", amount: 12 }] }],
  },
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
  ...over,
});

test("t4: a pressure-conversion day spends exactly pack.usd (ambient suppressed, never double-buys)", () => {
  const m = pressureModel();
  const e = simulateSegment(m, m.segments[0]);
  // Day 1 (pressureRun 1 < threshold 2): ambient only -> propensity 0.5 * usd 10 = 5.
  assert.ok(Math.abs(e.spendTimeline[1] - e.spendTimeline[0] - 5) < 1e-9);
  // Day 2 (pressureRun hits 2): a full pack lands and REPLACES the ambient buy -> exactly usd 10,
  // NOT 15 (pack + ambient). This is the non-double-count guarantee.
  assert.ok(Math.abs(e.spendTimeline[2] - e.spendTimeline[1] - 10) < 1e-9);
  assert.equal(e.continues.firstPressureDay, 1);
});

test("t4b: an iap:null segment accumulates continue-pressure rows and never converts (the F2P read)", () => {
  const m = pressureModel({
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
  });
  const e = simulateSegment(m, m.segments[0]);
  assert.equal(e.spendUsd, 0); // no wiring -> no conversion
  assert.ok(e.spendPressure.some((r) => r.drain === "continue-moves" && r.unmet > 0));
  assert.ok(e.continues.unmetPerDay > 0);
  assert.ok(e.continues.firstPressureDay >= 1);
});

test("a pack that does NOT grant the continue currency never fires the pressure funnel (ambient only)", () => {
  const m = pressureModel({
    monetization: {
      iapCatalog: [{ id: "gem-pack", usd: 10, grants: [{ currency: "coins", amount: 500 }] }],
    },
  });
  const e = simulateSegment(m, m.segments[0]);
  // Every day is ambient EV only -> a flat 5/day, never a 10 pack-day jump.
  for (let d = 1; d <= 5; d++)
    assert.ok(Math.abs(e.spendTimeline[d] - e.spendTimeline[d - 1] - 5) < 1e-9);
});

// -- resolveDayIap: gate conversion still takes precedence and pauses the pressure counter ---------
test("resolveDayIap: gate-blocked days convert on the gate path and leave the pressure counter paused", () => {
  const pack = { id: "p", usd: 10, grants: [{ currency: "gems", amount: 12 }] };
  const wallets = {};
  const runs = { blockedGateRun: 1, pressureRun: 1 };
  const usd = resolveDayIap({
    pack,
    propensity: 0.5,
    gateBlockedToday: true,
    pressurePackArms: true,
    unmetToday: true,
    wallets,
    runs,
  });
  assert.equal(usd, 10); // blockedGateRun 1 -> 2 >= threshold 2 -> gate conversion
  assert.equal(runs.blockedGateRun, 0);
  assert.equal(runs.pressureRun, 1); // paused, untouched
});

// -- variantsFor: the fourth variant appears only with a rider ------------------------------------
test("variantsFor adds continueAcceptRate ONLY when a rider drain exists, and scales+clamps probability", () => {
  const noRider = pressureModel();
  noRider.drains = [];
  assert.deepEqual(Object.keys(variantsFor(noRider)), [
    "sessionsPerDay",
    "winRate",
    "propensityPerDay",
  ]);

  const withRider = movesSimModel();
  assert.deepEqual(Object.keys(variantsFor(withRider)), [
    "sessionsPerDay",
    "winRate",
    "propensityPerDay",
    "continueAcceptRate",
  ]);
  const m = movesSimModel();
  m.drains[0].probability = 0.5;
  variantsFor(m).continueAcceptRate(m, 3); // 0.5 * 3 = 1.5 -> clamp 1
  assert.equal(m.drains[0].probability, 1);
});

test("sensitivity gains a continueAcceptRate row for a rider model (and none without)", () => {
  const withRider = solvencyVerdict(movesSimModel());
  assert.ok(withRider.sensitivity.some((s) => s.param === "continueAcceptRate"));
  assert.ok(withRider.monetization.continueRead);
  assert.ok("f2p" in withRider.monetization.continueRead);

  const noRider = movesSimModel();
  noRider.drains = [];
  const r = solvencyVerdict(noRider);
  assert.equal(r.sensitivity.length, 3);
  assert.ok(!("continueRead" in r.monetization));
});

// == M2b: byTier / currency.max clamp / onFail consumption ========================================

// -- byTier faucet amount resolves per tier via dayFaucets ----------------------------------------
test("M2b: dayFaucets resolves a byTier faucet amount by the current tier index (last extends)", () => {
  const model = {
    currencies: [{ id: "coins", kind: "soft", start: 0 }],
    faucets: [
      { id: "win", currency: "coins", amount: { byTier: [80, 50, 30] }, per: "level_complete" },
    ],
  };
  const at = (ti) => {
    const w = {};
    dayFaucets(model, { id: "s" }, { level_complete: 2 }, ti, w, {}, {});
    return w.coins;
  };
  assert.equal(at(0), 160); // 80 * 2
  assert.equal(at(1), 100); // 50 * 2
  assert.equal(at(2), 60); //  30 * 2
  assert.equal(at(9), 60); //  last entry extends
});

// -- byTier drain amount steps per tier across a crossing (segment integration) -------------------
test("M2b: a byTier drain amount debits the current tier's price as position crosses tiers", () => {
  // 1 attempt/day at winRate 1 -> position advances exactly 1/day; boundary at 2, so ti flips to 1
  // on day 3. The `tax` byTier price [10, 100] must debit 10 in tier 0 and 100 in tier 1.
  const model = {
    version: 2,
    currencies: [{ id: "coins", kind: "soft", start: 1000 }],
    faucets: [],
    drains: [
      { id: "tax", currency: "coins", amount: { byTier: [10, 100] }, per: "day", optional: true },
    ],
    progression: {
      tiers: [
        { upTo: 2, winRate: 1, minutesPerAttempt: 1 },
        { upTo: 100000, winRate: 1, minutesPerAttempt: 1 },
      ],
    },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 1, minutesPerSession: 1, iap: null }],
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 4,
  };
  const e = simulateSegment(model, model.segments[0]);
  assert.deepEqual(e.wallets.coins, [1000, 990, 980, 880, 780]); // 10,10 (tier0) then 100,100 (tier1)
});

// -- currency.max clamp: clampCaps + capLossOutput unit + segment integration ----------------------
test("M2b: clampCaps clamps a capped wallet to its tier max and banks the discarded surplus", () => {
  const model = {
    currencies: [
      { id: "lives", kind: "soft", start: 0, max: { byTier: [5, 10] } },
      { id: "coins", kind: "soft", start: 0 }, // uncapped
    ],
  };
  const capLoss = {};
  const w0 = { lives: 8, coins: 999 };
  clampCaps(model, w0, 0, capLoss);
  assert.equal(w0.lives, 5); // clamped to byTier[0]
  assert.equal(w0.coins, 999); // uncapped currency untouched
  assert.equal(capLoss.lives, 3); // 8 - 5 discarded

  const w1 = { lives: 8 };
  clampCaps(model, w1, 1, capLoss); // tier-1 cap 10, 8 < 10 -> no clamp
  assert.equal(w1.lives, 8);
  assert.equal(capLoss.lives, 3); // unchanged
});

test("M2b: capLossOutput reports horizon-averaged waste, only for capped currencies", () => {
  const model = { currencies: [{ id: "lives", max: 5 }, { id: "coins" }] };
  assert.deepEqual(capLossOutput(model, { lives: 30 }, 30), { capLossPerDay: { lives: 1 } });
  assert.deepEqual(capLossOutput(model, {}, 30), { capLossPerDay: { lives: 0 } }); // never bound -> 0
  assert.deepEqual(capLossOutput({ currencies: [{ id: "coins" }] }, {}, 30), {}); // no cap -> {}
});

test("M2b: the cap clamp discards overflow faucet income and reports it as capLossPerDay", () => {
  const model = {
    version: 2,
    currencies: [{ id: "lives", kind: "soft", start: 0, max: 5 }],
    faucets: [{ id: "regen", currency: "lives", amount: 3, per: "day" }], // +3/day, ceiling 5
    drains: [],
    progression: { tiers: [{ upTo: 100000, winRate: 1, minutesPerAttempt: 1 }] },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 1, minutesPerSession: 1, iap: null }],
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 4,
  };
  const e = simulateSegment(model, model.segments[0]);
  // 0->3 (ok), 3->6 clamp 5 (waste 1), 5->8 clamp 5 (waste 3), 5->8 clamp 5 (waste 3).
  assert.deepEqual(e.wallets.lives, [0, 3, 5, 5, 5]);
  assert.equal(e.capLossPerDay.lives, 1.75); // (1 + 3 + 3) / 4
  // a cap-free model attaches no capLossPerDay (byte-identical to today).
  assert.equal(
    simulateSegment(movesSimModel(), movesSimModel().segments[0]).capLossPerDay,
    undefined,
  );
});

// -- onFail: the fail-burn bills fails - converted, never double-billing converted fails -----------
const onFailModel = (over = {}) => ({
  version: 2,
  currencies: [
    { id: "lives", kind: "soft", start: 1000 },
    { id: "gems", kind: "hard", start: 1e6 }, // continues always afford
  ],
  faucets: [],
  drains: [
    {
      id: "continue-moves",
      currency: "gems",
      amount: 9,
      per: "level_fail",
      probability: 1,
      optional: true,
      continueOffer: { winAfterContinue: 0.5, adShare: 0 },
    },
    {
      id: "life-burn",
      currency: "lives",
      amount: 1,
      per: "level_attempt",
      optional: true,
      onFail: true,
    },
  ],
  progression: {
    unit: "level",
    levelModel: "moves",
    tiers: [{ upTo: 100000, winRate: 0.5, minutesPerAttempt: 1, nearWinRate: 1 }],
  },
  segments: [{ id: "f2p", share: 1, sessionsPerDay: 1, minutesPerSession: 4, iap: null }],
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 1,
  ...over,
});

test("M2b (onFail): the fail-burn bills fails - converted, never double-billing converted fails", () => {
  // 4 attempts, winRate .5 -> fails 2. nearWin 1, accept 1 -> accepted 2, winAfterContinue .5 ->
  // converted 1. life-burn bills max(0, fails 2 - converted 1) = 1 -> lives 1000 - 1 = 999.
  const m = onFailModel();
  const e = simulateSegment(m, m.segments[0]);
  assert.ok(Math.abs(e.continues.convertedPerDay - 1) < 1e-9);
  assert.equal(e.wallets.lives[1], 999);

  // With no continue conversion (levelModel removed), the burn bills ALL fails (2) -> lives 998.
  const noConvert = onFailModel();
  delete noConvert.progression.levelModel;
  const e2 = simulateSegment(noConvert, noConvert.segments[0]);
  assert.equal(e2.wallets.lives[1], 998);
});

// -- pack-grant byTier resolution through resolveDayIap (shared credit -> all three IAP paths) -----
test("M2b: resolveDayIap credits a byTier pack grant at the current tier; benchmark grants no longer NaN", () => {
  const pack = { id: "p", usd: 10, grants: [{ currency: "gems", amount: { byTier: [100, 500] } }] };
  // Ambient path (no gate, no pressure): credit(propensity) at tier 1 -> 0.5 * 500 = 250.
  const w = {};
  const runs = { blockedGateRun: 0, pressureRun: 0 };
  const usd = resolveDayIap({
    pack,
    propensity: 0.5,
    ti: 1,
    gateBlockedToday: false,
    pressurePackArms: false,
    unmetToday: false,
    wallets: w,
    runs,
  });
  assert.equal(usd, 5); // 0.5 * 10
  assert.equal(w.gems, 250);

  // Gate-conversion path: credit(1) at tier 0 -> 100.
  const w2 = {};
  const runs2 = { blockedGateRun: 0, pressureRun: 0 };
  resolveDayIap({
    pack,
    propensity: 1,
    ti: 0,
    gateBlockedToday: true,
    pressurePackArms: false,
    unmetToday: false,
    wallets: w2,
    runs: runs2,
  });
  assert.equal(w2.gems, 100);

  // A benchmark-object grant used to credit NaN (raw g.amount); now routes through val -> 300.
  const w3 = {};
  resolveDayIap({
    pack: {
      id: "q",
      usd: 5,
      grants: [{ currency: "gems", amount: { value: 300, source: "direct" } }],
    },
    propensity: 1,
    ti: 0,
    gateBlockedToday: false,
    pressurePackArms: false,
    unmetToday: false,
    wallets: w3,
    runs: { blockedGateRun: 0, pressureRun: 0 },
  });
  assert.equal(w3.gems, 300);
});
