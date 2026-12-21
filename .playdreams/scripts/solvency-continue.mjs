// solvency-continue — the near-win continue-offer day-loop math (+ the shared amount/faucet/cap
// helpers), split out of solvency-segment.mjs so the segment loop stays under the 300-line cap (§3 of
// the monetization-modeling plan). Exports the segment loop calls: `amountAt` (tier-indexed schedule
// resolver — every amount site routes through it so a { byTier } schedule steps per tier), `share01`
// (the [0,1] clamp that keeps converted <= accepted <= offered <= fails by construction),
// `dayFaucets`/`clampCaps` (the per-day faucet pass + the currency.max soft-paywall clamp),
// `capLossOutput` (the wasted-faucet-income report block), `resolveContinues` (one day's continue EV),
// and `resolveDayIap` (the single modeled IAP path). Deterministic EV algebra — no randomness, no
// per-move simulation; the move counts on the rider are display metadata only.
//
// No-retro-credit CONTRACT (§3.5): a converted continue advances PROGRESSION only — it is never
// re-entered into the day's event counts, so a level_complete drain/faucet sees raw `completes`, not
// completes + converted. The validator warns when a level_complete DRAIN coexists with a rider
// (its volume is then understated by convertedPerDay); rider models must not rely on it billing
// converted completions.
import { round2, val } from "./solvency-report.mjs";

// A drain's continue-offer rider ENGAGES only under the §1 fail-closed guard: the model declares a
// moves level model AND the drain is shaped as an optional level_fail offer. A mis-shaped rider, or
// any non-moves / undeclared model, engages NOTHING — the drain then contributes nothing anywhere
// (the segment loop also skips it in the generic drain pass). Returns the engaged rider drains, in
// model order; an empty array means the whole continue machinery is off for this model.
export function engagedRiders(model) {
  if (model?.progression?.levelModel !== "moves") return [];
  return (model.drains ?? []).filter(
    (d) => d.continueOffer && d.per === "level_fail" && d.optional === true,
  );
}

// Pre-loop continue wiring for a segment: the §1-guarded engaged rider list plus the pressure->IAP
// arming condition. `continueOn` false = machinery OFF for this model — the segment loop no-ops every
// continue path and attaches no `continues` output, so a rider-free/non-moves model reproduces
// today's output bit-for-bit. The funnel arms only when this segment's wired pack GRANTS a continue
// drain's currency (buying gems never relieves a coins-priced continue).
export function continueSetup(model, pack) {
  const riders = engagedRiders(model);
  const currencies = new Set(riders.map((d) => d.currency));
  const pressurePackArms =
    riders.length > 0 &&
    !!pack &&
    [...currencies].some((cur) => (pack.grants ?? []).some((g) => g.currency === cur));
  return { riders, continueOn: riders.length > 0, pressurePackArms };
}

// The per-segment `continues` report block (horizon averages, round2), or {} when the machinery was
// off. The F2P starve read is unmetPerDay + firstPressureDay; convertedPerDay bounds the §3.5
// level_complete-drain understatement (converted completions advance progression, no retro-credit).
export function continuesOutput(continueOn, cont, firstPressureDay, horizon) {
  if (!continueOn) return {};
  return {
    continues: {
      offeredPerDay: round2(cont.offered / horizon),
      paidPerDay: round2(cont.paid / horizon),
      adPerDay: round2(cont.adTaken / horizon),
      unmetPerDay: round2(cont.unmet / horizon),
      convertedPerDay: round2(cont.converted / horizon),
      firstPressureDay,
    },
  };
}

// Resolve a benchmark-or-schedule amount at the current tier index. A { byTier: [...] } schedule
// reads its `ti`-th entry (last entry extends — a hand-tuned starve curve); anything else falls
// through to val() (a plain benchmark or bare number). M2a routes ONLY the continue drain price
// through this; M2b extends it to every other amount site. Kept here so M2b can import it.
export function amountAt(x, ti) {
  if (x && typeof x === "object" && Array.isArray(x.byTier) && x.byTier.length) {
    const i = Math.max(0, Math.min(ti, x.byTier.length - 1));
    return val(x.byTier[i]);
  }
  return val(x);
}

// Clamp a benchmark-class share into [0,1]. Every share the continue step reads passes through this,
// so a hand-edited out-of-range value (caught as a validator ERROR at author time) can never produce
// a negative pay branch or converted > fails. A non-numeric input clamps to 0 (fail closed).
export const share01 = (x) => {
  const n = val(x);
  return typeof n === "number" ? Math.min(1, Math.max(0, n)) : 0;
};

