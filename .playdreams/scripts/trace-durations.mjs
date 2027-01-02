#!/usr/bin/env node
// trace-durations — what a `kind: duration` claim must CARRY before it may be
// scored at all, and whether it may be GATED on at all. Shared by
// trace-validate.mjs (authoring discipline) and conformance-compare.mjs (the
// verdict), so the two can never disagree about what a duration claim is.
//
// FIX 1 — REGION BINDING. A detector timed the TRAY region's luminance transit
// at 0.269 s; the claim it fed was named for the TILE FLIGHT, truly 0.560 s.
// Exactly 2x wrong, tight distribution, `confidence: medium`, and green across
// the board. No tolerance detects an error of REFERENCE — WHICH physical event
// the number names — so the control has to be structural: a duration claim
// declares the pixel region it was measured from and the signal edges that
// bounded it, or it is `untestable`. Never `pass`.
//
// FIX 2 — THE PERCEPTUAL FLOOR, AND THE END OF SHORT-DURATION GATING.
// (2026-08-04, director correction. Supersedes the capture-aware model below,
// which is deleted rather than retuned.)
//
// The director set the threshold that matters: "no one cares about a 0.29 s gap
// either. don't treat anything below 0.5 s gap." Every control this file used to
// carry was built to resolve differences an order of magnitude under that — a
// 1.5-frame quantisation term (62 ms at 24 fps), a 3-frame resolvability floor,
// an 8 % relative band chosen to fail BEFORE a human could tell. All of it
// existed to make a machine argue about milliseconds nobody would notice, and
// all of it is gone.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// ── the floor ────────────────────────────────────────────────────────────────
//
// PERCEPTUAL_FLOOR_S = 0.5. An absolute error under half a second in an
// animation beat is not a defect: nobody notices it and nobody cares. This is a
// DIRECTOR-SET product threshold, not a measurement-derived one, and it is the
// only reason any of the numbers below take the values they do.
export const PERCEPTUAL_FLOOR_S = 0.5;

// p = 0.15 OF THE CLAIMED DURATION, because a flat 0.5 s is too TIGHT on a long
// beat: on a 10 s sequence it is 5 %, a difference no player could see. Duration
// discrimination is Weber-like — roughly 10-20 % across the range — so the
// relative term is set at the middle of that band rather than deliberately
// inside its low end, which is what the old p = 0.08 did. The tolerance is
// max(floor, p*d), so the floor governs short beats and the relative term takes
// over above d = 0.5/0.15 = 3.33 s.
export const TOLERANCE_RELATIVE_P = 0.15;

// ── the gating cutoff, derived ───────────────────────────────────────────────
//
// A 0.5 s window on a 0.56 s claim admits everything from 0.06 s to 1.06 s. That
// is not a strict gate or a lax one; it is not a gate. So the question is not
// "what tolerance" but "at what claim length does a 0.5 s window still decide
// anything", and it has an arithmetic answer.
//
// To FAIL an implementation that is off by a factor r, the tolerance must be
// under |r-1|*d. With tolerance = 0.5 s the smallest wrongness a claim of length
// d can catch is 1 + 0.5/d:
//   * d <= 0.5 s — the window covers the whole claim, so a build that skips the
//     animation ENTIRELY passes. Total vacuity;
//   * d = 1.0 s — nothing under 1.5x wrong can fail;
//   * d = 1.5 s — 1.33x, a third too slow.
// A third too slow is the mildest error anyone would still call the wrong feel,
// so GATING_MIN_CLAIM_S is the shortest claim at which a 0.5 s window can catch
// one. Below it the gate degrades continuously into a smoke alarm and then into
// nothing at all.
//
// Below the cutoff a duration claim is MEASURED AND REPORTED, never passed or
// failed. The measurement is free and now genuine, and a wild outlier still
// surfaces — only the pass/fail theatre goes.
export const GATING_MIN_CLAIM_S = 1.5;

// A measurement that disagrees with its claim by 3x or more is reported as an
// OUTLIER even below the gating cutoff. No threshold argument excuses a 3 s
// flight against a 0.5 s claim: that is not a perception question, it is a
// broken build or a mislabelled claim. It is surfaced, not blocking — below the
// cutoff nothing blocks, by construction.
export const OUTLIER_RATIO = 3;

// MAX_TOTAL_RELATIVE is the discrimination invariant, kept: a tolerance wider
// than half the claimed duration cannot distinguish a correct implementation
// from a 2x-wrong one. It applies ONLY to gated claims — below the cutoff the
// invariant is violated by construction, which is precisely what the cutoff
// says out loud — and above it the defaults never reach it (33 % at the cutoff,
// falling from there). It survives solely as the guard that an override of `p`
// cannot buy a window nothing could fail.
export const MAX_TOTAL_RELATIVE = 0.5;

