import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { benchmarkEntries, ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";

const schema = JSON.parse(readFileSync(ECONOMY_SCHEMA, "utf8"));
const v = (m) => validateEconomyModel(m, schema);

// The four continue-offer warning phrases (§1 gating table). A model fires each on its trigger and
// stays silent otherwise — asserted by substring so wording can shift without breaking the suite.
const W = {
  riderIgnored: "rider ignored by the sim",
  neverFires: "offer never fires",
  deadField: "dead field",
  earnsZero: "earn $0",
};
const hasW = (r, phrase) => r.warnings.some((w) => w.includes(phrase));
const anyContinueWarning = (r) => Object.values(W).some((p) => hasW(r, p));

// A minimal valid v2 model carrying NONE of the v3 monetization fields — the applicability baseline.
function base() {
  return {
    version: 2,
    currencies: [
      { id: "coins", kind: "soft", start: 200 },
      { id: "gems", kind: "hard", start: 20 },
    ],
    faucets: [{ id: "win-reward", currency: "coins", amount: 50, per: "level_complete" }],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 80,
        per: "level_attempt",
        probability: 0.35,
        optional: true,
      },
    ],
    progression: { unit: "level", tiers: [{ upTo: 100, winRate: 0.8, minutesPerAttempt: 3 }] },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
    horizonDays: 30,
  };
}

// A correctly-wired moves model: levelModel moves + a spike tier with nearWinRate + a continue-offer
// rider drain + a rewarded eCPM for the ad branch. This is the "all four warnings silent" fixture.
function movesModel() {
  const m = base();
  m.progression.levelModel = "moves";
  m.progression.tiers = [
    { upTo: 20, winRate: 0.8, minutesPerAttempt: 3 },
    {
      upTo: 100,
      winRate: { value: 0.6, source: "genre-guide" },
      minutesPerAttempt: 4,
      nearWinRate: { value: 0.4, source: "genre-guide" },
    },
  ];
  m.drains.push({
    id: "continue-moves",
    currency: "gems",
    amount: 9,
    per: "level_fail",
    probability: 0.5,
    optional: true,
    continueOffer: {
      winAfterContinue: { value: 0.8, source: "assumption" },
      adShare: { value: 0.4, source: "assumption" },
      movesForCurrency: 5,
      movesForAd: 3,
    },
  });
  m.monetization = { ads: { rewardedEcpmUsd: { value: 18, source: "genre-guide" } } };
  return m;
}

// --- new schema fields: present validates, absent is optional -----------------------------------
test("the applicability baseline (none of the v3 fields) validates clean and fires no continue warnings", () => {
  const r = v(base());
  assert.deepEqual(r.errors, []);
  assert.equal(anyContinueWarning(r), false);
});

test("a fully-wired moves model validates clean and fires none of the four continue warnings", () => {
  const r = v(movesModel());
  assert.deepEqual(r.errors, []);
  assert.equal(anyContinueWarning(r), false);
});

test("progression.levelModel accepts the enum and rejects anything else", () => {
  for (const lm of ["moves", "time", "objective", "endless"]) {
    const m = base();
    m.progression.levelModel = lm;
    assert.deepEqual(v(m).errors, []);
  }
  const bad = base();
  bad.progression.levelModel = "puzzle";
  assert.equal(v(bad).ok, false);
});

test("monetization.channel accepts the enum and rejects anything else", () => {
  const ok = base();
  ok.monetization = { channel: "iap-first", ads: { rewardedEcpmUsd: 18 } };
  assert.deepEqual(v(ok).errors, []);

  const bad = base();
  bad.monetization = { channel: "iap" };
  assert.equal(v(bad).ok, false);
});

test("tier.nearWinRate accepts a bare number or a labeled benchmark; it is optional", () => {
  const bare = base();
  bare.progression.tiers[0].nearWinRate = 0.35;
  assert.deepEqual(v(bare).errors, []);

  const labeled = base();
  labeled.progression.tiers[0].nearWinRate = { value: 0.6, source: "genre-guide" };
  assert.deepEqual(v(labeled).errors, []);
  // absent (base) already validates — proven by the baseline test.
});