// Clamp each capped currency's wallet down to its (tier-resolved) `max` after the day's faucet pass
// (§3 step 2 — the soft-paywall ceiling, so banked surplus can no longer sail past the designed
// starve). Mutates `wallets`, and accumulates the discarded surplus per currency into `capLoss` so
// "wasted faucet income" (capLossPerDay) is a reportable tuning read. Currencies without a `max` are
// uncapped and untouched.
export function clampCaps(model, wallets, ti, capLoss) {
  for (const c of model.currencies ?? []) {
    if (c.max === undefined) continue;
    const cap = amountAt(c.max, ti);
    const w = wallets[c.id] ?? 0;
    if (w > cap) {
      capLoss[c.id] = (capLoss[c.id] ?? 0) + (w - cap);
      wallets[c.id] = cap;
    }
  }
}

// One day's faucet pass (probability- and adoption-weighted; capPerDay caps subscribed events),
// followed by the cap clamp (§3 steps 1–2). Every amount/cap site resolves through amountAt(x, ti), so
// a { byTier } schedule steps per tier and a plain benchmark falls through to val() unchanged. Mutates
// `wallets` + `dayIncome`; returns the day's rewarded-impression count. Split out of the segment loop
// for the 300-line cap. A tier_advance faucet naturally scores 0 here (no such count) — it is credited
// on the crossing in the segment loop.
export function dayFaucets(model, segment, counts, ti, wallets, dayIncome, capLoss) {
  let rewardedToday = 0;
  for (const f of model.faucets ?? []) {
    let events = counts[f.per] ?? 0;
    if (f.capPerDay !== undefined) events = Math.min(events, amountAt(f.capPerDay, ti));
    const adopt = f.adoption ? val(f.adoption[segment.id] ?? 1) : 1;
    const qty = amountAt(f.amount, ti) * (f.probability ?? 1) * adopt * events;
    wallets[f.currency] = (wallets[f.currency] ?? 0) + qty;
    dayIncome[f.currency] = (dayIncome[f.currency] ?? 0) + qty;
    if (f.rewardedAd) rewardedToday += (f.probability ?? 1) * adopt * events;
  }
  clampCaps(model, wallets, ti, capLoss);
  return rewardedToday;
}

// The per-segment `capLossPerDay` report block — horizon-averaged discarded surplus per capped
// currency ("wasted faucet income", a tuning read). Empty {} when NO currency declares a `max`, so a
// cap-free model reproduces today's output bit-for-bit; a cap that never binds reports 0.
export function capLossOutput(model, capLoss, horizon) {
  const capped = (model.currencies ?? []).filter((c) => c.max !== undefined);
  if (!capped.length) return {};
  const out = {};
  for (const c of capped) out[c.id] = round2((capLoss[c.id] ?? 0) / horizon);
  return { capLossPerDay: out };
}

// One day's continue EV over the engaged rider drains (§3 step 3), in model order. Mutates `wallets`
// (debits the currency branch's partial spend) and returns the day's aggregates + any continue-
// pressure rows (the spend-pressure row shape plus an `unmet` count — the F2P starve made visible).
//
// EV chain per drain: offered = fails x nearWinRate -> accepted = offered x acceptRate ->
// adTaken = accepted x adShare, payTaken = accepted - adTaken. Affordability is PARTIAL (not the
// optional-drain binary skip): paid = min(payTaken, wallet/price), fractional like every other EV
// quantity; the wallet is debited paid x price and the unmet remainder logged. A price <= 0
// degenerates to paid = payTaken with nothing to debit. converted = (paid + adTaken) x winAfterContinue.
export function resolveContinues({ riders, wallets, fails, tier, ti, day, segmentId }) {
  let offered = 0;
  let accepted = 0;
  let adTaken = 0;
  let paid = 0;
  let unmet = 0;
  let converted = 0;
  const rows = [];
  const nearWinRate = share01(tier?.nearWinRate ?? 0);
  for (const d of riders) {
    const off = fails * nearWinRate;
    const acc = off * share01(d.probability ?? 1);
    const ad = acc * share01(d.continueOffer.adShare ?? 0);
    const payTaken = acc - ad;
    const price = amountAt(d.amount, ti);
    const wallet = Math.max(0, wallets[d.currency] ?? 0);
    const pd = price > 0 ? Math.min(payTaken, wallet / price) : payTaken;
    if (price > 0) wallets[d.currency] = (wallets[d.currency] ?? 0) - pd * price;
    const un = payTaken - pd;
    if (un > 1e-9)
      rows.push({
        day,
        tier: ti + 1,
        drain: d.id,
        segment: segmentId,
        currency: d.currency,
        unmet: un,
      });
    converted += (pd + ad) * share01(d.continueOffer.winAfterContinue ?? 0.8);
    offered += off;
    accepted += acc;
    adTaken += ad;
    paid += pd;
    unmet += un;
  }
  return { offered, accepted, adTaken, paid, unmet, converted, rows };
}

