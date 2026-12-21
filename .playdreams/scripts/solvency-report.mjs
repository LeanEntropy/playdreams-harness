// solvency-report — the pure reporting half of the economy solvency simulator (T2 split, 300-line
// cap): benchmark normalization, the assumption-modeled retention curve, the monetization read, the
// REQUIRED sensitivity pass (one-at-a-time low/base/high — the credibility layer), the provenance
// summary, and the epistemically-worded verdict summary. Imports NOTHING from solvency-sim.mjs —
// the sensitivity pass takes an injected run function, so the dependency points one way (sim ->
// report). Epistemology is enforced in the output strings here: LTV is always "modeled relative LTV
// under declared assumptions"; retention is always "assumption-modeled" — NEVER a forecast.
import { benchmarkEntries } from "./economy-validate.mjs";

// Shared defaults + severity order (advisory knobs — per-project/genre tunable, never doctrine).
export const DEFAULT_THRESHOLDS = { starvedDays: 2, inflationMultiple: 20 };
export const DEFAULT_GRIND_WALL_MINUTES = 240;
export const DEFAULT_FRICTION = { grindWall: 0.97, starved: 0.9 };
export const SEVERITY = { paywall: 1, starved: 2, "grind-wall": 3, inflationary: 4 };
export const round2 = (x) => Math.round(x * 100) / 100;
export const round3 = (x) => Math.round(x * 1000) / 1000;

// A benchmark-class field is `number` or `{value, source, note?}` — normalize to the number.
export const val = (x) => (typeof x === "object" && x !== null ? x.value : x);

// Scale a benchmark by `factor`, preserving the provenance wrapper (used by sensitivity variants).
export const scaleBenchmark = (x, factor, clampMax) => {
  const scaled = clampMax === undefined ? val(x) * factor : Math.min(clampMax, val(x) * factor);
  return typeof x === "object" && x !== null ? { ...x, value: scaled } : scaled;
};

// Piecewise-exponential daily survival through the declared (1,d1) (7,d7) (30,d30) retention
// points; extrapolates beyond day 30 with the last segment's decay rate. survival(0) = 1.
export function survivalAt(baseline, day) {
  const d1 = val(baseline?.d1 ?? 0.45);
  const d7 = val(baseline?.d7 ?? 0.2);
  const d30 = val(baseline?.d30 ?? 0.08);
  if (day <= 0) return 1;
  if (day <= 1) return d1 ** day;
  if (day <= 7) return d1 * (d7 / d1) ** ((day - 1) / 6);
  return d7 * (d30 / d7) ** ((day - 7) / 23);
}

// Retention + LTV tail computed from a segment's friction timeline and daily revenue. Retention is
// ALWAYS "assumption-modeled" (declared baseline x friction), never a forecast; LTV is the survival-
// weighted revenue sum — "modeled relative LTV under declared assumptions".
export function retentionAndLtv({ baseline, frictionMults, dailyRevenue, horizon }) {
  const retDay = (d) =>
    round3(survivalAt(baseline, d) * (frictionMults[Math.min(d, horizon)] ?? 1));
  let ltvUsd = 0;
  for (let d = 1; d <= horizon; d++)
    ltvUsd += survivalAt(baseline, d) * frictionMults[d] * dailyRevenue[d - 1];
  return { retention: { d1: retDay(1), d7: retDay(7), d30: retDay(30) }, ltvUsd: round2(ltvUsd) };
}

