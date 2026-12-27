#!/usr/bin/env node
// trace-golden — Layer B of the gameplay fidelity oracle (plan v2 §5.1). Emits
// ORDINARY GUT tests from the reference trace's `expect` entries, so the golden
// scenarios carry the same claim ids the trace does and FAIL WITH THE CLAIM ID
// IN THE MESSAGE. Nothing is invented here: an assertion exists only where the
// trace carries a claim, and a claim the trace marks `unknown` or `untestable`
// emits a PENDING scenario rather than a green one.
//
// The four things a puzzle-class mechanic can silently get wrong (§5.1 Layer B)
// are the scenario set: scoring, match resolution, win/loss termination, and
// input lockout during resolution. A scenario with no backing claim is emitted
// as pending with the reason — never quietly omitted, because a missing test
// reads as a passing one.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
// THE DURATION POLICY IS IMPORTED, NEVER RESTATED. trace-durations.mjs owns the
// perceptual floor (0.5 s, director-set), the relative term (p = 0.15), the gating
// cutoff (1.5 s) and the outlier ratio (3x). A second copy of any of those numbers
// here would be a policy that drifts silently the first time the director moves one.
import {
  durationGating,
  durationTolerance,
  GATING_MIN_CLAIM_S,
  OUTLIER_RATIO,
  PERCEPTUAL_FLOOR_S,
  TOLERANCE_POLICY_VERSION,
  TOLERANCE_RELATIVE_P,
} from "./trace-durations.mjs";

export const SCENARIOS = [
  { id: "valid_match", label: "a valid pair resolves", kinds: ["state-transition", "outcome"] },
  {
    id: "invalid_match",
    label: "a non-matching tap does not resolve",
    kinds: ["state-transition"],
  },
  { id: "scoring", label: "a match banks the reference score", kinds: ["outcome"] },
  {
    id: "input_lockout",
    label: "input during resolution obeys the reference bound",
    kinds: ["input-lockout"],
  },
  {
    id: "termination",
    label: "the board terminates as the reference does",
    kinds: ["outcome", "state-transition"],
  },
];

const gdStr = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

// GDScript literal for an expectation's value. Dictionaries keep the trace's own
// shape so a structural claim ({base, increment}) stays structural in the test.
export function gdValue(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number")
    return Number.isInteger(v) ? String(v) : v.toFixed(6).replace(/0+$/, "0");
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `[${v.map(gdValue).join(", ")}]`;
  if (typeof v === "object")
    return `{${Object.entries(v)
      .map(([k, x]) => `${gdStr(k)}: ${gdValue(x)}`)
      .join(", ")}}`;
  return gdStr(v);
}

// One assertion line, with the claim id in the failure message so a red test
// names the claim it broke rather than a line number.
export function assertionFor(expect, _tolerances = {}) {
  const id = expect.claimId;
  if (expect.kind === "outcome")
    return `\tassert_eq(observed.get(${gdStr(expect.field ?? id)}), ${gdValue(expect.value)}, ${gdStr(`${id}: ${expect.field ?? "outcome"} is a rule and must match exactly`)})`;
  if (expect.kind === "state-transition")
    return `\tassert_eq(observed.get("state"), ${gdStr(expect.to)}, ${gdStr(`${id}: expected ${expect.from} -> ${expect.to}`)})`;
  if (expect.kind === "duration") {
    const field = expect.field ?? id;
    const claimed = expect.valueS;
    // THE TRACE'S OWN `toleranceS` IS IGNORED, DELIBERATELY. Every per-claim
    // tolerance in this trace (+/-0.0414 s) predates the 2026-08-04 director
    // correction and is a survivor of the capture-aware model that was deleted
    // rather than retuned. trace-durations.mjs is explicit that a declared
    // widening's only honest use was conceding measurement noise — which the
    // 0.5 s floor now absorbs fifteen times over — and that a declared
    // NARROWING was always ignored. So the window comes from the policy.
    const tol = durationTolerance(claimed).toleranceS;
    const gate = durationGating(claimed);
    // `_duration_s`, not `float(observed.get(...))`. A duration is answered as a
    // MEASUREMENT — {valueS, evidence, startS, endS, frames, source} — not a bare
    // number, and when the driver cannot answer one the key is absent entirely.
    // `float(null)` is a runtime error ("Nonexistent 'float' constructor") that
    // aborted the whole test before its remaining assertions ran, so a scenario
    // whose timing was unmeasurable reported nothing at all while still counting
    // as coverage. `_duration_s` yields NAN in both of those cases.
    if (gate.gated)
      return `\tassert_almost_eq(_duration_s(observed, ${gdStr(field)}), ${claimed}, ${tol}, ${gdStr(`${id}: ${field} outside the +/-${Math.round(tol * 1000)} ms tolerance`)})`;
    // BELOW THE CUTOFF A DURATION IS MEASURED AND REPORTED, NEVER PASSED OR FAILED.
    // A 0.5 s window on a claim this short admits a build that skips the animation
    // entirely, so pass/fail on it decides nothing; the measurement is still taken
    // and still printed, and a 3x outlier is still surfaced. The one thing that
    // remains a hard failure is the duration not being MEASURED at all.
    return `\t_record_duration(observed, ${gdStr(field)}, ${claimed}, ${tol}, ${OUTLIER_RATIO}, ${gdStr(id)}, ${gdStr(gate.reason ?? "")})`;
  }
  if (expect.kind === "input-lockout")
    return `\tassert_lte(float(observed.get("input_lockout_s")), ${expect.forS}, ${gdStr(`${id}: input lockout must stay at or under the reference's measured UPPER BOUND ${expect.forS}s`)})`;
  return `\tpending(${gdStr(`${id}: unknown expectation kind "${expect.kind}"`)})`;
}