// One day's SINGLE modeled IAP path (§3 steps 6–7). Exactly one purchase per day, by precedence:
// gate conversion (gate-blocked days) > pressure conversion (consecutive unmet-continue days) >
// ambient EV. A pressure conversion SUPPRESSES that day's ambient buy — the pack REPLACES it, never
// stacks (so a pressure-conversion day's spend is exactly pack.usd, not pack + ambient). Gate-blocked
// days pause the pressure counter (gate conversion takes precedence). Mutates `wallets` (credits pack
// grants — every grant amount routes through amountAt(g.amount, ti), so a { byTier } pack scales with
// rank in ALL three paths and a benchmark-object grant no longer credits NaN) and `runs`
// ({ blockedGateRun, pressureRun }); returns the day's iapUsdToday, which is also the exact spend delta
// the caller adds to spendUsd. Rider-free models never arm the pressure branch, so this reproduces
// today's gate/ambient behavior bit-for-bit.
export function resolveDayIap({
  pack,
  propensity: rawPropensity,
  ti,
  gateBlockedToday,
  pressurePackArms,
  unmetToday,
  wallets,
  runs,
}) {
  // Non-finite is invalid model input (segmentPropensity surfaces it): no purchase on EITHER path.
  const propensity = Number.isFinite(rawPropensity) ? rawPropensity : 0;
  const hasPack = !!pack && propensity > 0;
  if (pack?.oneTime)
    return resolveOneTimeIap({ pack, propensity, ti, gateBlockedToday, wallets, runs });
  const threshold = hasPack ? Math.max(1, Math.round(1 / propensity)) : 0;
  const credit = (mult) => {
    for (const g of pack.grants ?? [])
      wallets[g.currency] = (wallets[g.currency] ?? 0) + mult * amountAt(g.amount, ti);
  };
  if (gateBlockedToday) {
    runs.blockedGateRun++;
    if (hasPack && runs.blockedGateRun >= threshold) {
      credit(1);
      runs.blockedGateRun = 0;
      return pack.usd;
    }
    return 0; // pressure counter paused — runs.pressureRun untouched
  }
  runs.blockedGateRun = 0;
  if (hasPack && pressurePackArms) {
    if (unmetToday) {
      runs.pressureRun++;
      if (runs.pressureRun >= threshold) {
        credit(1);
        runs.pressureRun = 0;
        return pack.usd; // suppresses the ambient buy below
      }
    } else runs.pressureRun = 0;
  }
  if (hasPack) {
    credit(propensity);
    return propensity * pack.usd;
  }
  return 0;
}

// A segment's daily IAP propensity → { propensity, inputErrors }. A non-finite value (NaN from a
// malformed benchmark object, say) is INVALID model input: it is modeled as no purchase — never as
// NaN spend/wallets — and named in `inputErrors` so the verdict does not read as a clean zero.
export function segmentPropensity(segment) {
  if (!segment?.iap) return { propensity: 0, inputErrors: [] };
  const p = val(segment.iap.propensityPerDay);
  if (Number.isFinite(p)) return { propensity: p, inputErrors: [] };
  const where = `segments.${segment.id}.iap.propensityPerDay`;
  return { propensity: 0, inputErrors: [`${where} is not a finite number (${p}): no purchase`] };
}

// A `oneTime` pack (a content unlock / premium full-game key) is bought AT MOST ONCE per payer. The
// purchase day follows the conversion curve the segment's propensityPerDay implies — a daily hazard
// p, so P(first buy on day d) = p(1-p)^(d-1) and cumulative conversion is 1-(1-p)^d. As EV: each day
// buys the still-unconverted share x p, so cumulative spend per payer approaches but NEVER exceeds
// pack.usd, and grants are credited at most once in total. Gate/pressure conversions (which re-buy a
// repeatable pack) never apply; gate-blocked days still advance runs.blockedGateRun for the paywall
// read. runs.oneTimeLeft is the unconverted share (lazily 1).
function resolveOneTimeIap({ pack, propensity, ti, gateBlockedToday, wallets, runs }) {
  runs.blockedGateRun = gateBlockedToday ? runs.blockedGateRun + 1 : 0;
  runs.oneTimeLeft ??= 1;
  const share = runs.oneTimeLeft * Math.min(1, Math.max(0, propensity));
  if (share <= 0) return 0;
  runs.oneTimeLeft -= share;
  for (const g of pack.grants ?? [])
    wallets[g.currency] = (wallets[g.currency] ?? 0) + share * amountAt(g.amount, ti);
  return share * pack.usd;
}
