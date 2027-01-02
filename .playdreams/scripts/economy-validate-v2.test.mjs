import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  benchmarkEntries,
  benchValue,
  checkInvariants,
  ECONOMY_SCHEMA,
  getByPath,
  scanSchedules,
  validateEconomyModel,
} from "./economy-validate.mjs";

const schema = JSON.parse(readFileSync(ECONOMY_SCHEMA, "utf8"));
const v = (m) => validateEconomyModel(m, schema);

// A minimal, valid v2 model — built fresh per test (mutations never leak). Kept small and local so
// the v2 rules are exercised in isolation (importing another *.test.mjs would double-register tests).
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

test("the minimal v2 base validates with zero errors", () => {
  assert.deepEqual(v(base()).errors, []);
});

// --- 1. tier schedules -------------------------------------------------------------------------
test("tier schedules are legal on the amount-class fields; entries carry per-tier provenance", () => {
  const m = base();
  m.faucets[0].amount = { byTier: [50, { value: 80, source: "direct" }, 120] };
  m.currencies[0].max = { byTier: [{ value: 5, source: "genre-guide" }] };
  m.drains[0].amount = { byTier: [{ value: 80, source: "direct" }] };
  const r = v(m);
  assert.deepEqual(r.errors, []);
  // benchmarkEntries expands a schedule into one path per tier so provenance rides each entry.
  const paths = benchmarkEntries(m).map((e) => e.path);
  assert.ok(paths.includes("faucets.win-reward.amount.byTier[0]"));
  assert.ok(paths.includes("faucets.win-reward.amount.byTier[2]"));
  assert.ok(paths.includes("currencies.coins.max.byTier[0]"));
  // The bare entry (50) warns as unlabeled; the {value,source} entry does not.
  assert.ok(r.warnings.some((w) => w.includes("faucets.win-reward.amount.byTier[0]")));
  assert.ok(!r.warnings.some((w) => w.includes("faucets.win-reward.amount.byTier[1]")));
});

test("an empty tier schedule is a hard error", () => {
  const m = base();
  m.faucets[0].amount = { byTier: [] };
  const r = v(m);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("byTier") && e.includes("empty")));
});

test("a malformed schedule entry (non-benchmark) is rejected by the schema", () => {
  const m = base();
  m.faucets[0].amount = { byTier: ["oops"] };
  assert.equal(v(m).ok, false);
});

test("scanSchedules flags an empty byTier anywhere in the tree", () => {
  assert.equal(scanSchedules({ a: { byTier: [] } }).length, 1);
  assert.deepEqual(scanSchedules({ a: { byTier: [1] } }), []);
});

// --- 2. caps + limiters ------------------------------------------------------------------------
test("currency.max accepts a benchmark or a schedule; a bare scalar max warns as unlabeled", () => {
  const labeled = base();
  labeled.currencies[0].max = { value: 5, source: "genre-guide" };
  const r1 = v(labeled);
  assert.deepEqual(r1.errors, []);
  assert.ok(!r1.warnings.some((w) => w.includes("currencies.coins.max")));

  const bare = base();
  bare.currencies[0].max = 5;
  const r2 = v(bare);
  assert.deepEqual(r2.errors, []);
  assert.ok(r2.warnings.some((w) => w.includes("currencies.coins.max") && w.includes("unlabeled")));
  assert.ok(benchmarkEntries(bare).some((e) => e.path === "currencies.coins.max"));
});

test("drain.limitsEvent/onFail are booleans; a non-boolean is a schema error", () => {
  const ok = base();
  ok.drains[0].limitsEvent = true;
  ok.drains[0].onFail = true;
  assert.deepEqual(v(ok).errors, []);

  const bad = base();
  bad.drains[0].limitsEvent = "yes";
  assert.equal(v(bad).ok, false);
});

// --- 3. gacha ----------------------------------------------------------------------------------
function withGacha(m) {
  m.gacha = [
    {
      id: "loot-box",
      price: { currency: "gems", amount: 50 },
      pullsPerUse: 1,
      slots: 3,
      outcomes: [
        { tier: "T1", weight: 800 },
        { tier: "T2", weight: 180, grants: [{ currency: "coins", amount: 500 }] },
        { tier: "T3", weight: 20 },
      ],
      pity: { pullsToGuarantee: 90, tier: "T3" },
    },
  ];
  return m;
}

