import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FIDELITY_LINE_EXAMPLE,
  groupSamples,
  parseMeasurements,
  parseValue,
  predicateErrors,
  probeSpecFor,
  validateDeclaration,
} from "./fidelity-contract.mjs";

// Fixtures are built from strings here, never read off disk — the ship-boundary guard requires a
// shipped test's fixtures to ship with it, and a string is the cheapest way to satisfy that.

const OK_DECL = {
  schemaVersion: 1,
  probe: { godot: { scene: "res://tests/fidelity/probe.tscn" } },
  invariants: [
    {
      id: "shot-flies-direct",
      statement: "the shot flies direct — world-space rise before arrival stays under one radius",
      measure: "shot.peak_rise",
      predicate: { max: 0.25 },
      unit: "m",
    },
  ],
};

test("the documented example line parses — the protocol in the header is the protocol in the code", () => {
  const { samples, malformed } = parseMeasurements(FIDELITY_LINE_EXAMPLE);
  assert.deepEqual(malformed, []);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].name, "shot.peak_rise");
  assert.equal(samples[0].value, 0.07);
  assert.equal(samples[0].label, "L01");
});

test("measurement lines are found among ordinary engine chatter, in emission order", () => {
  const out = [
    "Godot Engine v4.6.stable",
    "[FIDELITY] name=board.depth_ranks value=4 label=L01",
    "loading level 2",
    "[FIDELITY] name=board.depth_ranks value=6 label=L02",
    "[FIDELITY] name=ball.ever_reversed value=false",
  ].join("\n");
  const { samples, malformed } = parseMeasurements(out);
  assert.deepEqual(malformed, []);
  assert.deepEqual(
    samples.map((s) => [s.name, s.value, s.label ?? null]),
    [
      ["board.depth_ranks", 4, "L01"],
      ["board.depth_ranks", 6, "L02"],
      ["ball.ever_reversed", false, null],
    ],
  );
  assert.deepEqual([...groupSamples(samples).keys()], ["board.depth_ranks", "ball.ever_reversed"]);
});

// FIRES: without the malformed branch these three lines would simply not appear in `samples`, and
// the evaluator would see a clean empty set — the vacuous pass one layer down.
test("a malformed line is REPORTED, never silently dropped", () => {
  const { samples, malformed } = parseMeasurements(
    [
      "[FIDELITY] value=3",
      "[FIDELITY] name=a.b",
      "[FIDELITY] name=a.b value=NaN",
      "[FIDELITY] name=a.b value=nope",
    ].join("\n"),
  );
  assert.deepEqual(samples, []);
  assert.equal(malformed.length, 4);
  assert.match(malformed[0].reason, /no `name=` field/);
  assert.match(malformed[1].reason, /no `value=` field/);
  assert.match(malformed[2].reason, /finite number or true\/false/);
});

test("parseValue takes finite numbers and the two booleans, and nothing else", () => {
  assert.equal(parseValue("0"), 0);
  assert.equal(parseValue("-1.5e3"), -1500);
  assert.equal(parseValue("true"), true);
  assert.equal(parseValue("false"), false);
  assert.equal(parseValue("Infinity"), undefined);
  assert.equal(parseValue(""), undefined);
  assert.equal(parseValue("yes"), undefined);
});

test("a well-formed declaration validates", () => {
  const v = validateDeclaration(OK_DECL);
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(v.invariants.length, 1);
});

// FIRES: this is the declaration-side twin of the vacuous pass. `predicate: {}` would be satisfied
// by every measurement ever taken, so a project could declare ten invariants, assert nothing, and
// read `10 of 10` on the verdict line.
test("a predicate that asserts nothing is REFUSED at validation", () => {
  const errs = predicateErrors({}, "invariants[0]");
  assert.equal(errs.length, 1);
  assert.match(errs[0], /asserts nothing/);
  assert.match(errs[0], /vacuous pass/);
  const v = validateDeclaration({
    ...OK_DECL,
    invariants: [{ ...OK_DECL.invariants[0], predicate: {} }],
  });
  assert.equal(v.ok, false);
  assert.equal(v.invariants.length, 0, "a broken declaration yields NO invariants to run");
});

test("`tolerance` alone asserts nothing and is refused", () => {
  const errs = predicateErrors({ tolerance: 0.1 }, "i");
  assert.ok(errs.some((e) => /asserts nothing/.test(e)));
  assert.ok(errs.some((e) => /only meaningful beside/.test(e)));
});

test("`isTrue: false` is refused — write the operator you mean", () => {
  const errs = predicateErrors({ isTrue: false }, "i");
  assert.ok(errs.some((e) => /must be literally/.test(e)));
});

test("the structural rules fire: version, id shape, duplicate id, missing statement, bad aggregate", () => {
  const v = validateDeclaration({
    schemaVersion: 99,
    invariants: [
      { id: "a", statement: "s", measure: "m", predicate: { max: 1 } },
      { id: "a", statement: "s", measure: "m", predicate: { max: 1 } },
      { id: "!bad", measure: "m", predicate: { max: 1 }, aggregate: "median" },
      { id: "c", statement: "s", measure: "not a name", predicate: { max: 1 } },
    ],
  });
  assert.equal(v.ok, false);
  const joined = v.errors.join("\n");
  assert.match(joined, /schemaVersion must be 1/);
  assert.match(joined, /declared twice/);
  assert.match(joined, /invariants\[2\]\.id must match/);
  assert.match(joined, /invariants\[2\]\.statement is required/);
  assert.match(joined, /aggregate must be one of/);
  assert.match(joined, /invariants\[3\]\.measure must name/);
});

test("an absent `invariants` array is a broken file, not zero invariants", () => {
  const v = validateDeclaration({ schemaVersion: 1 });
  assert.equal(v.ok, false);
  assert.match(v.errors.join("\n"), /must be an array/);
});

test("probeSpecFor is engine-keyed and returns null rather than another engine's spec", () => {
  assert.deepEqual(probeSpecFor(OK_DECL, "godot"), { scene: "res://tests/fidelity/probe.tscn" });
  assert.equal(probeSpecFor(OK_DECL, "unity"), null);
  assert.equal(probeSpecFor({}, "godot"), null);
});
