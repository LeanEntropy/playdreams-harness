// oneTime IAP packs (B13): a content unlock / premium full-game key is bought at most once per
// payer; the purchase day follows the conversion curve implied by the segment's propensityPerDay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveDayIap } from "./solvency-continue.mjs";
import { simulateSegment, solvencyVerdict } from "./solvency-sim.mjs";

const model = ({ oneTime = true, grants = [], drains = [], start = 0 } = {}) => ({
  version: 2,
  currencies: [{ id: "coins", kind: "soft", start }],
  faucets: [{ id: "win-reward", currency: "coins", amount: 10, per: "level_complete" }],
  drains,
  progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
  segments: [
    {
      id: "buyer",
      share: 1,
      sessionsPerDay: 2,
      minutesPerSession: 10,
      iap: { packId: "full-game", propensityPerDay: 0.1 },
    },
  ],
  monetization: { iapCatalog: [{ id: "full-game", usd: 10, oneTime, grants }] },
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
});
const seg = (m, over = {}) => ({ ...m.segments[0], ...over });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg}: ${a} vs ${b}`);

test("oneTime: cumulative spend per payer never exceeds the pack price", () => {
  const m = model();
  const e = simulateSegment(m, seg(m));
  for (const usd of e.spendTimeline) assert.ok(usd <= 10 + 1e-9, `spend ${usd} > price`);
  // Contrast: the same pack as a repeatable buy spends ~ horizon x p x usd = 30.
  const r = model({ oneTime: false });
  assert.ok(simulateSegment(r, seg(r)).spendUsd > 10);
});

test("oneTime: purchase timing follows the conversion curve 1-(1-p)^d", () => {
  const m = model();
  const e = simulateSegment(m, seg(m));
  for (let d = 0; d <= 30; d++) near(e.spendTimeline[d], 10 * (1 - 0.9 ** d), `day ${d}`);
});

test("oneTime: a sure buyer (p>=1, e.g. a sensitivity-scaled propensity) buys once on day 1", () => {
  const m = model();
  const e = simulateSegment(m, seg(m, { iap: { packId: "full-game", propensityPerDay: 2 } }));
  assert.equal(e.spendTimeline[1], 10);
  assert.equal(e.spendUsd, 10);
});

test("oneTime: grants credit at most once in total; gate-blocked days never re-buy", () => {
  // A required gate the faucets can't reach in 30 days keeps the segment gate-blocked; the
  // repeatable gate conversion would re-buy the pack every 1/p days — a oneTime pack must not.
  const m = model({
    grants: [{ currency: "coins", amount: 100 }],
    drains: [{ id: "gate", currency: "coins", amount: 1e9, per: "tier_advance", optional: false }],
  });
  m.progression.tiers = [
    { upTo: 5, winRate: 0.8, minutesPerAttempt: 3 },
    { upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 },
  ];
  m.faucets = [];
  const e = simulateSegment(m, seg(m, { iap: { packId: "full-game", propensityPerDay: 1 } }));
  assert.equal(e.spendUsd, 10);
  assert.equal(e.wallets.coins.at(-1), 100);
});

test("a non-finite propensity is invalid input: no purchase on EITHER IAP path, and surfaced", () => {
  for (const oneTime of [true, false]) {
    const m = model({ oneTime, grants: [{ currency: "coins", amount: 100 }] });
    const e = simulateSegment(m, seg(m, { iap: { packId: "full-game", propensityPerDay: NaN } }));
    assert.equal(e.spendUsd, 0, `oneTime=${oneTime}`);
    for (const usd of e.spendTimeline) assert.ok(Number.isFinite(usd), `spend ${usd}`);
    for (const c of e.wallets.coins) assert.ok(Number.isFinite(c), `wallet ${c}`);
    assert.match(e.inputErrors.join(" "), /segments\.buyer\.iap\.propensityPerDay/);
    const runs = { blockedGateRun: 0, pressureRun: 0 };
    const pack = m.monetization.iapCatalog[0];
    const wallets = { coins: 0 };
    const usd = resolveDayIap({ pack, propensity: NaN, ti: 0, wallets, runs });
    assert.equal(usd, 0);
    assert.equal(wallets.coins, 0);
  }
  const ok = model();
  assert.deepEqual(simulateSegment(ok, seg(ok)).inputErrors, []);
});

test("oneTime content unlock (no grants) runs through the full verdict without NaN", () => {
  const v = solvencyVerdict(model());
  assert.ok(Number.isFinite(v.ltvUsd));
  assert.ok(v.ltvUsd > 0 && v.ltvUsd <= 10);
});