// Group the trace's expectations by the scenario each belongs to.
export function groupByScenario(trace) {
  const untestable = new Set((trace?.untestable ?? []).map((u) => u.claimId));
  const unknown = new Set((trace?.claims ?? []).filter((c) => c.unknown).map((c) => c.id));
  const out = new Map(SCENARIOS.map((s) => [s.id, []]));
  for (const a of trace?.actions ?? [])
    for (const e of a.expect ?? []) {
      if (untestable.has(e.claimId) || unknown.has(e.claimId)) continue;
      const s =
        e.kind === "input-lockout"
          ? "input_lockout"
          : e.field?.startsWith("score")
            ? "scoring"
            : (SCENARIOS.find((x) => x.kinds.includes(e.kind))?.id ?? "valid_match");
      out.get(s).push({ ...e, actionId: a.id });
    }
  return out;
}

// Emit the GUT suite. `driver` is the test-only harness the slice's build exposes
// (I3/I4 own it); this file only writes the scenarios that grade it.
export function emitGut(trace, { driver = "ReferenceDriver" } = {}) {
  const groups = groupByScenario(trace);
  const tol = trace?.tolerances ?? {};
  const head = [
    "# GENERATED from reference-trace.json by trace-golden.mjs — do not hand-edit.",
    `# Title: ${trace?.title ?? "(untitled)"} | mechanic: ${trace?.mechanic ?? "?"} | screen: ${trace?.screen ?? "?"}`,
    `# Trace frozen at: ${trace?.frozenAt ?? "(unstamped)"} | source sha256: ${trace?.source?.sha256 ?? "(none)"}`,
    trace?.limits?.capturePrecisionExceedsTolerance
      ? `# CAPTURE LIMIT: ${trace.limits.note}`
      : "# Capture rate is inside the duration tolerance.",
    `# DURATION POLICY v${TOLERANCE_POLICY_VERSION} (trace-durations.mjs): tolerance = max(${PERCEPTUAL_FLOOR_S} s perceptual floor, ${TOLERANCE_RELATIVE_P} * claim); gating cutoff ${GATING_MIN_CLAIM_S} s.`,
    `# A claim under the cutoff is MEASURED AND REPORTED, never passed or failed — a ${PERCEPTUAL_FLOOR_S} s window on a shorter beat admits a build that skips the animation entirely. Outliers >= ${OUTLIER_RATIO}x are surfaced, not blocking. An UNMEASURED duration always fails.`,
    "extends GutTest",
    "",
    `const Driver := preload("res://tests/support/${driver.toLowerCase()}.gd")`,
    "",
    "var _driver",
    "## Measured animation durations, keyed by scenario. Filled once per test by",
    "## `_measured_durations()` and cleared with the driver in `before_each`.",
    "var _durations: Dictionary = {}",
    "",
    "func before_each() -> void:",
    `\t_driver = Driver.new()`,
    `\t_driver.seed_rng(${gdValue(trace?.seed ?? 20260801)})`,
    "\t_durations = {}",
    "",
    "",
    "## DURATIONS ARE MEASURED, NEVER DECLARED. `run_scenario` is synchronous and so",
    "## cannot time an animation — it answers no duration at all, on purpose, because",
    "## the durations it used to answer were echoed straight back out of the build's",
    "## own config and could not fail. The driver's `observe_durations()` coroutine",
    "## plays the real animations on the real nodes and times them across real frames.",
    "## This awaits that measurement and folds it into the scenario's observation, so",
    "## the timing rows below grade the build instead of skipping it.",
    "func _measured_durations(scenario_id: String) -> Dictionary:",
    "\tif _durations.is_empty():",
    "\t\t_driver.observe_durations()",
    "\t\t_durations = await _driver.durations_observed",
    "\treturn _durations.get(scenario_id, {})",
    "",
    "",
    "## Seconds off a measurement, or NAN when the build showed nothing and when the",
    "## driver answered no measurement at all. NAN because it fails every tolerance",
    "## check: an unobserved duration must count against coverage and never as a pass.",
    "func _duration_s(observed: Dictionary, field: String) -> float:",
    "\tvar o: Variant = observed.get(field)",
    '\tif o is Dictionary and o.get("evidence") == "observed":',
    '\t\treturn float(o.get("valueS"))',
    "\treturn NAN",
    "",
    "",
    "## A duration BELOW the gating cutoff: measured and reported, never passed or",
    "## failed. Two states that must never collapse into one —",
    "##   NOT MEASURED      -> a hard failure. Missing coverage is not a pass, and the",
    "##                        whole point of the NAN above is that it cannot read as one.",
    "##   MEASURED, DIFFERENT -> information. Printed with the observed value, the claim",
    "##                        and the delta, and gating nothing, because a window this",
    "##                        wide relative to the claim could not fail a build that",
    "##                        skipped the animation outright.",
    "func _record_duration(observed: Dictionary, field: String, claimed_s: float, tolerance_s: float, outlier_ratio: float, claim_id: String, reason: String) -> void:",
    "\tvar v: float = _duration_s(observed, field)",
    '\tassert_true(not is_nan(v), "%s: %s was NOT MEASURED — untestable, which counts against coverage and never as a pass" % [claim_id, field])',
    "\tif is_nan(v):",
    "\t\treturn",
    "\tvar delta: float = absf(v - claimed_s)",
    '\tgut.p("[MEASURED, NOT GATED] %s %s: observed %.4f s vs claim %.4f s — delta %.0f ms, policy window %.0f ms. %s" % [claim_id, field, v, claimed_s, delta * 1000.0, tolerance_s * 1000.0, reason])',
    "\tvar ratio: float = (v / claimed_s) if v > claimed_s else (claimed_s / maxf(v, 1e-9))",
    "\tif claimed_s > 0.0 and ratio >= outlier_ratio:",
    '\t\tgut.p("[OUTLIER] %s %s: observed %.4f s is %.2fx its claim %.4f s. No threshold argument excuses that — surfaced, not blocking, because below the cutoff nothing blocks by construction." % [claim_id, field, v, ratio, claimed_s])',
    "",
    "",
  ];
  const body = [];
  for (const s of SCENARIOS) {
    const items = groups.get(s.id) ?? [];
    body.push(`func test_${s.id}() -> void:`);
    body.push(`\t# ${s.label}`);
    if (!items.length) {
      body.push(
        `\tpending(${gdStr(`no claim in the reference trace covers "${s.id}" — the trace could not observe it, so this scenario is NOT green, it is unwritten`)})`,
        "",
      );
      continue;
    }
    body.push(`\tvar observed: Dictionary = _driver.run_scenario(${gdStr(s.id)})`);
    body.push(
      `\tassert_false(observed.is_empty(), ${gdStr(`${s.id}: the build exposed nothing — untestable, which counts against coverage and never as a pass`)})`,
    );
    // Only a scenario that actually carries a timing claim pays for the measurement
    // pass — it costs a warm-up plus one real playthrough of each animation.
    if (items.some((e) => e.kind === "duration"))
      body.push(`\tobserved.merge(await _measured_durations(${gdStr(s.id)}), true)`);
    for (const e of items) body.push(assertionFor(e, tol));
    body.push("");
  }
  // Declared-untestable claims surface as pending scenarios carrying their reason.
  for (const u of trace?.untestable ?? []) {
    body.push(`func test_untestable_${u.claimId.replace(/-/g, "_").toLowerCase()}() -> void:`);
    body.push(`\tpending(${gdStr(`${u.claimId}: ${u.reason}`)})`);
    body.push("");
  }
  return `${head.join("\n")}${body.join("\n")}`;
}

// CLI: node trace-golden.mjs --trace <trace.json> --out <test_x.gd>
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const tracePath = flag("trace");
  const out = flag("out");
  if (!tracePath || !out) {
    console.error(
      "usage: trace-golden.mjs --trace <reference-trace.json> --out <tests/.../test_x.gd>",
    );
    process.exit(1);
  }
  const gd = emitGut(JSON.parse(readFileSync(tracePath, "utf8")));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, gd);
  console.log(JSON.stringify({ ok: true, out, bytes: gd.length }, null, 2));
}
