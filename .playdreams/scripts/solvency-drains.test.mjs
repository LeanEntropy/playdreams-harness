// A24: a conversion drain (spend coins -> get gems) must credit its grants in the day loop, and an
// optional drain the wallet cannot fully cover is paid PARTIALLY (EV), not skipped whole.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dayDrains, payGate } from "./solvency-drains.mjs";
import { simulateSegment } from "./solvency-sim.mjs";

const conversionModel = (drain, coinsMax) => ({
  version: 2,
  currencies: [
    { id: "coins", kind: "soft", start: 0, ...(coinsMax ? { max: coinsMax } : {}) },
    { id: "gems", kind: "hard", start: 0 },
  ],
  faucets: [{ id: "daily", currency: "coins", amount: 100, per: "day" }],
  drains: [drain],
  progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
  segments: [{ id: "f2p", share: 1, sessionsPerDay: 1, minutesPerSession: 9, iap: null }],
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 10,
});

const last = (a) => a[a.length - 1];

test("a paid conversion drain credits its grants every day", () => {
  const m = conversionModel({
    id: "convert",
    currency: "coins",
    amount: 50,
    per: "day",
    optional: true,
    grants: [{ currency: "gems", amount: 5 }],
  });
  const r = simulateSegment(m, m.segments[0]);
  assert.equal(last(r.wallets.gems), 50, "10 days x 5 gems");
  assert.equal(last(r.wallets.coins), 500, "10 days x (100 - 50)");
});

test("an optional drain the wallet cannot cover is paid partially, grants pro rata", () => {
  // coins capped at 120 and the conversion costs 150/day: all-or-nothing never pays, ever.
  const m = conversionModel(
    {
      id: "convert",
      currency: "coins",
      amount: 150,
      per: "day",
      optional: true,
      grants: [{ currency: "gems", amount: 3 }],
    },
    120,
  );
  const r = simulateSegment(m, m.segments[0]);
  assert.equal(last(r.wallets.coins), 0);
  assert.equal(last(r.wallets.gems), 20, "10 days x 3 x (100 / 150)");
  assert.equal(r.spendPressure.length, 10, "a short day is still a spend-pressure point");
});

test("a non-optional drain's grants scale with what the wallet actually paid", () => {
  const m = conversionModel({
    id: "upkeep",
    currency: "coins",
    amount: 200,
    per: "day",
    optional: false,
    grants: [{ currency: "gems", amount: 4 }],
  });
  const r = simulateSegment(m, m.segments[0]);
  assert.equal(last(r.wallets.gems), 20, "10 days x 4 x (100 / 200)");
});

// Review fix (terra, A24): a grant is clamped to its currency's max BEFORE the next drain can spend
// it — on a gate crossing and inside the daily pass alike.
const capModel = (drains) => ({
  currencies: [
    { id: "coins", kind: "soft", start: 0 },
    { id: "gems", kind: "hard", start: 0, max: 100 },
  ],
  drains,
});
const convert = (per) => ({
  id: "convert",
  currency: "coins",
  amount: 10,
  per,
  optional: true,
  grants: [{ currency: "gems", amount: 1000 }],
});

test("a gate grant over the cap is clamped before the next gate drain can spend it", () => {
  const model = capModel([
    convert("tier_advance"),
    { id: "gem-gate", currency: "gems", amount: 500, per: "tier_advance", optional: false },
  ]);
  const wallets = { coins: 10, gems: 0 };
  const capLoss = {};
  const ctx = {
    model,
    ti: 0,
    day: 1,
    segmentId: "s",
    wallets,
    dayIncome: {},
    spendPressure: [],
    capLoss,
  };
  assert.deepEqual(payGate(ctx), { currency: "gems", cost: 500 }, "100 capped gems cannot pay 500");
  assert.equal(wallets.gems, 100);
  assert.equal(capLoss.gems, 900);
});

test("a daily grant over the cap is clamped before a later drain in the same pass spends it", () => {
  const model = capModel([
    convert("day"),
    { id: "gem-shop", currency: "gems", amount: 500, per: "day", optional: true },
  ]);
  const wallets = { coins: 10, gems: 0 };
  const ctx = {
    model,
    counts: { day: 1 },
    convertedToday: 0,
    ti: 0,
    day: 1,
    segmentId: "s",
    wallets,
    dayIncome: {},
    capLoss: {},
    spendPressure: [],
  };
  dayDrains(ctx);
  assert.equal(wallets.gems, 0, "the shop spent the 100 the cap left, not 500 of an uncapped 1000");
  assert.equal(ctx.spendPressure.length, 1, "and was short");
});
