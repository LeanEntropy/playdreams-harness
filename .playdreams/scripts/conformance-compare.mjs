#!/usr/bin/env node
// conformance-compare — Layer C of the gameplay fidelity oracle (plan v2 §5.1,
// §5.2). PURE comparison of an observed run against the reference trace under the
// trace's own declared tolerances. The seeded headless replay that PRODUCES the
// observed run (conformance-run.mjs) is I4 and is not this file's job; this is
// the part that decides, and it decides the same way whether the observations
// came from a replay, a device run, or — as in the I2 calibration — from reading
// the ground-truth constants out of a source tree we own.
//
// The three rules that make the verdict mean something (§5.2):
//   1. `state-transition` and `outcome` claims are RULES: exact, no tolerance.
//   2. `duration` claims must be REGION-BOUND on the trace side and OBSERVED on
//      the build side to be scored at all — and are GATED only above
//      GATING_MIN_CLAIM_S, because a 0.5 s perceptual floor on a shorter beat
//      cannot fail anything. Below it they are `measured`: reported, never
//      graded. See trace-durations.mjs for both controls, and
//      duration-evidence.mjs for why a declared config constant is not evidence.
//   3. `input-lockout` is compared as an UPPER BOUND — ours <= the reference's
//      measured bound — because the footage-derived value always was one.
// `untestable` (the claim carries too little to decide) counts against coverage,
// never counts as a pass, and BLOCKS a load-bearing claim. `measured` also never
// counts as coverage, and never blocks — the gate declined to decide it.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { evidenceSourceOf, readDurationEvidence } from "./duration-evidence.mjs";
import {
  durationGating,
  durationOutlier,
  durationTolerance,
  regionBinding,
} from "./trace-durations.mjs";

// `measured` (2026-08-04 director correction) is a duration claim shorter than
// GATING_MIN_CLAIM_S: the build's value was observed and is reported, but a
// 0.5 s window on a sub-1.5 s beat could not fail anything under a doubling, so
// there is no pass and no fail to give. It never blocks and it is never counted
// as decided — a number you can read, not a verdict you can lean on.
//
// `unresolvable` survives from the 2026-08-03 review as the guard against a
// tolerance override wide enough to be unfailable. `unresolvable-at-capture-rate`
// is DELETED: it existed because 3 frames at 24 fps was 124 ms, and nothing is
// capture-limited when the threshold that matters is 0.5 s (twelve frames).
export const VERDICTS = ["pass", "fail", "measured", "untestable", "unresolvable"];

// Evidence must be a real number to be evidence. A NaN, an Infinity or a negative
// time is MALFORMED — it is not "missing" (which would be `untestable`, blameless)
// and it must never reach a comparison, where NaN silently satisfies nothing and
// Infinity silently satisfies an upper bound.
const finiteNonNegative = (v) => Number.isFinite(v) && v >= 0;

// Deep structural equality for outcome values. Objects compare key-by-key so a
// claim can assert a shape ({base, increment}) and not just a scalar.
export function exactEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => exactEqual(a[k], b[k]));
}