// Bumped whenever any constant above changes. It is hashed into the frozen release contract, so a
// tolerance policy edited after a conformance pass invalidates that pass instead of silently
// re-grading it. v3 = the perceptual floor; v2 was the capture-aware model.
export const TOLERANCE_POLICY_VERSION = 3;

const r4 = (n) => Number(n.toFixed(4));

// max(PERCEPTUAL_FLOOR_S, p * claimedDuration).
//
// No frame term: at 24 fps the old k = 1.5 term was 62 ms, an eighth of the
// floor, and could never decide anything. No declared per-claim widening: its
// only honest use was conceding measurement noise, which the calibration put at
// 10-32 ms — the floor now absorbs fifteen times the worst of it, and every
// admissible widening was already capped at 0.5 s, so no declared value could
// move this window even if the path were kept. A narrowing was always ignored.
export function durationTolerance(claimedS, opts = {}) {
  const p = opts.p ?? TOLERANCE_RELATIVE_P;
  const floorS = opts.floorS ?? PERCEPTUAL_FLOOR_S;
  const claimed = Math.max(0, Number(claimedS) || 0);
  const relativeTermS = claimed * p;
  const toleranceS = Math.max(floorS, relativeTermS);
  // The discrimination invariant, so an override of p cannot slip past it. Only
  // GATED claims are held to it: below the cutoff every window exceeds half its
  // claim, and that is the cutoff's whole point rather than a contract defect.
  const gatedHere = claimed >= (opts.cutoffS ?? GATING_MIN_CLAIM_S) - 1e-9;
  const refusal =
    gatedHere && claimed > 0 && toleranceS > claimed * MAX_TOTAL_RELATIVE + 1e-12
      ? "tolerance-exceeds-discrimination-limit"
      : null;
  return {
    toleranceS: r4(toleranceS),
    floorTermS: r4(floorS),
    relativeTermS: r4(relativeTermS),
    refusal,
    dominant: relativeTermS > floorS ? "relative" : "floor",
    p,
  };
}

// May this claim be gated on at all, or only measured? The cutoff derivation
// lives on GATING_MIN_CLAIM_S; this reports it per claim so a row can say why.
export function durationGating(claimedS, opts = {}) {
  const cutoffS = opts.cutoffS ?? GATING_MIN_CLAIM_S;
  const claimed = Math.max(0, Number(claimedS) || 0);
  const gated = claimed >= cutoffS - 1e-9;
  const tol = durationTolerance(claimed, opts).toleranceS;
  return {
    gated,
    cutoffS,
    // The smallest wrongness factor a pass/fail on this claim could catch. At the
    // cutoff it is 1.33; below it, it climbs past 2 and then past infinity.
    minErrorFactorCaught: claimed > 0 ? r4(1 + tol / claimed) : null,
    reason: gated
      ? null
      : `claimed ${(claimed * 1000).toFixed(0)} ms is under the ${(cutoffS * 1000).toFixed(0)} ms gating cutoff: a ${(tol * 1000).toFixed(0)} ms window on it could not fail an implementation less than ${claimed > 0 ? (1 + tol / claimed).toFixed(2) : "?"}x wrong, so it is measured and reported rather than passed or failed`,
  };
}

// A disagreement no threshold argument excuses, checked below the cutoff too.
export function durationOutlier(claimedS, observedS, opts = {}) {
  const ratioLimit = opts.ratio ?? OUTLIER_RATIO;
  const claimed = Number(claimedS);
  const observed = Number(observedS);
  if (!(claimed > 0) || !Number.isFinite(observed) || observed < 0)
    return { outlier: false, ratio: null, ratioLimit };
  const ratio = observed > claimed ? observed / claimed : claimed / Math.max(observed, 1e-9);
  return { outlier: ratio >= ratioLimit, ratio: r4(ratio), ratioLimit };
}

// ── the subject/region consistency check ─────────────────────────────────────
//
// WHAT IT CATCHES. Full semantic adjudication of "does this number name this
// event" is not mechanizable. The concrete failure the calibration hit is: a
// claim named for a MOVING subject (`anim.tileToTray`, "tile travels to the
// tray") whose measured region is the DESTINATION alone. That is decidable — the
// subject is outside the box for most of the interval, so the measurement can
// only be timing the tail of the motion, not the motion.
//
// WHAT IT CANNOT CATCH, and this list is the honest part:
//   * WRONG EDGES INSIDE THE RIGHT REGION. FEEL-004 in the same calibration was
//     also 2x wrong — region `tray`, subject "matched pair clear", both agreeing
//     — because the detector folded the lift and spring-apart beats into the
//     preceding plateau and timed only collide+burst. Same magnitude of error,
//     invisible here. Only ground truth or a human side-by-side finds it.
//   * A PLAUSIBLE LABEL ON THE WRONG BOX. Nothing here reads pixels; a region
//     labelled "tray" whose coordinates are the HUD passes every check.
//   * A CONTAMINATED REGION. The right box around the right subject, whose
//     signal is actually produced by an overlapping element.
//   * SYNONYMS. The subject's destination is "tray" and the region is labelled
//     "shelf": token matching sees no relation and stays silent.
//   * A LABEL WITH ONE EXTRA WORD. The rule fires only when the label names the
//     destination and NOTHING else (bar a short filler list), so "tray only"
//     silences it. That direction is deliberate — a region genuinely covering
//     the subject's path names more than the destination — but it means an
//     imprecise label defeats the check.
// It is a tripwire on one specific, repeatable mistake, not a semantic judge.
const MOTION_VERBS =
  /\b(flight|fly|flies|flying|flew|travels?|travell?ing|arrival|arrives?|slides?|sliding|moves?|moving|throws?|thrown|launch(?:es|ed)?|drops?|falls?|falling|floats?|floating|returns?|sweeps?)\b/i;

