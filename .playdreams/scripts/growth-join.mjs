// growth-join — the PURE half of Dani's UA-economics engine (300-line split, same posture as
// solvency-sim.mjs → solvency-segment.mjs/solvency-report.mjs): the LTV→CPI→ROAS join math and the
// measured-cohort conquest gate. No I/O, no clock of its own (the gate takes an injected one), no
// harness imports beyond the shared benchmark helpers — so growth-review.mjs stays the orchestrator.
// Every export here is re-exported by growth-review.mjs: that module is the public interface.
import { round2, survivalAt, val } from "./solvency-report.mjs";

// Paid blended CPI — organic EXCLUDED always. installShare sums to 1 across paid channels, so this
// is the install-weighted mean Σ installShare×CPI (design §3d step 4; naming locked in §3a).
export function blendedPaidCpi(channels = []) {
  let cpi = 0;
  for (const c of channels) cpi += (c.installShare ?? 0) * val(c.cpiUsd);
  return round2(cpi);
}

// Blended revenue per INSTALL at the evaluation day: share × Σ_d survivalAt(baseline, d) ×
// dailySpend[d] for d = 1..day (capped at horizonDays). The sim's spendTimeline (IAP-basis, day0 = 0,
// length horizon+1) is the cumulative spend of a player who is STILL PLAYING; reading it directly
// assumed 100% retention and overstated LTV against a per-install CPI (I084). Its day-over-day deltas
// are the survivor's daily spend, weighted here by the declared churn baseline. See "Resolved spec
// ambiguity #2" in the plan: the day-N cut is IAP-basis, so for an ads-first game it understates
// LTV — surfaced via `ltvNote` and the separately-reported horizon total, never hidden.
export function ltvAtEvaluationDay(economyVerdict, economyModel, evaluationDay) {
  const horizon = economyVerdict.assumptions?.horizonDays ?? 30;
  const day = Math.min(Math.max(1, Math.round(evaluationDay)), horizon);
  const baseline = economyModel.churn?.baseline;
  let ltv = 0;
  for (const seg of economyModel.segments ?? []) {
    const tl = economyVerdict.perSegment?.[seg.id]?.spendTimeline ?? [];
    let segLtv = 0;
    for (let d = 1; d <= day && d < tl.length; d++)
      segLtv += survivalAt(baseline, d) * ((tl[d] ?? 0) - (tl[d - 1] ?? 0));
    ltv += val(seg.share) * segLtv;
  }
  return round2(ltv);
}

// Basis haircut: gross ⇒ apply netRevenueShare; netOfStore/contributionMargin ⇒ already net, so a
// second haircut would double-discount by the store cut.
export function applyLtvBasis(ltv, basis, netRevenueShare) {
  return basis === "gross" ? round2(ltv * val(netRevenueShare)) : round2(ltv);
}

// The fixed verdict vocabulary over the measured ROAS. Boundaries are INCLUSIVE (>=): a ROAS exactly
// at scalableRoas is scalable, exactly at marginalRoas is marginal.
export function growthVerdictFor(roas, thresholds) {
  if (roas >= thresholds.scalableRoas) return "scalable";
  if (roas >= thresholds.marginalRoas) return "marginal";
  return "underwater";
}

// Measured-cohort conquest gate (design §3d Phase 2). Empty/absent observations reproduce the
// Phase-1 sentinel {eligible:false, blockedBy:["no measured cohort"]}. Otherwise ALL must hold:
// the cohort's channel is DECLARED in acquisition.channels · measured CPI · measured D1/D7 INSIDE
// the model's retentionBands · spend >= minSpend · installs >= minInstalls · freshness (0 <= age <=
// window — a FUTURE date is NOT fresh) · revenue-or-proxy · not over the CPI kill floor · stability
// across >= 1 genuine scalingPolicy budget step: a LATER cohort (by dateRange start / collectedAt)
// whose spend >= the earlier one x budgetStepFactor AND dated >= minDaysBetweenSteps after it, same
// channel. Same-day or higher-spend-first pairs do NOT count — the gate proves sequencing, not just
// magnitude — and a channel that authors no scalingPolicy.minDaysBetweenSteps governs no step at all
// (stepPolicyFor). Parameters live in the model, not doctrine.
//
// The declared-channel rule is load-bearing, not hygiene: an unrecognized channel resolves to NO
// authored scalingPolicy, so it would inherit the most permissive gate there is (budgetStepFactor
// 1.5, minDaysBetweenSteps 0) and two same-day cohorts could open conquest on zero genuine
// budget-step evidence. Channel-id drift (a typo, a rename, a channel measured before it is added to
// the plan) reaches this in normal use, so such cohorts are excluded from the qualifying set AND
// named in blockedBy — the model<->measurement join is incomplete, which is a reason to withhold the
// scale-up advisory, never to silently drop the data.
const inBand = (x, band) =>
  Array.isArray(band) && typeof x === "number" && x >= band[0] && x <= band[1];

// A cohort's temporal anchor: the campaign start (dateRange[0]), else collectedAt. null if unparseable.
function cohortStartMs(c) {
  const d = Array.isArray(c.dateRange) ? c.dateRange[0] : c.collectedAt;
  const t = Date.parse(d);
  return Number.isFinite(t) ? t : null;
}