// End-of-horizon checks (pure, over the finished timelines). Paywall: a no-IAP segment still
// gate-blocked at horizon end with a flat wallet in the gate currency can NEVER afford the required
// drain. Inflationary: end balance >= multiple x the largest drain price (or no sink at all) and
// still trending up — the sinks are meaningless. Returns [{verdict, day, tier, reason}].
export function horizonFindings({
  model,
  walletsTimeline,
  gateBlock,
  stillGateBlocked,
  hasPack,
  endTier,
  thresholds,
}) {
  const out = [];
  // A drain's largest price for the inflationary sink check: a { byTier } amount takes its schedule
  // max (so a per-tier schedule never NaNs the check); a plain benchmark falls through to val().
  const drainMax = (d) =>
    d.amount && typeof d.amount === "object" && Array.isArray(d.amount.byTier)
      ? Math.max(0, ...d.amount.byTier.map(val))
      : val(d.amount);
  if (gateBlock && stillGateBlocked && !hasPack) {
    const series = walletsTimeline[gateBlock.currency] ?? [0, 0];
    const netTail = series[series.length - 1] - series[series.length - 2];
    if (netTail <= 1e-9)
      out.push({
        verdict: "paywall",
        day: gateBlock.day,
        tier: gateBlock.tier,
        reason: `required ${gateBlock.currency} gate (${gateBlock.cost}) is never affordable from faucet income`,
      });
  }
  for (const c of model.currencies ?? []) {
    const series = walletsTimeline[c.id];
    const final = series[series.length - 1];
    const largestDrain = Math.max(
      0,
      ...(model.drains ?? []).filter((d) => d.currency === c.id).map(drainMax),
    );
    const trendUp = final > series[Math.floor((series.length - 1) * 0.75)];
    if (
      final > 0 &&
      trendUp &&
      (largestDrain === 0 || final >= thresholds.inflationMultiple * largestDrain)
    )
      out.push({
        verdict: "inflationary",
        day: series.length - 1,
        tier: endTier,
        reason: `${c.id} ends at ${Math.round(final)}${largestDrain > 0 ? ` (>= ${thresholds.inflationMultiple}x its largest drain, ${largestDrain})` : " with no sink"} and still trending up`,
      });
  }
  return out;
}

// Monetization read over the per-segment sim results. `ltvShape` is the RELATIVE shape across
// segments (max-normalized) — reported strictly as "modeled relative LTV under declared assumptions".
export function monetizationRead(model, perSegment) {
  const spendPressure = [];
  const adBreaks = {};
  const sessionsToFirstPurchase = {};
  const ltvShape = {};
  // continueRead (§3): the MODELED starve point per segment — printed next to the doctrine "the
  // starve point is a DESIGNED number" so Civi compares designed vs modeled. Present only when the
  // continue machinery engaged (a segment carries a `continues` block), so rider-free models are
  // byte-identical to today's monetization read.
  const continueRead = {};
  let maxLtv = 0;
  for (const [id, seg] of Object.entries(perSegment)) {
    spendPressure.push(...seg.spendPressure);
    adBreaks[id] = seg.adBreaks;
    if (seg.continues) continueRead[id] = { firstPressureDay: seg.continues.firstPressureDay };
    maxLtv = Math.max(maxLtv, seg.ltvUsd);
  }
  for (const s of model.segments ?? []) {
    const p = s.iap ? val(s.iap.propensityPerDay) : 0;
    sessionsToFirstPurchase[s.id] =
      p > 0 ? Math.round((val(s.sessionsPerDay) / p) * 10) / 10 : null;
    ltvShape[s.id] = maxLtv > 0 ? Math.round((perSegment[s.id].ltvUsd / maxLtv) * 1000) / 1000 : 0;
  }
  spendPressure.sort((a, b) => a.day - b.day || String(a.segment).localeCompare(String(b.segment)));
  return {
    spendPressure,
    adBreaks,
    sessionsToFirstPurchase,
    ltvShape,
    ...(Object.keys(continueRead).length ? { continueRead } : {}),
  };
}

// The REQUIRED sensitivity pass: one-at-a-time low/base/high on the sensitive assumptions
// (sessions/win-rate/conversion), 2n+1 deterministic runs. `run(model) -> {verdict, ltvUsd}` is
// injected by solvency-sim. Flags every verdict flip point — a verdict that flips IS the finding.
export const DEFAULT_BANDS = {
  sessionsPerDay: 0.2,
  winRate: 0.15,
  propensityPerDay: 0.3,
  continueAcceptRate: 0.3,
};

// The three always-present one-at-a-time variant mutators. variantsFor(model) adds a fourth,
// continueAcceptRate, ONLY when a continue-offer rider drain exists — so a rider-free model keeps
// today's exact 2n+1 shape (no noise rows). Both sensitivityPass AND the Monte-Carlo pass
// (solvency-monte.mjs) consume variantsFor — they must jitter the SAME set, in the same order.
const BASE_VARIANTS = {
  sessionsPerDay: (m, f) => {
    for (const s of m.segments ?? []) s.sessionsPerDay = scaleBenchmark(s.sessionsPerDay, f);
  },
  winRate: (m, f) => {
    for (const t of m.progression?.tiers ?? []) t.winRate = scaleBenchmark(t.winRate, f, 1);
  },
  propensityPerDay: (m, f) => {
    for (const s of m.segments ?? [])
      if (s.iap) s.iap.propensityPerDay = scaleBenchmark(s.iap.propensityPerDay, f);
  },
};

