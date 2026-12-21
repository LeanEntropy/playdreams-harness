// fidelity-evaluate — decide a set of DECLARED behavioural invariants against the measurements a
// probe emitted. Pure: no filesystem, no argv, no engine, no spawning.
//
// The whole point of this file is the THREE-WAY split, because the interesting state is the middle
// one and it is the one a naive implementation loses:
//
//   asserted + satisfied   the probe measured it and the predicate holds
//   asserted + violated    the probe measured it and the predicate does not hold  -> fail
//   UNANSWERED             the invariant was declared and NO measurement arrived   -> unverifiable
//
// An unanswered invariant is not a pass and it is not a failure. It means the probe did not look —
// a level that never loaded, a probe that crashed at level 3 of 10, a `measure` name that does not
// match what the probe prints. Scoring it as a pass is the vacuous pass; scoring it as a failure
// would make a broken instrument indistinguishable from a broken game, and the remedies differ.
//
// The denominator the verdict rests on is therefore `asserted of declared`, and a run only passes
// when those two are EQUAL and nothing was violated.

import { FIDELITY_PREFIX, groupSamples } from "./fidelity-contract.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

export const UNIT = "invariant(s) asserted";

// Pure: reduce a measure's samples to the single value the predicate is applied to.
// `all` is the default and is NOT a reduction — every sample must satisfy the predicate — so it
// returns the sample list and `evaluateOne` loops. The named reductions exist for measures where
// only the extreme or the average is the claim.
export function reduce(samples, aggregate = "all") {
  const values = samples.map((s) => s.value);
  switch (aggregate) {
    case "min":
      return [{ value: Math.min(...values.map(Number)), label: "min" }];
    case "max":
      return [{ value: Math.max(...values.map(Number)), label: "max" }];
    case "mean":
      return [{ value: values.reduce((a, v) => a + Number(v), 0) / values.length, label: "mean" }];
    case "first":
      return [samples[0]];
    case "last":
      return [samples[samples.length - 1]];
    default:
      return samples;
  }
}

// Pure: does one value satisfy one predicate? Returns null on satisfied, else the reason it did
// not. A boolean measurement compared with a numeric operator is a MISMATCH, never a silent
// coercion — `true > 0.25` is the kind of comparison that reads as a pass and means nothing.
export function checkValue(value, predicate) {
  const numeric = ["min", "max", "equals"].some((k) => k in predicate);
  if (numeric && typeof value !== "number") {
    return `measured ${JSON.stringify(value)} but the predicate is numeric`;
  }
  if (predicate.isTrue && value !== true) return `expected true, measured ${JSON.stringify(value)}`;
  if (predicate.isFalse && value !== false) {
    return `expected false, measured ${JSON.stringify(value)}`;
  }
  if ("min" in predicate && value < predicate.min) return `${value} < min ${predicate.min}`;
  if ("max" in predicate && value > predicate.max) return `${value} > max ${predicate.max}`;
  if ("equals" in predicate) {
    const tol = predicate.tolerance ?? 0;
    if (Math.abs(value - predicate.equals) > tol) {
      return `${value} != ${predicate.equals}${tol ? ` +/- ${tol}` : ""}`;
    }
  }
  return null;
}

// Pure: decide ONE invariant against the grouped samples.
// -> { id, statement, measure, status: "satisfied"|"violated"|"unanswered", samples, violations }
export function evaluateOne(inv, byName) {
  const samples = byName.get(inv.measure) ?? [];
  const base = { id: inv.id, statement: inv.statement, measure: inv.measure, unit: inv.unit };
  if (samples.length === 0) {
    return {
      ...base,
      status: "unanswered",
      sampleCount: 0,
      violations: [],
      reason: `no probe line named \`${inv.measure}\` was emitted — the probe did not measure this`,
    };
  }
  const subjects = reduce(samples, inv.aggregate ?? "all");
  const violations = [];
  for (const s of subjects) {
    const why = checkValue(s.value, inv.predicate);
    if (why) violations.push({ label: s.label ?? null, value: s.value, reason: why });
  }
  return {
    ...base,
    status: violations.length ? "violated" : "satisfied",
    sampleCount: samples.length,
    aggregate: inv.aggregate ?? "all",
    violations,
  };
}

// Pure: decide the whole declared set. `measurements` is the parseMeasurements() result.
// Returns { results, declared, asserted, satisfied, violated, unanswered, extras, malformed }.
export function evaluate(invariants, measurements) {
  const byName = groupSamples(measurements?.samples ?? []);
  const results = invariants.map((inv) => evaluateOne(inv, byName));
  const declaredMeasures = new Set(invariants.map((i) => i.measure));
  // A measure the probe emitted that nothing declares. Not an error — a probe may report context —
  // but it is the fingerprint of a typo in `measure`, so it is counted and named.
  const extras = [...byName.keys()].filter((n) => !declaredMeasures.has(n));
  const count = (s) => results.filter((r) => r.status === s).length;
  return {
    results,
    declared: invariants.length,
    asserted: count("satisfied") + count("violated"),
    satisfied: count("satisfied"),
    violated: count("violated"),
    unanswered: count("unanswered"),
    extras,
    malformed: measurements?.malformed ?? [],
  };
}

// Pure: the verdict, in the shared contract's shape. Order matters and is the honest ordering:
//
//   1. a malformed measurement line       -> fail   (the instrument emitted garbage)
//   2. any violated invariant             -> fail   (the game does not behave as declared)
//   3. zero declared                      -> unverifiable
//   4. any unanswered invariant           -> unverifiable (the probe did not look at all of it)
//   5. otherwise                          -> pass, checked === declared
//
// (1) sits above (2) deliberately: a run that both violated an invariant AND printed a garbage line
// is still a fail, and folding malformed lines into `unverifiable` would let a probe downgrade a
// real failure by also breaking its own output.
export function fidelityVerdict(ev, { detail } = {}) {
  const of = ev.declared;
  if (ev.malformed.length) {
    return verdict({
      status: "fail",
      checked: ev.asserted,
      of,
      unit: UNIT,
      reason: `${ev.malformed.length} malformed ${FIDELITY_PREFIX} line(s): ${ev.malformed
        .slice(0, 3)
        .map((m) => m.reason)
        .join("; ")}`,
    });
  }
  if (ev.violated > 0) {
    return verdict({
      status: "fail",
      checked: ev.asserted,
      of,
      unit: UNIT,
      reason: `${ev.violated} declared invariant(s) do not hold: ${ev.results
        .filter((r) => r.status === "violated")
        .map((r) => r.id)
        .join(", ")}`,
      detail,
    });
  }
  if (of === 0) {
    return unverifiable(
      "no behavioural invariants are declared — this run played the game and asserted NOTHING about how it plays",
      { of: 0, unit: UNIT },
    );
  }
  if (ev.unanswered > 0) {
    return unverifiable(
      `${ev.unanswered} declared invariant(s) were never measured (${ev.results
        .filter((r) => r.status === "unanswered")
        .map((r) => r.id)
        .join(", ")}) — the probe did not look, so this is not a pass`,
      { checked: ev.asserted, of, unit: UNIT },
    );
  }
  return verdict({ status: "pass", checked: ev.asserted, of, unit: UNIT, detail });
}