// One expectation against one observation. `observed === undefined` is NOT a
// failure and NOT a pass: the build did not expose the assertion, which is its
// own verdict and its own kind of problem. `context` carries the CLAIM (durations
// resolve their region, edges and capture rate from it) and the trace-level
// capture rate used when the claim does not carry its own.
// `_tolerances` is the trace's own declared tolerance block. It is UNREAD since the
// 0.5 s perceptual floor: `tolerances.durationS` used to widen (never narrow) the
// duration window, and no declared value can move a window whose floor already
// exceeds every cap the policy ever allowed. The parameter stays for arity and
// because the block is still hashed into the frozen contract, but nothing reads it.
export function compareExpectation(expect, observed, _tolerances = {}, context = {}) {
  const claimId = expect.claimId;
  const base = { claimId, kind: expect.kind };
  if (observed === undefined || observed === null)
    return {
      ...base,
      verdict: "untestable",
      detail: `${claimId}: the run exposes no value for ${expect.field ?? expect.kind} — untestable, which is not a pass`,
    };
  if (expect.kind === "state-transition") {
    // FINDING #2. The adapter used to fill a missing `state_from` from the
    // EXPECTATION, and a missing timestamp used to satisfy the deadline — so
    // "A -> B by 50 ms" passed on a build that exposed nothing but `state = B`.
    // Every field the assertion needs must come from the BUILD, and its absence
    // is `untestable`: the oracle never supplies its own answer.
    if (observed.from === undefined || observed.from === null)
      return {
        ...base,
        verdict: "untestable",
        expected: `${expect.from} -> ${expect.to}`,
        detail: `${claimId}: the build exposed no source state (state_from), so which transition happened is unknown — untestable, and the expected value is never substituted for it`,
      };
    if (expect.byS != null && (observed.atS === undefined || observed.atS === null))
      return {
        ...base,
        verdict: "untestable",
        expected: `${expect.from} -> ${expect.to} by ${expect.byS}s`,
        detail: `${claimId}: the claim carries a ${expect.byS}s deadline but the build exposed no state_at_s — a missing timestamp has never met a deadline`,
      };
    if (expect.byS != null && !finiteNonNegative(Number(observed.atS)))
      return {
        ...base,
        verdict: "fail",
        expected: `${expect.from} -> ${expect.to} by ${expect.byS}s`,
        actual: observed.atS,
        detail: `${claimId}: state_at_s is "${observed.atS}" — malformed evidence is a failure, not a tolerance`,
      };
    const ok = observed.from === expect.from && observed.to === expect.to;
    const inTime = expect.byS == null || Number(observed.atS) <= expect.byS + 1e-9;
    return {
      ...base,
      verdict: ok && inTime ? "pass" : "fail",
      expected: `${expect.from} -> ${expect.to}${expect.byS != null ? ` by ${expect.byS}s` : ""}`,
      actual: `${observed.from} -> ${observed.to}${observed.atS != null ? ` at ${observed.atS}s` : ""}`,
      detail:
        ok && inTime
          ? null
          : `${claimId}: state transition mismatch — rules are exact, there is no tolerance here`,
    };
  }
  if (expect.kind === "outcome") {
    const ok = exactEqual(observed.value ?? observed, expect.value);
    return {
      ...base,
      verdict: ok ? "pass" : "fail",
      expected: expect.value,
      actual: observed.value ?? observed,
      detail: ok
        ? null
        : `${claimId}: outcome ${expect.field ?? ""} is a rule and must match exactly`,
    };
  }
  if (expect.kind === "duration") {
    const claim = context.claim ?? {};
    // FIX 1: no region (or no edges, or a region inconsistent with the subject)
    // means the number is not bound to an event, so it cannot be scored at all.
    const bind = regionBinding(claim, expect);
    if (!bind.ok)
      return {
        ...base,
        verdict: "untestable",
        regionCode: bind.code,
        measuredRegion: bind.region,
        detail: `${claimId}: ${bind.detail}`,
      };
    // Capture rate is PROVENANCE now, not an input: it says how the reference
    // number was obtained. The tolerance stopped being a function of the frame
    // interval when the threshold became 0.5 s — twelve frames at 24 fps.
    const captureFps = Number(expect.captureFps ?? claim.captureFps ?? context.captureFps) || null;
    // max(0.5 s floor, 15 % of the claim). No frame term, no declared widening.
    const tol = durationTolerance(expect.valueS);
    // The one surviving refusal: a `p` override wide enough that nothing under a
    // 2x error could fail. It is a contract defect, not a measurement limit.
    if (tol.refusal)
      return {
        ...base,
        verdict: "unresolvable",
        expected: expect.valueS,
        tolerance: tol,
        measuredRegion: bind.region,
        toleranceRefusal: tol.refusal,
        detail: `${claimId}: the computed tolerance ${(tol.toleranceS * 1000).toFixed(0)} ms exceeds half the claimed ${(expect.valueS * 1000).toFixed(0)} ms, so it cannot separate a correct implementation from a 2x-wrong one`,
      };
    // THE CIRCULARITY. Everything above grades the TRACE's side of the row; this grades the
    // BUILD's. A duration answered from the build's own configured constant is not a measurement of
    // the build — it is the trace's number handed back, and it passed by construction. Only an
    // observed interval (a named clock, two edges on it, a frame span) may be compared; anything
    // else is `untestable`, which blocks a load-bearing claim and never passes.
    const evSrc = evidenceSourceOf(observed);
    const ev = readDurationEvidence(evSrc.raw, { scenarioEvidence: evSrc.scenarioEvidence });
    if (!ev.ok)
      return {
        ...base,
        verdict: "untestable",
        expected: expect.valueS,
        evidenceCode: ev.code,
        measuredRegion: bind.region,
        detail: `${claimId}: ${ev.detail}`,
      };
    const got = Number(ev.valueS);
    if (!finiteNonNegative(got))
      return {
        ...base,
        verdict: "fail",
        expected: expect.valueS,
        actual: ev.valueS,
        measuredRegion: bind.region,
        detail: `${claimId}: the build exposed "${ev.valueS}" for ${expect.field ?? "duration"} — malformed evidence is a failure, not a tolerance`,
      };
    const delta = Math.abs(got - expect.valueS);
    const gate = durationGating(expect.valueS);
    const outlier = durationOutlier(expect.valueS, got);
    const row = {
      ...base,
      expected: expect.valueS,
      actual: got,
      deltaS: Number(delta.toFixed(4)),
      toleranceS: tol.toleranceS,
      tolerance: tol,
      gating: gate,
      captureFps,
      measuredRegion: bind.region,
      // What the build actually measured, carried into the row so a reader can see the interval a
      // verdict rests on rather than a bare number.
      observedEvidence: {
        source: ev.source,
        startS: Number(ev.startS.toFixed(6)),
        endS: Number(ev.endS.toFixed(6)),
        frames: ev.frames,
      },
      regionWarning: bind.warning ?? null,
      relativeError: expect.valueS ? Number((delta / expect.valueS).toFixed(4)) : null,
      outlier: outlier.outlier,
      outlierRatio: outlier.ratio,
    };
    // Below the gating cutoff there is no pass and no fail to give — only the
    // number, and a shout if it disagrees by 3x or more.
    if (!gate.gated)
      return {
        ...row,
        verdict: "measured",
        detail: `${claimId}: ${expect.field ?? "duration"} measured ${(got * 1000).toFixed(0)} ms against a claimed ${(expect.valueS * 1000).toFixed(0)} ms (delta ${(delta * 1000).toFixed(0)} ms). Not gated: ${gate.reason}${outlier.outlier ? `. OUTLIER — ${outlier.ratio}x apart, which no threshold argument excuses: check the build or the claim's name` : ""}`,
      };
    const ok = delta <= tol.toleranceS + 1e-9;
    return {
      ...row,
      verdict: ok ? "pass" : "fail",
      detail: ok
        ? null
        : `${claimId}: ${expect.field ?? "duration"} off by ${(delta * 1000).toFixed(0)} ms (tolerance ${(tol.toleranceS * 1000).toFixed(0)} ms, ${tol.dominant} term: ${(tol.floorTermS * 1000).toFixed(0)} ms perceptual floor vs ${(tol.p * 100).toFixed(0)}% of ${(expect.valueS * 1000).toFixed(0)} ms)`,
    };
  }
  if (expect.kind === "input-lockout") {
    const got = Number(observed.forS ?? observed.valueS ?? observed);
    if (!finiteNonNegative(got))
      return {
        ...base,
        verdict: "fail",
        expected: `<= ${expect.forS}s (upper bound)`,
        actual: observed.forS ?? observed.valueS ?? observed,
        detail: `${claimId}: the build exposed "${observed.forS ?? observed.valueS ?? observed}" for the lockout — malformed evidence is a failure; an Infinity has never been inside an upper bound`,
      };
    const ok = got <= expect.forS + 1e-9;
    return {
      ...base,
      verdict: ok ? "pass" : "fail",
      expected: `<= ${expect.forS}s (upper bound)`,
      actual: got,
      bound: "upper",
      slackS: Number((expect.forS - got).toFixed(4)),
      detail: ok
        ? null
        : `${claimId}: our lockout ${got}s exceeds the reference's measured upper bound ${expect.forS}s`,
    };
  }
  return {
    ...base,
    verdict: "fail",
    detail: `${claimId}: unknown expectation kind "${expect.kind}"`,
  };
}