export function normalizeTokens(s) {
  return String(s ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// A source -> destination pair, if the claim's own name declares one.
export function motionEndpoints(field, statement = "") {
  const leaf = String(field ?? "")
    .split(".")
    .pop();
  const camel = String(leaf ?? "").match(/^([a-z][a-z0-9]*)To([A-Z][A-Za-z0-9]*)$/);
  if (camel) return { from: camel[1].toLowerCase(), to: camel[2].toLowerCase(), via: "field" };
  const prose = String(statement ?? "").match(
    /\b([a-z]+)\s+(?:\w+\s+)?(?:to|into|onto)\s+(?:the\s+)?([a-z]+)\b/i,
  );
  if (prose) return { from: prose[1].toLowerCase(), to: prose[2].toLowerCase(), via: "statement" };
  return null;
}

// Structural words that carry no spatial meaning, so "tray zone" and "tray" are
// the same region for this purpose while "board and tray" is not.
const LABEL_FILLER = new Set([
  "a",
  "and",
  "area",
  "box",
  "crop",
  "hud",
  "plus",
  "rect",
  "region",
  "the",
  "to",
  "ui",
  "zone",
]);

// True when the label names the destination AND NOTHING ELSE — the signature of
// a moving subject timed inside the box it ends up in. A region that genuinely
// covers the path names more than its endpoint.
export function labelsDestinationOnly(label, destination) {
  const meaningful = normalizeTokens(label).filter((t) => !LABEL_FILLER.has(t));
  if (!meaningful.length) return false;
  const dest = new Set(normalizeTokens(destination));
  return meaningful.every((t) => dest.has(t));
}

export function isRegion(r) {
  return !!(
    r &&
    typeof r.label === "string" &&
    r.label.trim() &&
    [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)) &&
    r.w > 0 &&
    r.h > 0
  );
}

// The whole precondition: region present, edges declared, subject consistent
// with the region. `ok: false` means the claim is UNTESTABLE, never a pass.
export function regionBinding(claim = {}, expect = {}) {
  const region = expect.measuredRegion ?? claim.measuredRegion ?? null;
  const edges = expect.edges ?? claim.edges ?? null;
  const field = expect.field ?? claim.field ?? "";
  const statement = claim.statement ?? "";
  if (!isRegion(region))
    return {
      ok: false,
      code: "no-region",
      region: null,
      detail:
        "declares no measured region (bounding box + label), so nothing says WHICH event in the frame this number timed — untestable, which is not a pass",
    };
  if (!edges?.start || !edges?.end)
    return {
      ok: false,
      code: "no-edges",
      region,
      detail: `declares no event edges: what signal opened and closed the interval measured in "${region.label}" is unrecorded — untestable, which is not a pass`,
    };
  const endpoints = motionEndpoints(field, statement);
  if (endpoints && labelsDestinationOnly(region.label, endpoints.to))
    return {
      ok: false,
      code: "subject-region-mismatch",
      region,
      endpoints,
      detail: `names a subject moving ${endpoints.from} -> ${endpoints.to} but was measured entirely inside "${region.label}", the DESTINATION: the subject is outside that box for most of the interval, so this times the arrival, not the ${endpoints.from}-to-${endpoints.to} motion. Re-measure over a region covering the path, or rename the claim to the event actually measured`,
    };
  if (!endpoints && MOTION_VERBS.test(`${field} ${statement}`))
    return {
      ok: true,
      code: "motion-subject-unbounded-region",
      region,
      warning: `names a moving subject but declares no source/destination, so the region "${region.label}" cannot be checked against the subject's path — confirm by eye that the subject stays inside it`,
    };
  return { ok: true, code: null, region };
}

// CLI: is a claim of this length gated at all, and how wide is its window?
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const claimedS = Number(process.argv[2]);
  if (!(claimedS > 0)) {
    console.error("usage: trace-durations.mjs <claimedDurationS>");
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        claimedS,
        policyVersion: TOLERANCE_POLICY_VERSION,
        gating: durationGating(claimedS),
        tolerance: durationTolerance(claimedS),
      },
      null,
      2,
    ),
  );
}