test("a well-formed gacha block validates; missing required + unexpected prop are rejected", () => {
  assert.deepEqual(v(withGacha(base())).errors, []);

  const noPrice = withGacha(base());
  delete noPrice.gacha[0].price;
  assert.equal(v(noPrice).ok, false);

  const extra = withGacha(base());
  extra.gacha[0].bogus = 1;
  assert.equal(v(extra).ok, false);
});

test("gacha cross-refs: price + outcome-grant currencies must resolve; a stray pity tier warns", () => {
  const badPrice = withGacha(base());
  badPrice.gacha[0].price.currency = "gold";
  assert.ok(v(badPrice).errors.some((e) => e.includes("price currency") && e.includes("gold")));

  const badGrant = withGacha(base());
  badGrant.gacha[0].outcomes[1].grants[0].currency = "gold";
  assert.ok(v(badGrant).errors.some((e) => e.includes("outcome") && e.includes("gold")));

  const badPity = withGacha(base());
  badPity.gacha[0].pity.tier = "legendary";
  assert.ok(v(badPity).warnings.some((w) => w.includes("pity.tier") && w.includes("legendary")));
});

test("tablesByTier outcome grants are cross-checked too", () => {
  const m = withGacha(base());
  m.gacha[0].tablesByTier = [
    [{ tier: "T1", weight: 1, grants: [{ currency: "gold", amount: 1 }] }],
  ];
  assert.ok(v(m).errors.some((e) => e.includes("gold")));
});

test("gacha accepts numeric ordinal tiers (SuperMechs shape); pity matches by value", () => {
  const m = base();
  m.gacha = [
    {
      id: "premium-box",
      price: { currency: "gems", amount: 60 },
      pullsPerUse: 1,
      slots: 6,
      outcomes: [
        { tier: 1, weight: 0 },
        { tier: 2, weight: 0 },
        { tier: 3, weight: 840 },
        { tier: 4, weight: 150 },
        { tier: 5, weight: 10, grants: [{ currency: "coins", amount: 1000 }] },
      ],
      pity: { pullsToGuarantee: 50, tier: 5 },
    },
  ];
  const r = v(m);
  assert.deepEqual(r.errors, []);
  assert.ok(!r.warnings.some((w) => w.includes("pity.tier")));
  // A numeric pity tier absent from the outcomes still warns — comparison is by value.
  m.gacha[0].pity.tier = 9;
  assert.ok(v(m).warnings.some((w) => w.includes("pity.tier") && w.includes("9")));
});

test("a duplicate gacha id is a hard error", () => {
  const m = withGacha(base());
  m.gacha.push({
    id: "loot-box",
    price: { currency: "gems", amount: 10 },
    outcomes: [{ tier: "T1", weight: 1 }],
  });
  assert.ok(v(m).errors.some((e) => e.includes('duplicate id "loot-box" in gacha')));
});

// --- 4. invariants -----------------------------------------------------------------------------
test("a held invariant passes clean; a drifted one warns; an unresolved path is fatal", () => {
  const held = base();
  held.invariants = [
    {
      id: "win-vs-booster",
      a: "faucets.win-reward.amount",
      b: "drains.booster.amount",
      ratio: 0.625,
      tolerancePct: 10,
    },
  ];
  const r1 = v(held);
  assert.deepEqual(r1.errors, []);
  assert.ok(!r1.warnings.some((w) => w.includes("drifted")));

  const drift = base();
  drift.invariants = [
    {
      id: "win-vs-booster",
      a: "faucets.win-reward.amount",
      b: "drains.booster.amount",
      ratio: 0.4,
    },
  ];
  assert.ok(v(drift).warnings.some((w) => w.includes("win-vs-booster") && w.includes("drifted")));

  const missing = base();
  missing.invariants = [
    { id: "bad", a: "faucets.nope.amount", b: "drains.booster.amount", ratio: 1 },
  ];
  const r3 = v(missing);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => e.includes("invariant bad") && e.includes("does not resolve")));
});