// The whole run. `observations` maps claimId -> the observed shape for that
// expectation kind; a claimId listed in `unexposed` is explicitly untestable.
export function compareTraces(reference, run = {}) {
  const { observations = {}, unexposed = [] } = run;
  const tolerances = reference?.tolerances ?? {};
  const loadBearing = new Map((reference?.claims ?? []).map((c) => [c.id, !!c.loadBearing]));
  const claimById = new Map((reference?.claims ?? []).map((c) => [c.id, c]));
  // Trace-level capture rate, used only when a claim records none of its own.
  const captureFps = reference?.limits?.fps ?? reference?.source?.cfrFps ?? null;
  const unexposedSet = new Set(unexposed);
  const rows = [];
  for (const a of reference?.actions ?? [])
    for (const e of a.expect ?? []) {
      // One claim can be asserted in two KINDS across two actions (a rule that is
      // both a transition and an outcome), so a per-action key wins over the bare
      // claim id — otherwise the second assertion silently reads the first's shape.
      const obs = unexposedSet.has(e.claimId)
        ? undefined
        : (observations[`${a.id}/${e.claimId}`] ?? observations[e.claimId]);
      rows.push({
        actionId: a.id,
        loadBearing: !!loadBearing.get(e.claimId),
        ...compareExpectation(e, obs, tolerances, {
          claim: claimById.get(e.claimId),
          captureFps,
        }),
      });
    }
  // Claims the trace itself declared untestable are reported, never silently dropped.
  for (const u of reference?.untestable ?? [])
    rows.push({
      actionId: null,
      claimId: u.claimId,
      kind: "declared",
      loadBearing: !!loadBearing.get(u.claimId),
      verdict: "untestable",
      detail: `${u.claimId}: declared untestable in the trace — ${u.reason}`,
    });
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  for (const r of rows) counts[r.verdict]++;
  // `measured` never blocks: the gate declined to decide it, so it cannot hold a
  // release. Every other non-pass on a load-bearing claim still does.
  const blocking = rows
    .filter((r) => r.loadBearing && r.verdict !== "pass" && r.verdict !== "measured")
    .map((r) => `${r.claimId} (${r.verdict}, load-bearing): ${r.detail ?? "did not pass"}`);
  // ...and it is never counted as decided either. A number you can read is not a
  // verdict, and coverage is the share of assertions the run actually decided.
  const testable = counts.pass + counts.fail;
  // Reported separately so a reader can tell "we chose not to gate this" apart
  // from "we could not test this" — both sit outside coverage, for different reasons.
  const outliers = rows
    .filter((r) => r.outlier)
    .map(
      (r) =>
        `${r.claimId}: measured ${r.actual}s against a claimed ${r.expected}s — ${r.outlierRatio}x apart`,
    );
  // FINDING #7. `blocking.length === 0 && counts.fail === 0` is trivially true for
  // a trace with NO expectations, so an empty or quietly-emptied trace used to mint
  // a pass with coverage zero. A comparison that decided nothing is not a pass, and
  // neither is one where nothing was actually testable.
  const mandatory = [...loadBearing.values()].filter(Boolean).length;
  const emptiness =
    rows.length === 0
      ? "the reference trace carries no expectations at all — a comparison that decided nothing is not a pass"
      : mandatory === 0
        ? "the reference trace declares no load-bearing claims — nothing in it is load-bearing, so nothing can block"
        : testable === 0
          ? "the run decided none of the trace's assertions (coverage 0) — an untestable run is not a pass"
          : null;
  return {
    ok: !emptiness && blocking.length === 0 && counts.fail === 0,
    emptiness,
    expectationCount: rows.length,
    mandatoryClaims: mandatory,
    counts,
    // Coverage counts untestable AGAINST us: it is the share of assertions the
    // run could actually decide, not the share it happened to answer.
    coverage: rows.length ? Number((testable / rows.length).toFixed(4)) : 0,
    measuredNotGated: counts.measured,
    outliers,
    blocking,
    rows,
  };
}

// CLI: node conformance-compare.mjs --reference <trace.json> --run <run.json>
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const ref = flag("reference");
  const run = flag("run");
  if (!ref || !run) {
    console.error("usage: conformance-compare.mjs --reference <trace.json> --run <run.json>");
    process.exit(1);
  }
  const res = compareTraces(
    JSON.parse(readFileSync(ref, "utf8")),
    JSON.parse(readFileSync(run, "utf8")),
  );
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
