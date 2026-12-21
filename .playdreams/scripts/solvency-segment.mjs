// solvency-segment — the per-segment expected-value day loop of the economy solvency simulator
// (T2 split: verdict assembly + CLI in solvency-sim.mjs; reporting in solvency-report.mjs).
// Deterministic — event counts derive from the segment's declared cadence and the current tier;
// faucets/drains apply as probability- and adoption-weighted expected values.
import {
  amountAt,
  capLossOutput,
  continueSetup,
  continuesOutput,
  dayFaucets,
  resolveContinues,
  resolveDayIap,
  segmentPropensity,
} from "./solvency-continue.mjs";
import { dayDrains, payGate } from "./solvency-drains.mjs";
import {
  DEFAULT_FRICTION,
  DEFAULT_GRIND_WALL_MINUTES,
  DEFAULT_THRESHOLDS,
  horizonFindings,
  retentionAndLtv,
  round2,
  val,
} from "./solvency-report.mjs";

// Simulate ONE segment's expected-value trajectory. Exported (via solvency-sim) for tests.
export function simulateSegment(model, segment, opts = {}) {
  const horizon = opts.horizonDays ?? model.horizonDays ?? 30;
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(model.thresholds ?? {}) };
  const grindWallMinutes = model.churn?.grindWallMinutes ?? DEFAULT_GRIND_WALL_MINUTES;
  const friction = { ...DEFAULT_FRICTION, ...(model.churn?.frictionSurvival ?? {}) };
  const tiers = model.progression?.tiers ?? [];
  // Boundaries: every tier's upTo except the last (the last tier extends forever); crossing one
  // fires tier_advance — progression gates are non-optional drains subscribed there.
  const boundaries = tiers.slice(0, -1).map((t) => val(t.upTo));
  const passed = new Set();
  const wallets = {};
  const walletsTimeline = {};
  for (const c of model.currencies ?? []) {
    wallets[c.id] = val(c.start);
    walletsTimeline[c.id] = [wallets[c.id]];
  }
  const sessions = val(segment.sessionsPerDay);
  const minutes = sessions * val(segment.minutesPerSession);
  const pack = segment.iap
    ? (model.monetization?.iapCatalog ?? []).find((p) => p.id === segment.iap.packId)
    : null;
  const { propensity, inputErrors } = segmentPropensity(segment);
  const ads = model.monetization?.ads ?? {};
  const progression = [0];
  const spendTimeline = [0]; // cumulative USD per day (day0 = 0) — the results timeline table reads it
  const spendPressure = [];
  const findings = [];
  const fired = new Set();
  const dailyRevenue = [];
  const frictionMults = [1];
  // Near-win continue machinery (§3, §1 guard) — `cont` keys mirror resolveContinues' return.
  const { riders, continueOn, pressurePackArms } = continueSetup(model, pack);
  const cont = { offered: 0, paid: 0, adTaken: 0, unmet: 0, converted: 0 };
  const capLoss = {}; // per-currency discarded surplus from the currency.max clamp (§3 step 2)
  let firstContinuePressureDay = null;
  let position = 0;
  let spendUsd = 0;
  let blockedDays = 0;
  let starvedRun = 0;
  const runs = { blockedGateRun: 0, pressureRun: 0 };
  let frictionMult = 1;
  let gateBlock = null; // { day, tier, currency, cost } — first unaffordable gate
  let totInterstitials = 0;
  let totRewarded = 0;
  const addFinding = (verdict, day, tier, reason) => {
    if (fired.has(verdict)) return;
    fired.add(verdict);
    findings.push({ segment: segment.id, verdict, at: { day, tier }, reason });
  };
  const tierAt = (pos) => {
    let i = 0;
    while (i < tiers.length - 1 && pos >= val(tiers[i].upTo)) i++;
    return i;
  };

  for (let day = 1; day <= horizon; day++) {
    const ti = tierAt(position);
    const tier = tiers[ti] ?? { winRate: 1, minutesPerAttempt: 1 };
    const winRate = Math.min(1, Math.max(0, val(tier.winRate)));
    const mpa = Math.max(0.01, val(tier.minutesPerAttempt));
    const attempts = minutes / mpa;
    const completes = attempts * winRate;
    const counts = {
      day: 1,
      session_start: sessions,
      minute_active: minutes,
      level_attempt: attempts,
      level_complete: completes,
      level_fail: attempts - completes,
    };
    // Faucets + the currency.max cap clamp (§3 steps 1–2, amounts via amountAt) — see dayFaucets.
    const dayIncome = {};
    let rewardedToday = dayFaucets(model, segment, counts, ti, wallets, dayIncome, capLoss);
    // Continue offers (§3 step 3): the near-win "more moves" rider, consumed ONLY under the §1 guard
    // (see resolveContinues). Banks rewarded impressions, pressure rows, and converted completions
    // (which advance progression only — no retro-credit to level_complete).
    let convertedToday = 0;
    let unmetTodayFlag = false;
    if (continueOn) {
      const rc = resolveContinues({
        riders,
        wallets,
        fails: counts.level_fail,
        tier,
        ti,
        day,
        segmentId: segment.id,
      });
      convertedToday = rc.converted;
      rewardedToday += rc.adTaken;
      for (const row of rc.rows) spendPressure.push(row);
      if (rc.rows.length && firstContinuePressureDay === null) firstContinuePressureDay = day;
      unmetTodayFlag = rc.rows.length > 0;
      for (const k of Object.keys(cont)) cont[k] += rc[k];
    }
    // Drains (model order): optional ones pay partially when short (+ spend pressure), non-optional
    // ones floor the wallet and starve the day; paid grants are credited (A24 — solvency-drains).
    const seg = segment.id;
    const dayCtx = { model, ti, day, segmentId: seg, wallets, dayIncome, spendPressure, capLoss };
    const { mandatorySpend, starvedToday, starvedCurrency } = dayDrains({
      ...dayCtx,
      counts,
      convertedToday,
    });
    // Progression + gates. A starved-blocked day gains nothing; a gate that can't be paid clamps
    // position at the boundary (retried daily — the wallet keeps accruing).
    let newPos = position + (starvedToday ? 0 : completes + convertedToday);
    let gateBlockedToday = false;
    for (const b of boundaries) {
      if (passed.has(b) || newPos < b) continue;
      const blocked = payGate(dayCtx);
      if (blocked) {
        gateBlock ??= { day, tier: ti + 1, ...blocked };
        newPos = b;
        gateBlockedToday = true;
        break;
      }
      passed.add(b);
      // Faucets on the tier_advance event fire on the crossing, mirroring the gate drains above —
      // rank-up / level-up reward faucets would otherwise never be counted (counts has no
      // tier_advance key, so the main faucet loop credits them zero forever).
      for (const f of model.faucets ?? []) {
        if (f.per !== "tier_advance") continue;
        const adopt = f.adoption ? val(f.adoption[segment.id] ?? 1) : 1;
        const qty = amountAt(f.amount, ti) * (f.probability ?? 1) * adopt;
        wallets[f.currency] = (wallets[f.currency] ?? 0) + qty;
        dayIncome[f.currency] = (dayIncome[f.currency] ?? 0) + qty;
        if (f.rewardedAd) rewardedToday += (f.probability ?? 1) * adopt;
      }
    }
    // IAP (§3 steps 6–7): ONE modeled purchase/day, gate > pressure > ambient (resolveDayIap).
    const iapUsdToday = resolveDayIap({
      pack,
      propensity,
      ti,
      gateBlockedToday,
      pressurePackArms,
      unmetToday: unmetTodayFlag,
      wallets,
      runs,
    });
    spendUsd += iapUsdToday;
    // Ads + revenue.
    const interstitials = sessions * (ads.interstitialPerSession ?? 0);
    totInterstitials += interstitials;
    totRewarded += rewardedToday;
    dailyRevenue.push(
      iapUsdToday +
        (interstitials * val(ads.ecpmUsd ?? 0)) / 1000 +
        (rewardedToday * val(ads.rewardedEcpmUsd ?? 0)) / 1000,
    );
    // Verdict bookkeeping.
    starvedRun = starvedToday ? starvedRun + 1 : 0;
    if (starvedRun >= thresholds.starvedDays)
      addFinding(
        "starved",
        day,
        ti + 1,
        `${starvedCurrency} at 0 blocked progression ${starvedRun} consecutive days`,
      );
    const nextBoundary = boundaries.find((b) => !passed.has(b));
    let minutesToNext = null;
    if (gateBlockedToday) {
      const cur = gateBlock.currency;
      const net = (dayIncome[cur] ?? 0) - (mandatorySpend[cur] ?? 0);
      const deficit = gateBlock.cost - (wallets[cur] ?? 0);
      minutesToNext =
        net > 1e-9
          ? (Math.max(0, deficit) / net) * minutes
          : pack && propensity > 0
            ? Math.max(1, Math.round(1 / propensity)) * minutes
            : Infinity;
    } else if (nextBoundary !== undefined) {
      // Levels remaining / winRate = attempts needed; x minutes-per-attempt = active minutes.
      minutesToNext = ((nextBoundary - newPos) / Math.max(winRate, 1e-6)) * mpa;
    }
    const grindToday = minutesToNext !== null && minutesToNext > grindWallMinutes;
    if (grindToday)
      addFinding(
        "grind-wall",
        day,
        ti + 1,
        `expected ${Number.isFinite(minutesToNext) ? Math.round(minutesToNext) : "unbounded"} active minutes to the next tier (> ${grindWallMinutes})`,
      );
    if (starvedToday || gateBlockedToday) blockedDays++;
    frictionMult *= starvedToday
      ? friction.starved
      : gateBlockedToday || grindToday
        ? friction.grindWall
        : 1;
    frictionMults.push(frictionMult);
    for (const c of model.currencies ?? []) walletsTimeline[c.id].push(round2(wallets[c.id] ?? 0));
    progression.push(round2(newPos));
    spendTimeline.push(round2(spendUsd));
    position = newPos;
  }

  // End-of-horizon checks (paywall / inflationary) live in solvency-report (pure over timelines).
  for (const f of horizonFindings({
    model,
    walletsTimeline,
    gateBlock,
    stillGateBlocked: runs.blockedGateRun > 0,
    hasPack: !!pack,
    endTier: tierAt(position) + 1,
    thresholds,
  }))
    addFinding(f.verdict, f.day, f.tier, f.reason);
  const { retention, ltvUsd } = retentionAndLtv({
    baseline: model.churn?.baseline,
    frictionMults,
    dailyRevenue,
    horizon,
  });
  return {
    wallets: walletsTimeline,
    progression,
    spendTimeline,
    blockedDays,
    spendUsd: round2(spendUsd),
    ltvUsd,
    retention,
    findings,
    inputErrors,
    spendPressure,
    adBreaks: {
      interstitialsPerDay: round2(totInterstitials / horizon),
      rewardedPerDay: round2(totRewarded / horizon),
    },
    ...continuesOutput(continueOn, cont, firstContinuePressureDay, horizon),
    ...capLossOutput(model, capLoss, horizon),
  };
}
