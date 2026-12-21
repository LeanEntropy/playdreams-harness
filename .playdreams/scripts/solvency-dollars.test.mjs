import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPreset } from "./economy-preset.mjs";
import { betTuning, dollarOverlay, netGainBand, priceBook } from "./solvency-dollars.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

// -- priceBook: the $5-package anchor rule -------------------------------------------------------
test("priceBook: $/unit = 5 / units in the pack closest to $5; unanchored currency is null", () => {
  const model = {
    currencies: [
      { id: "gems", kind: "hard", start: 100 },
      { id: "coins", kind: "soft", start: 500 },
    ],
    monetization: {
      iapCatalog: [
        { id: "starter", usd: 2.99, grants: [{ currency: "gems", amount: 300 }] },
        { id: "value", usd: 9.99, grants: [{ currency: "gems", amount: 1200 }] },
        { id: "mega", usd: 49.99, grants: [{ currency: "gems", amount: 7000 }] },
      ],
    },
  };
  const { prices, anchors } = priceBook(model);
  // starter ($2.99) is closest to $5 among the gem packs -> 5 / 300.
  assert.equal(prices.gems, Math.round((5 / 300) * 1e6) / 1e6);
  assert.equal(anchors.gems.packId, "starter");
  assert.equal(anchors.gems.units, 300);
  // coins have no IAP anchor -> undefined price, omitted from every $ sum.
  assert.equal(prices.coins, null);
  assert.equal(anchors.coins, undefined);
});

// -- summing heterogeneous currencies + unpriced omission ----------------------------------------
test("dollarOverlay: heterogeneous currencies sum into one $; unpriced ones are omitted", () => {
  const model = {
    currencies: [
      { id: "gems", kind: "hard", start: 100 }, // 5/500 = $0.01
      { id: "coins", kind: "soft", start: 200 }, // 5/100 = $0.05
      { id: "tickets", kind: "soft", start: 50 }, // no pack -> unpriced, omitted
    ],
    faucets: [],
    drains: [],
    monetization: {
      iapCatalog: [
        { id: "g", usd: 5, grants: [{ currency: "gems", amount: 500 }] },
        { id: "c", usd: 5, grants: [{ currency: "coins", amount: 100 }] },
      ],
    },
  };
  const perSegment = {
    f2p: { wallets: { gems: [100, 120], coins: [200, 180] }, spendPressure: [] },
  };
  const ov = dollarOverlay(model, perSegment);
  // 100*0.01 + 200*0.05 = 11.00 (tickets omitted — unpriced).
  assert.equal(ov.newUserBalanceUsd, 11);
  // end: 120*0.01 + 180*0.05 = 10.20.
  assert.equal(ov.perSegment.f2p.endBalanceUsd, 10.2);
  // daily net: gems +20*0.01=+0.20, coins -20*0.05=-1.00 -> -0.80.
  assert.equal(ov.perSegment.f2p.netGainBandUsd.meanUsd, -0.8);
  assert.equal(ov.perSegment.f2p.netGainBandUsd.minUsd, -0.8);
  assert.equal(ov.perSegment.f2p.netGainBandUsd.stdevUsd, 0);
  assert.equal(ov.priceBook.tickets, null);
});

// -- 2a net-gain band ----------------------------------------------------------------------------
test("netGainBand: mean/min/max/stdev of priced daily wallet deltas; null when nothing priced", () => {
  const band = netGainBand({ gems: 0.01 }, { gems: [0, 10, 30, 30] });
  // deltas +10,+20,0 -> $0.10, $0.20, $0.00; mean 0.10.
  assert.equal(band.meanUsd, 0.1);
  assert.equal(band.minUsd, 0);
  assert.equal(band.maxUsd, 0.2);
  assert.ok(band.stdevUsd > 0);
  assert.equal(netGainBand({ gems: null }, { gems: [0, 10] }), null);
});