test("checkInvariants resolves schedule fields via their tier-0 value", () => {
  const m = base();
  m.faucets[0].amount = { byTier: [{ value: 40, source: "direct" }, 90] };
  m.invariants = [
    {
      id: "i",
      a: "faucets.win-reward.amount",
      b: "drains.booster.amount",
      ratio: 0.5,
      tolerancePct: 5,
    },
  ];
  const [rec] = checkInvariants(m);
  assert.equal(rec.resolved, true);
  assert.equal(rec.actual, 40 / 80); // tier-0 (40) / booster (80)
});

test("a duplicate invariant id is a hard error", () => {
  const m = base();
  m.invariants = [
    { id: "r", a: "faucets.win-reward.amount", b: "drains.booster.amount", ratio: 0.625 },
    { id: "r", a: "faucets.win-reward.amount", b: "drains.booster.amount", ratio: 0.625 },
  ];
  assert.ok(v(m).errors.some((e) => e.includes('duplicate id "r" in invariants')));
});

// --- 5. conversion edges -----------------------------------------------------------------------
test("conversion-drain grants: known currency ok + walked for provenance; unknown currency fatal", () => {
  const ok = base();
  ok.drains[0].grants = [{ currency: "gems", amount: { value: 3, source: "direct" } }];
  assert.deepEqual(v(ok).errors, []);
  assert.ok(benchmarkEntries(ok).some((e) => e.path === "drains.booster.grants[0].amount"));

  const bad = base();
  bad.drains[0].grants = [{ currency: "gold", amount: 3 }];
  assert.ok(v(bad).errors.some((e) => e.includes("drains.booster") && e.includes("gold")));
});

// --- 6. meta -----------------------------------------------------------------------------------
test("meta validates and composedAt is NOT flagged as a date; an unexpected meta prop is rejected", () => {
  const m = base();
  m.meta = {
    archetype: "casual-puzzle",
    genreId: "casual/puzzle/match-3",
    features: ["energy", "boosters"],
    kbVersion: 1,
    composedAt: "2026-07-11T10:00:00Z",
  };
  const r = v(m);
  assert.deepEqual(r.errors, []);

  const bad = base();
  bad.meta = { archetype: "x", bogus: true };
  assert.equal(v(bad).ok, false);
});

// --- 7. faucet sourceCategory ------------------------------------------------------------------
test("faucet.sourceCategory accepts the enum and rejects anything else", () => {
  const ok = base();
  ok.faucets[0].sourceCategory = "level";
  assert.deepEqual(v(ok).errors, []);

  const bad = base();
  bad.faucets[0].sourceCategory = "loot";
  assert.equal(v(bad).ok, false);
});

// --- addressing helpers ------------------------------------------------------------------------
test("getByPath resolves id-keyed collections and array indices; benchValue collapses forms", () => {
  const m = base();
  assert.equal(getByPath(m, "faucets.win-reward.amount"), 50);
  assert.equal(getByPath(m, "progression.tiers[0].winRate"), 0.8);
  assert.equal(getByPath(m, "faucets.missing.amount"), undefined);
  assert.equal(benchValue(50), 50);
  assert.equal(benchValue({ value: 7, source: "direct" }), 7);
  assert.equal(benchValue({ byTier: [12, 20] }), 12);
  assert.equal(benchValue("nope"), undefined);
});

// --- full v2 model -----------------------------------------------------------------------------
test("a model exercising every v2 field validates clean", () => {
  const m = base();
  m.currencies[0].max = { value: 5, source: "genre-guide" };
  m.faucets[0].amount = {
    byTier: [
      { value: 50, source: "direct" },
      { value: 80, source: "direct" },
    ],
  };
  m.faucets[0].sourceCategory = "level";
  m.drains[0].limitsEvent = true;
  m.drains[0].onFail = true;
  m.drains.push({
    id: "craft",
    currency: "coins",
    amount: { value: 100, source: "direct" },
    per: "day",
    grants: [{ currency: "gems", amount: { value: 1, source: "direct" } }],
  });
  withGacha(m);
  m.invariants = [
    {
      id: "win-vs-booster",
      a: "faucets.win-reward.amount",
      b: "drains.booster.amount",
      ratio: 0.625,
      tolerancePct: 20,
      note: "held",
    },
  ];
  m.meta = {
    archetype: "casual-puzzle",
    genreId: "casual/puzzle",
    features: ["energy"],
    kbVersion: 1,
  };
  assert.deepEqual(v(m).errors, []);
});
