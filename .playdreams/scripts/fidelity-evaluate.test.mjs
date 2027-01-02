import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMeasurements } from "./fidelity-contract.mjs";
import {
  checkValue,
  evaluate,
  evaluateOne,
  fidelityVerdict,
  reduce,
} from "./fidelity-evaluate.mjs";
import { EXIT } from "./verdict.mjs";

const direct = {
  id: "shot-flies-direct",
  statement: "the shot flies direct — world-space rise before arrival stays under one radius",
  measure: "shot.peak_rise",
  predicate: { max: 0.25 },
  unit: "m",
};
const depth = {
  id: "board-has-depth",
  statement: "the board is several ranks deep, not a plane",
  measure: "board.depth_ranks",
  predicate: { min: 2 },
};

const m = (text) => parseMeasurements(text);

test("a satisfied invariant passes with checked === declared", () => {
  const ev = evaluate([direct], m("[FIDELITY] name=shot.peak_rise value=0.07 label=L01"));
  assert.equal(ev.satisfied, 1);
  assert.equal(ev.asserted, 1);
  assert.equal(ev.declared, 1);
  const v = fidelityVerdict(ev);
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 1);
  assert.equal(v.of, 1);
});

// FIRES: this is defect #2 — the lobbed shot. The measurement is a real world-space rise; without
// the predicate it is just a number in a log, which is exactly how it shipped.
test("the LOBBED-SHOT case fails, and the verdict names the invariant", () => {
  const ev = evaluate(
    [direct],
    m(
      [
        "[FIDELITY] name=shot.peak_rise value=0.04 label=L01",
        "[FIDELITY] name=shot.peak_rise value=1.86 label=L02",
      ].join("\n"),
    ),
  );
  assert.equal(ev.violated, 1);
  const v = fidelityVerdict(ev);
  assert.equal(v.status, "fail");
  assert.match(v.reason, /shot-flies-direct/);
  assert.equal(ev.results[0].violations[0].label, "L02");
  assert.match(ev.results[0].violations[0].reason, /1\.86 > max 0\.25/);
});

// FIRES: the whole point of the third state. Without the `unanswered` branch this run reports
// "1 of 1 satisfied" over an invariant nothing ever measured.
test("a DECLARED-BUT-UNMEASURED invariant is unverifiable, never a pass", () => {
  const ev = evaluate([direct, depth], m("[FIDELITY] name=shot.peak_rise value=0.07"));
  assert.equal(ev.asserted, 1);
  assert.equal(ev.unanswered, 1);
  const v = fidelityVerdict(ev);
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 1);
  assert.equal(v.of, 2);
  assert.match(v.reason, /board-has-depth/);
  assert.match(v.reason, /the probe did not look/);
});

test("ZERO declared invariants is unverifiable with a denominator of 0", () => {
  const v = fidelityVerdict(evaluate([], m("[FIDELITY] name=whatever value=1")));
  assert.equal(v.status, "unverifiable");
  assert.equal(v.of, 0);
  assert.match(v.reason, /asserted NOTHING/);
});

test("a malformed probe line fails the run and outranks nothing else being wrong", () => {
  const ev = evaluate([direct], m("[FIDELITY] name=shot.peak_rise value=0.07\n[FIDELITY] value=3"));
  const v = fidelityVerdict(ev);
  assert.equal(v.status, "fail");
  assert.match(v.reason, /malformed/);
});

test("a violated invariant still fails when the probe also emitted garbage", () => {
  const ev = evaluate([direct], m("[FIDELITY] name=shot.peak_rise value=9\n[FIDELITY] name=x"));
  assert.equal(fidelityVerdict(ev).status, "fail");
});

test("a measure nothing declares is counted as an extra — the fingerprint of a typo", () => {
  const ev = evaluate([direct], m("[FIDELITY] name=shot.peak_rize value=0.07"));
  assert.deepEqual(ev.extras, ["shot.peak_rize"]);
  assert.equal(ev.unanswered, 1);
  assert.equal(fidelityVerdict(ev).status, "unverifiable");
});

test("`all` is the default: every sample must satisfy, not just the aggregate", () => {
  const ev = evaluate(
    [depth],
    m("[FIDELITY] name=board.depth_ranks value=4\n[FIDELITY] name=board.depth_ranks value=1"),
  );
  assert.equal(ev.violated, 1);
  assert.equal(ev.results[0].aggregate, "all");
});

test("the named reductions reduce", () => {
  const s = [{ value: 3 }, { value: 9 }, { value: 6 }];
  assert.equal(reduce(s, "min")[0].value, 3);
  assert.equal(reduce(s, "max")[0].value, 9);
  assert.equal(reduce(s, "mean")[0].value, 6);
  assert.equal(reduce(s, "first")[0].value, 3);
  assert.equal(reduce(s, "last")[0].value, 6);
  assert.equal(reduce(s, "all").length, 3);
});

// FIRES: `true > 0.25` is false in JS, so a boolean measured against a numeric predicate would
// read as SATISFIED. That is a pass over a comparison that means nothing.
test("a boolean measured against a numeric predicate is a mismatch, not a quiet pass", () => {
  assert.match(checkValue(true, { max: 0.25 }), /but the predicate is numeric/);
  const ev = evaluate([direct], m("[FIDELITY] name=shot.peak_rise value=true"));
  assert.equal(ev.violated, 1);
});

test("the boolean and equals/tolerance operators decide correctly", () => {
  assert.equal(checkValue(true, { isTrue: true }), null);
  assert.match(checkValue(false, { isTrue: true }), /expected true/);
  assert.equal(checkValue(false, { isFalse: true }), null);
  assert.equal(checkValue(4.05, { equals: 4, tolerance: 0.1 }), null);
  assert.match(checkValue(4.2, { equals: 4, tolerance: 0.1 }), /!= 4 \+\/- 0\.1/);
  assert.equal(checkValue(2, { min: 2 }), null);
  assert.match(checkValue(1.9, { min: 2 }), /1\.9 < min 2/);
});

test("evaluateOne reports the unanswered reason by measure name", () => {
  const r = evaluateOne(direct, new Map());
  assert.equal(r.status, "unanswered");
  assert.match(r.reason, /shot\.peak_rise/);
});

test("the exit codes are the shared contract's, not this module's own", () => {
  assert.equal(EXIT.pass, 0);
  assert.equal(EXIT.fail, 1);
  assert.equal(EXIT.unverifiable, 2);
});