test("drain.continueOffer requires winAfterContinue, forbids unknown props, and is optional", () => {
  const minimal = base();
  minimal.drains[0].continueOffer = { winAfterContinue: { value: 0.8, source: "assumption" } };
  assert.deepEqual(v(minimal).errors, []);

  const missing = base();
  missing.drains[0].continueOffer = { adShare: 0.4 };
  assert.ok(v(missing).errors.some((e) => e.includes('missing required "winAfterContinue"')));

  const extra = base();
  extra.drains[0].continueOffer = { winAfterContinue: 0.8, bogus: 1 };
  assert.ok(v(extra).errors.some((e) => e.includes('unexpected property "bogus"')));
});

test("continueOffer move counts are integers; a fractional or string count is a schema error", () => {
  const frac = base();
  frac.drains[0].continueOffer = { winAfterContinue: 0.8, movesForCurrency: 2.5 };
  assert.equal(v(frac).ok, false);

  const str = base();
  str.drains[0].continueOffer = { winAfterContinue: 0.8, movesForAd: "3" };
  assert.equal(v(str).ok, false);
});

// --- benchmarkEntries walk ---------------------------------------------------------------------
test("benchmarkEntries walks nearWinRate + the rider shares, excluding the metadata move counts", () => {
  const paths = benchmarkEntries(movesModel()).map((e) => e.path);
  assert.ok(paths.includes("progression.tiers[1].nearWinRate"));
  assert.ok(paths.includes("drains.continue-moves.continueOffer.winAfterContinue"));
  assert.ok(paths.includes("drains.continue-moves.continueOffer.adShare"));
  // The move counts are display metadata (integers) — never provenance-walked.
  assert.ok(!paths.some((p) => p.includes("movesForCurrency") || p.includes("movesForAd")));
});

test("a bare-number nearWinRate / rider share is flagged as unlabeled provenance", () => {
  const m = movesModel();
  m.progression.tiers[1].nearWinRate = 0.4; // bare number
  m.drains[1].continueOffer.winAfterContinue = 0.8; // bare number
  const r = v(m);
  assert.ok(
    r.warnings.some(
      (w) => w.includes("progression.tiers[1].nearWinRate") && w.includes("unlabeled"),
    ),
  );
  assert.ok(
    r.warnings.some(
      (w) =>
        w.includes("drains.continue-moves.continueOffer.winAfterContinue") &&
        w.includes("unlabeled"),
    ),
  );
});

// --- the four continue-offer warnings ----------------------------------------------------------
test("warning 1: a rider on a non-moves (or undeclared) level model warns 'rider ignored by the sim'", () => {
  const time = movesModel();
  time.progression.levelModel = "time";
  const r1 = v(time);
  assert.ok(hasW(r1, W.riderIgnored));
  assert.ok(r1.warnings.some((w) => w.includes('"time"')));
  // Only this warning fires — the tier + rider + eCPM are otherwise correctly wired.
  assert.ok(!hasW(r1, W.neverFires) && !hasW(r1, W.deadField) && !hasW(r1, W.earnsZero));

  const undeclared = movesModel();
  delete undeclared.progression.levelModel;
  const r2 = v(undeclared);
  assert.ok(hasW(r2, W.riderIgnored));
  assert.ok(r2.warnings.some((w) => w.includes("undeclared")));
});

test("warning 2: a rider with no nearWinRate tier warns 'offer never fires'", () => {
  const m = movesModel();
  delete m.progression.tiers[1].nearWinRate;
  const r = v(m);
  assert.ok(hasW(r, W.neverFires));
  assert.ok(!hasW(r, W.riderIgnored) && !hasW(r, W.deadField) && !hasW(r, W.earnsZero));
});

test("warning 3: a nearWinRate tier with no rider drain warns 'dead field'", () => {
  const m = movesModel();
  m.drains.pop(); // drop the continue-moves rider drain, keep the nearWinRate tier
  const r = v(m);
  assert.ok(hasW(r, W.deadField));
  assert.ok(!hasW(r, W.riderIgnored) && !hasW(r, W.neverFires) && !hasW(r, W.earnsZero));
});

