// solvency-dollars — the $-denominated overlay for the economy solvency report (report-layer only,
// zero day-loop math changes; kept out of solvency-report.mjs for the 300-line cap). Prices every
// currency via the $5-package anchor rule, then expresses wallet balances, faucet/drain throughput,
// spend-pressure, the net-gain band, and the casino default-bet read in one comparable dollar number
// so heterogeneous currencies sum. Pure over the declared model + the finished per-segment timelines
// simulateSegment already returns. byTier schedules are priced at their tier-0 value (the benchValue
// convention) via amountAt(x, 0) — so a { byTier } amount never NaNs the $ overlay.
import { amountAt } from "./solvency-continue.mjs";
import { round2, val } from "./solvency-report.mjs";

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const round4 = (x) => Math.round(x * 1e4) / 1e4;

// $/unit per currency via the $5-package anchor: $/unit = 5 / (units of that currency granted by the
// IAP pack whose price is closest to $5). A currency with no anchoring pack is left null and omitted
// from every dollar sum. Returns { prices: {cur: number|null}, anchors: {cur: {packId, packUsd, units}} }.
export function priceBook(model) {
  const packs = model.monetization?.iapCatalog ?? [];
  const prices = {};
  const anchors = {};
  for (const c of model.currencies ?? []) {
    let best = null;
    for (const p of packs) {
      const units = (p.grants ?? [])
        .filter((g) => g.currency === c.id)
        .reduce((s, g) => s + amountAt(g.amount, 0), 0);
      if (units <= 0) continue;
      if (best === null || Math.abs(val(p.usd) - 5) < Math.abs(val(best.usd) - 5))
        best = { usd: p.usd, id: p.id, units };
    }
    prices[c.id] = best ? round6(5 / best.units) : null;
    if (best) anchors[c.id] = { packId: best.id, packUsd: val(best.usd), units: best.units };
  }
  return { prices, anchors };
}

// units of `currency` -> USD (null when the currency has no anchor price).
const usd = (prices, currency, units) =>
  prices[currency] == null ? null : round4(units * prices[currency]);

// Sum a per-currency unit map into one comparable dollar number, skipping unpriced currencies
// (null when NO currency in the map is priced).
const sumUsd = (prices, byCurrency) => {
  let total = 0;
  let any = false;
  for (const [c, units] of Object.entries(byCurrency)) {
    if (prices[c] == null) continue;
    total += units * prices[c];
    any = true;
  }
  return any ? round2(total) : null;
};

// 2a — net-gain band: how tightly daily net income (the sum of priced wallet deltas) hugs $0 across
// the horizon. Returns mean/min/max/stdev in dollars, or null when no currency is priced.
export function netGainBand(prices, walletsTimeline) {
  const cols = Object.entries(walletsTimeline).filter(([c]) => prices[c] != null);
  if (!cols.length) return null;
  const len = cols[0][1].length;
  const nets = [];
  for (let d = 1; d < len; d++) {
    let net = 0;
    for (const [c, series] of cols) net += (series[d] - series[d - 1]) * prices[c];
    nets.push(net);
  }
  if (!nets.length) return null;
  const mean = nets.reduce((a, b) => a + b, 0) / nets.length;
  const variance = nets.reduce((a, b) => a + (b - mean) ** 2, 0) / nets.length;
  return {
    meanUsd: round2(mean),
    minUsd: round2(Math.min(...nets)),
    maxUsd: round2(Math.max(...nets)),
    stdevUsd: round2(Math.sqrt(variance)),
  };
}

// 2c — casino default-bet tuning: spinsFromFreeBalance = freeBalance / betCost / RTP, native in the
// bet currency (the price cancels in the ratio); the $ figures are surfaced alongside when priced.
// Opt-in via the model's `rtp` knob (the casino-slots preset carries it, default 0.90); the bet is
// the mandatory (non-optional) per-level_attempt drain. Returns undefined when no rtp knob or no bet.
export function betTuning(model, prices) {
  if (model.rtp === undefined) return undefined;
  const rtp = val(model.rtp);
  const bet = (model.drains ?? []).find((d) => d.per === "level_attempt" && d.optional !== true);
  if (!bet || !(rtp > 0)) return undefined;
  const betCostUnits = amountAt(bet.amount, 0) * (bet.probability ?? 1);
  if (!(betCostUnits > 0)) return undefined;
  const startCur = (model.currencies ?? []).find((c) => c.id === bet.currency);
  const freeBalanceUnits = startCur ? val(startCur.start) : 0;
  return {
    rtp,
    betDrain: bet.id,
    betCurrency: bet.currency,
    betCostUnits: round2(betCostUnits),
    freeBalanceUnits: round2(freeBalanceUnits),
    betCostUsd: usd(prices, bet.currency, betCostUnits),
    freeBalanceUsd: usd(prices, bet.currency, freeBalanceUnits),
    spinsFromFreeBalance: round2(freeBalanceUnits / betCostUnits / rtp),
  };
}

// The full $-overlay attached to the verdict as `dollars`. Report-layer: pure over the model and the
// per-segment timelines. Heterogeneous currencies sum into one comparable dollar number.
export function dollarOverlay(model, perSegment) {
  const { prices, anchors } = priceBook(model);
  const startBalance = {};
  for (const c of model.currencies ?? []) startBalance[c.id] = val(c.start);
  const perSeg = {};
  for (const [id, seg] of Object.entries(perSegment)) {
    const endBalance = {};
    for (const [c, series] of Object.entries(seg.wallets))
      endBalance[c] = series[series.length - 1];
    let pressure = 0;
    let pricedPressure = false;
    for (const sp of seg.spendPressure ?? []) {
      const d = (model.drains ?? []).find((x) => x.id === sp.drain);
      if (!d || prices[d.currency] == null) continue;
      const price = amountAt(d.amount, 0);
      // A continue-pressure row carries the EV of unmet continues -> its cost is unmet x price; a
      // generic optional-drain row (no `unmet`) keeps the one-event price x probability.
      const units = sp.unmet !== undefined ? sp.unmet * price : price * (d.probability ?? 1);
      pressure += units * prices[d.currency];
      pricedPressure = true;
    }
    perSeg[id] = {
      endBalanceUsd: sumUsd(prices, endBalance),
      netGainBandUsd: netGainBand(prices, seg.wallets),
      spendPressureUsd: pricedPressure ? round2(pressure) : null,
    };
  }
  const bet = betTuning(model, prices);
  return {
    anchor: "$5-package: $/unit = 5 / units in the IAP pack closest to $5",
    priceBook: prices,
    anchors,
    newUserBalanceUsd: sumUsd(prices, startBalance),
    faucets: (model.faucets ?? []).map((f) => ({
      id: f.id,
      currency: f.currency,
      usdPerEvent: usd(prices, f.currency, amountAt(f.amount, 0) * (f.probability ?? 1)),
    })),
    drains: (model.drains ?? []).map((d) => ({
      id: d.id,
      currency: d.currency,
      usdPerEvent: usd(prices, d.currency, amountAt(d.amount, 0) * (d.probability ?? 1)),
    })),
    perSegment: perSeg,
    ...(bet ? { betTuning: bet } : {}),
  };
}