// -- 2c casino default-bet tuning ----------------------------------------------------------------
test("betTuning: spins = freeBalance / betCost / rtp; opt-in via the rtp knob", () => {
  const casino = {
    currencies: [{ id: "chips", kind: "soft", start: 2000 }],
    drains: [
      { id: "spin-cost", currency: "chips", amount: 100, per: "level_attempt", optional: false },
      { id: "side-bet", currency: "chips", amount: 200, per: "level_attempt", optional: true },
    ],
    rtp: 0.9,
  };
  const bt = betTuning(casino, { chips: null });
  assert.equal(bt.betDrain, "spin-cost"); // the mandatory per-attempt drain, not the side-bet
  assert.equal(bt.betCostUnits, 100);
  assert.equal(bt.freeBalanceUnits, 2000);
  assert.equal(bt.spinsFromFreeBalance, Math.round((2000 / 100 / 0.9) * 100) / 100);
  assert.equal(bt.betCostUsd, null); // chips unpriced here -> $ figure omitted, ratio still native
  // No rtp knob -> the read is off entirely.
  assert.equal(betTuning({ ...casino, rtp: undefined }, {}), undefined);
});

// -- integration: the overlay rides on the verdict for the casino preset -------------------------
test("solvencyVerdict.dollars: casino preset carries the overlay + bet tuning", () => {
  const r = solvencyVerdict(loadPreset({ genre: "casino-slots" }));
  assert.ok(r.dollars, "the verdict carries a dollars overlay");
  assert.equal(r.dollars.priceBook.gems, Math.round((5 / 300) * 1e6) / 1e6);
  assert.equal(r.dollars.priceBook.chips, null);
  assert.equal(r.dollars.betTuning.betDrain, "spin-cost");
  assert.equal(
    r.dollars.betTuning.spinsFromFreeBalance,
    Math.round((2000 / 100 / 0.9) * 100) / 100,
  );
  // gems start 50 * (5/300) = $0.83; chips unpriced -> omitted.
  assert.equal(r.dollars.newUserBalanceUsd, 0.83);
  // a chips faucet is unpriced -> null $/event; determinism holds.
  assert.ok(r.dollars.faucets.some((f) => f.currency === "chips" && f.usdPerEvent === null));
});

test("solvencyVerdict.dollars: a non-casino preset has no bet-tuning read", () => {
  const r = solvencyVerdict(loadPreset({ genre: "casual-puzzle" }));
  assert.ok(r.dollars);
  assert.equal(r.dollars.betTuning, undefined);
});

// -- M2b: byTier amounts never NaN the $ overlay; continue-pressure priced by unmet x price --------
test("dollarOverlay: byTier amounts price at tier-0 (no NaN); a continue-pressure row uses unmet x price", () => {
  const price = 5 / 500; // $0.01 / gem
  const model = {
    currencies: [{ id: "gems", kind: "hard", start: 100 }],
    faucets: [{ id: "f", currency: "gems", amount: { byTier: [10, 20] }, per: "day" }],
    drains: [
      {
        id: "continue-moves",
        currency: "gems",
        amount: { byTier: [9, 18] },
        per: "level_fail",
        optional: true,
        probability: 0.5,
      },
      {
        id: "booster",
        currency: "gems",
        amount: 12,
        per: "level_fail",
        optional: true,
        probability: 0.5,
      },
    ],
    monetization: {
      iapCatalog: [{ id: "g", usd: 5, grants: [{ currency: "gems", amount: 500 }] }],
    },
  };
  const perSegment = {
    f2p: {
      wallets: { gems: [100, 100] },
      spendPressure: [
        { day: 3, tier: 1, drain: "continue-moves", segment: "f2p", currency: "gems", unmet: 4 },
        { day: 2, tier: 1, drain: "booster", segment: "f2p", currency: "gems" }, // generic (no unmet)
      ],
    },
  };
  const ov = dollarOverlay(model, perSegment);
  // faucet/drain $/event resolve at the tier-0 schedule value — never NaN.
  assert.equal(ov.faucets[0].usdPerEvent, Math.round(10 * price * 1e4) / 1e4); // 0.1
  assert.equal(ov.drains[0].usdPerEvent, Math.round(9 * 0.5 * price * 1e4) / 1e4); // 0.045
  assert.ok(!Number.isNaN(ov.perSegment.f2p.spendPressureUsd));
  // continue row: unmet 4 x price(tier-0 9) = 36 gems; booster row: 12 x prob .5 = 6 gems.
  // (36 + 6) gems x $0.01 = $0.42.
  assert.equal(
    ov.perSegment.f2p.spendPressureUsd,
    Math.round((4 * 9 + 12 * 0.5) * price * 100) / 100,
  );
});
