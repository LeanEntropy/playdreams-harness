// solvency-drains — the per-day drain pass of the solvency day loop (split from solvency-segment
// for the 300-line cap). A24: a drain's `grants` (a crafting/conversion edge — spend coins, get
// gems) are credited for what was actually paid, and an optional drain the wallet cannot fully cover
// is paid PARTIALLY — fractional, like every other EV quantity — instead of skipped whole. A short
// optional day still records a spend-pressure point.
import { amountAt, clampCaps } from "./solvency-continue.mjs";

// Pay `cost` (for `units` = probability x events) from the drain's wallet, as much as it covers.
// Credits the drain's grants pro rata to the share paid, then clamps each granted currency to its
// `max` at once — a grant over the cap is never spendable by the next drain. Returns the share, 0..1.
export function payDrain(d, cost, units, { ti, wallets, dayIncome, model, capLoss }) {
  const have = Math.max(0, wallets[d.currency] ?? 0);
  const share = cost > 0 ? Math.min(1, have / cost) : 1;
  wallets[d.currency] = share < 1 ? 0 : have - cost;
  for (const g of d.grants ?? []) {
    const qty = amountAt(g.amount, ti) * units * share;
    wallets[g.currency] = (wallets[g.currency] ?? 0) + qty;
    dayIncome[g.currency] = (dayIncome[g.currency] ?? 0) + qty;
  }
  const granted = new Set((d.grants ?? []).map((g) => g.currency));
  if (granted.size && share > 0) {
    const currencies = (model.currencies ?? []).filter((c) => granted.has(c.id));
    clampCaps({ currencies }, wallets, ti, capLoss);
  }
  return share;
}

const pressureRow = (day, ti, d, segmentId) => ({
  day,
  tier: ti + 1,
  drain: d.id,
  segment: segmentId,
  currency: d.currency,
});

// The day's non-gate drains, in model order. Non-optional (non-gate) drains floor the wallet at 0
// and starve the day when short. Gate (tier_advance) and continue-offer drains are handled elsewhere.
export function dayDrains(ctx) {
  const { model, counts, convertedToday, ti, day, segmentId } = ctx;
  const mandatorySpend = {};
  let starvedToday = false;
  let starvedCurrency = null;
  for (const d of model.drains ?? []) {
    if (d.per === "tier_advance" || d.continueOffer) continue;
    // onFail (§3 step 4): the lives fail-burn bills fails NOT already paid to convert (never
    // double-billing fails the player paid a continue to convert), not the drain's `per` count.
    const events = d.onFail
      ? Math.max(0, counts.level_fail - convertedToday)
      : (counts[d.per] ?? 0);
    const units = (d.probability ?? 1) * events;
    const cost = amountAt(d.amount, ti) * units;
    if (cost <= 0) continue;
    if (!d.optional) mandatorySpend[d.currency] = (mandatorySpend[d.currency] ?? 0) + cost;
    const share = payDrain(d, cost, units, ctx);
    if (share >= 1) continue;
    if (d.optional) ctx.spendPressure.push(pressureRow(day, ti, d, segmentId));
    else {
      starvedToday = true;
      starvedCurrency = starvedCurrency ?? d.currency;
    }
  }
  return { mandatorySpend, starvedToday, starvedCurrency };
}

// The drains on a tier_advance crossing (progression gates). Returns the blocking non-optional drain
// ({ currency, cost }) or null when the gate is paid; an optional gate drain pays what it can.
export function payGate(ctx) {
  const { model, ti, day, segmentId, wallets, spendPressure } = ctx;
  for (const d of model.drains ?? []) {
    if (d.per !== "tier_advance") continue;
    const units = d.probability ?? 1;
    const cost = amountAt(d.amount, ti) * units;
    if (!d.optional && (wallets[d.currency] ?? 0) < cost) return { currency: d.currency, cost };
    if (payDrain(d, cost, units, ctx) < 1) spendPressure.push(pressureRow(day, ti, d, segmentId));
  }
  return null;
}