export function variantsFor(model) {
  if (!(model?.drains ?? []).some((d) => d.continueOffer)) return BASE_VARIANTS;
  return {
    ...BASE_VARIANTS,
    // Scales the acceptRate (= probability) of every rider drain, clamped to 1. Near-win conversion
    // is the highest-variance monetization assumption — a verdict flip under it IS the finding.
    continueAcceptRate: (m, f) => {
      for (const d of m.drains ?? [])
        if (d.continueOffer && d.probability !== undefined)
          d.probability = scaleBenchmark(d.probability, f, 1);
    },
  };
}

export function sensitivityPass(model, run, bands = {}) {
  const b = { ...DEFAULT_BANDS, ...(model.sensitivity ?? {}), ...bands };
  const base = run(model);
  const out = [];
  for (const [param, mutate] of Object.entries(variantsFor(model))) {
    const at = (factor) => {
      const variant = structuredClone(model);
      mutate(variant, factor);
      const r = run(variant);
      return { verdict: r.verdict, ltvUsd: r.ltvUsd };
    };
    const low = at(1 - b[param]);
    const high = at(1 + b[param]);
    const flips = [];
    if (low.verdict !== base.verdict)
      flips.push(`${param} -${Math.round(b[param] * 100)}% -> ${low.verdict}`);
    if (high.verdict !== base.verdict)
      flips.push(`${param} +${Math.round(b[param] * 100)}% -> ${high.verdict}`);
    out.push({
      param,
      band: b[param],
      low,
      base: { verdict: base.verdict, ltvUsd: base.ltvUsd },
      high,
      verdictStable: flips.length === 0,
      flips,
    });
  }
  return out;
}

// Provenance summary — the epistemology read. Bare numbers count as "assumption" AND are listed as
// unlabeled (authoritative-looking output from unlabeled constants is the failure mode this prevents).
export function provenanceSummary(model) {
  const out = { direct: 0, "genre-guide": 0, assumption: 0, unlabeled: [] };
  for (const { path, value } of benchmarkEntries(model)) {
    if (typeof value === "number") {
      out.assumption++;
      out.unlabeled.push(path);
    } else {
      out[value?.source ?? "assumption"]++;
    }
  }
  return out;
}

// One-paragraph digest carrying the epistemic labels VERBATIM (asserted in tests): "modeled
// relative LTV under declared assumptions" and "assumption-modeled retention" — never "forecast".
export function buildSummary({ verdict, findings, sensitivity, provenance, horizonDays }) {
  const parts = [];
  parts.push(
    `Overall verdict over a D1/D${Math.min(7, horizonDays)}/D${horizonDays} horizon: ${verdict}.`,
  );
  if (findings.length) {
    const f = findings
      .map((x) => `${x.segment}: ${x.verdict} at day ${x.at.day} (${x.reason})`)
      .join("; ");
    parts.push(`Findings — ${f}.`);
  } else {
    parts.push("No findings — every segment's trajectory stays solvent.");
  }
  const flips = sensitivity.flatMap((s) => s.flips);
  parts.push(
    flips.length
      ? `Sensitivity: verdict FLIPS under bands — ${flips.join("; ")} (the flip is itself the finding).`
      : "Sensitivity: the verdict is stable across all low/base/high bands.",
  );
  parts.push(
    `Provenance: ${provenance.direct} direct, ${provenance["genre-guide"]} genre-guide, ${provenance.assumption} assumption${provenance.unlabeled.length ? ` (${provenance.unlabeled.length} unlabeled — treated as assumption)` : ""}.`,
  );
  parts.push(
    "Epistemics: LTV figures are modeled relative LTV under declared assumptions, for comparing tunings only; retention is assumption-modeled retention (the declared D1/D7/D30 baseline), never a market prediction. EV trajectories catch starvation, source/sink imbalance, impossible gates, and crude grind walls — they do not measure real players.",
  );
  return parts.join(" ");
}