test("warning 4: adShare > 0 with no rewardedEcpmUsd warns the impressions 'earn $0'", () => {
  const m = movesModel();
  delete m.monetization.ads.rewardedEcpmUsd;
  const r = v(m);
  assert.ok(hasW(r, W.earnsZero));
  assert.ok(!hasW(r, W.riderIgnored) && !hasW(r, W.neverFires) && !hasW(r, W.deadField));

  // adShare absent (or 0) never triggers warning 4, even with no rewardedEcpmUsd.
  const noAd = movesModel();
  delete noAd.monetization.ads.rewardedEcpmUsd;
  delete noAd.drains[1].continueOffer.adShare;
  assert.ok(!hasW(v(noAd), W.earnsZero));
});

// --- M1b: share-range ERRORS (t5, validator half) ----------------------------------------------
// nearWinRate / winAfterContinue / adShare are fractions — an out-of-range value is a hard error.
const RANGE = "outside [0,1]";

test("M1b: an in-range share fires no range error (the wired moves model is clean)", () => {
  const r = v(movesModel());
  assert.deepEqual(r.errors, []);
  assert.ok(!r.errors.some((e) => e.includes(RANGE)));
});

test("M1b: adShare > 1 is a validator ERROR naming the field and the range", () => {
  const m = movesModel();
  m.drains[1].continueOffer.adShare = 1.5;
  const r = v(m);
  assert.equal(r.ok, false);
  assert.ok(
    r.errors.some(
      (e) => e.includes("drains.continue-moves.continueOffer.adShare") && e.includes(RANGE),
    ),
  );
});

test("M1b: winAfterContinue outside [0,1] (labeled or bare) is a validator ERROR", () => {
  const over = movesModel();
  over.drains[1].continueOffer.winAfterContinue = { value: 1.2, source: "assumption" };
  assert.ok(v(over).errors.some((e) => e.includes("winAfterContinue") && e.includes(RANGE)));

  const neg = movesModel();
  neg.drains[1].continueOffer.winAfterContinue = -0.1; // bare number
  assert.ok(v(neg).errors.some((e) => e.includes("winAfterContinue") && e.includes(RANGE)));
});

test("M1b: a nearWinRate outside [0,1] is a validator ERROR (independent of any rider)", () => {
  const m = base();
  m.progression.tiers[0].nearWinRate = 1.4;
  const r = v(m);
  assert.equal(r.ok, false);
  assert.ok(
    r.errors.some((e) => e.includes("progression.tiers[0].nearWinRate") && e.includes(RANGE)),
  );
});

// --- M1b: rider-shape warning ------------------------------------------------------------------
const SHAPE = "engages only on an optional level_fail drain";

test("M1b: a correctly-shaped rider (optional level_fail) fires no shape warning", () => {
  assert.ok(!hasW(v(movesModel()), SHAPE));
});

test("M1b: a rider on a non-optional drain warns the shape (and is otherwise ignored by the sim)", () => {
  const m = movesModel();
  m.drains[1].optional = false;
  assert.ok(hasW(v(m), SHAPE));
});

test("M1b: a rider on a non-level_fail drain (per level_attempt) warns the shape", () => {
  const m = movesModel();
  m.drains[1].per = "level_attempt";
  assert.ok(hasW(v(m), SHAPE));
});

// --- M1b: no-retro-credit coexistence warning (t6, warning half) --------------------------------
const COEXIST = "not billed to level_complete drains";

test("M1b: a rider silent about level_complete when no such drain exists", () => {
  assert.ok(!hasW(v(movesModel()), COEXIST));
});

test("M1b: a rider coexisting with a level_complete DRAIN warns the no-retro-credit understatement", () => {
  const m = movesModel();
  m.drains.push({ id: "complete-tax", currency: "coins", amount: 5, per: "level_complete" });
  assert.ok(hasW(v(m), COEXIST));

  // A level_complete FAUCET (win-reward) never triggers it — the contract is about drains only.
  const faucetOnly = movesModel();
  faucetOnly.faucets.push({ id: "extra-win", currency: "coins", amount: 5, per: "level_complete" });
  assert.ok(!hasW(v(faucetOnly), COEXIST));
});