// The scale-up policy a channel's budget-step check is judged against, or null when the channel
// GOVERNS no step. Two ways to be ungoverned, both fail closed:
//   · the channel is not declared in acquisition.channels at all (FIX-3, defence in depth — the gate
//     already drops those cohorts, but no caller may reach the defaults through this path either);
//   · the channel is declared but authors no `scalingPolicy.minDaysBetweenSteps` (FIX-4). The
//     temporal guard must be AUTHORED, never defaulted: `?? 0` handed a declared-but-unplanned
//     channel the most permissive gate there is, and two SAME-DAY cohorts at a 1.5x bump would open
//     conquest on no sequencing evidence whatsoever — the identical bug class, one layer in.
// Fail-closed rather than schema-required on purpose: this layer is ADVISORY (an authoring gap must
// stay a withheld verdict, never an exit-1 validation error), a positioning-only model with no
// scale-up plan yet must keep validating, and the fix belongs where the evidence is judged.
// `budgetStepFactor` keeps its documented 1.5 default — a declared gap with a defaulted multiple is
// still a genuine, sequenced scale-up; a defaulted gap is not. An EXPLICIT `minDaysBetweenSteps: 0`
// is honoured: gate parameters live in the model, and the sin is inventing the loosest one, not
// respecting one the author signed.
function stepPolicyFor(model, channelId) {
  const declared = model.acquisition?.channels?.find((c) => c.id === channelId);
  if (!declared) return null;
  const gap = val(declared.scalingPolicy?.minDaysBetweenSteps);
  if (typeof gap !== "number" || !Number.isFinite(gap)) return null;
  return {
    step: val(declared.scalingPolicy?.budgetStepFactor) ?? 1.5,
    minGapMs: gap * 86_400_000,
  };
}

function hasBudgetStep(qualifying, model) {
  const byChannel = {};
  for (const c of qualifying) {
    byChannel[c.channel] ??= [];
    byChannel[c.channel].push(c);
  }
  for (const [channel, list] of Object.entries(byChannel)) {
    const pol = stepPolicyFor(model, channel);
    if (!pol) continue; // ungoverned — no evidence, never the permissive default
    const dated = list
      .map((c) => ({ c, t: cohortStartMs(c) }))
      .filter((x) => x.t !== null)
      .sort((a, b) => a.t - b.t);
    for (let i = 0; i < dated.length; i++)
      for (let j = i + 1; j < dated.length; j++)
        if (
          dated[j].c.spendUsd >= dated[i].c.spendUsd * pol.step &&
          dated[j].t - dated[i].t >= pol.minGapMs
        )
          return true; // a genuine later, higher-spend scale-up
  }
  return false;
}

export function conquestGate(growthModel, observations, { now = () => Date.now() } = {}) {
  const cohorts = observations?.cohorts ?? [];
  if (!cohorts.length)
    return { eligible: false, blockedBy: ["no measured cohort"], qualifyingCohorts: [] };
  const a = growthModel.acquisition ?? {};
  const bands = a.retentionBands ?? {};
  const gate = a.conquestGate ?? {};
  const minSpend = gate.minSpendUsd ?? val(a.budget?.scoutUsd) ?? 0;
  const minInstalls = gate.minInstalls ?? 30;
  const freshnessMs = (gate.freshnessDays ?? 30) * 86_400_000;
  const requireRevenue = gate.requireRevenue !== false;
  const maxCpi = val(a.killThresholds?.maxCpiUsd);
  const declaredChannels = new Set((a.channels ?? []).map((c) => c.id));
  const undeclared = [
    ...new Set(cohorts.filter((c) => !declaredChannels.has(c.channel)).map((c) => c.channel)),
  ];
  const nowMs = now();
  // A future collectedAt would otherwise pass (negative age <= window) — reject it explicitly.
  const fresh = (c) => {
    const ageMs = nowMs - Date.parse(c.collectedAt);
    return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= freshnessMs;
  };
  const qualifying = cohorts.filter(
    (c) =>
      declaredChannels.has(c.channel) &&
      typeof c.cpiUsd === "number" &&
      inBand(c.d1, bands.d1) &&
      inBand(c.d7, bands.d7) &&
      c.spendUsd >= minSpend &&
      c.installs >= minInstalls &&
      fresh(c) &&
      (!requireRevenue || typeof c.revenueUsd === "number" || c.revenueIsProxy === true) &&
      (maxCpi == null || c.cpiUsd <= maxCpi),
  );
  const blockedBy = [];
  if (undeclared.length)
    blockedBy.push(
      `cohorts measured on undeclared channel(s) ${undeclared.map((c) => `"${c}"`).join(", ")} — not in acquisition.channels, so they carry no scalingPolicy and count as no evidence; declare the channel or correct the cohort`,
    );
  if (!qualifying.length)
    blockedBy.push("no cohort satisfies CPI + retention-band + sample + freshness + revenue");
  else {
    // Declared channels that author no temporal guard: their cohorts are sound measurement, but the
    // MODEL cannot say what a genuine step is for them, so they carry no scale-up evidence. Named,
    // never silently dropped — the fix is one authored field.
    const ungoverned = [
      ...new Set(qualifying.map((c) => c.channel).filter((id) => !stepPolicyFor(growthModel, id))),
    ];
    if (ungoverned.length)
      blockedBy.push(
        `declared channel(s) ${ungoverned.map((c) => `"${c}"`).join(", ")} author no scalingPolicy.minDaysBetweenSteps — the budget-step temporal guard cannot be defaulted, so their cohorts are no scale-up evidence; author scalingPolicy on the channel`,
      );
    if (!hasBudgetStep(qualifying, growthModel))
      blockedBy.push("no stable cohort pair across a scalingPolicy budget step");
  }
  return {
    eligible: blockedBy.length === 0,
    blockedBy,
    qualifyingCohorts: qualifying.map((c) => c.id),
  };
}
