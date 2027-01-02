import assert from "node:assert/strict";
import { test } from "node:test";
import {
  effectDeltas,
  evaluateDivergence,
  firstOutcomeDifference,
  matches,
  readPath,
  validateSpec,
} from "./web-divergence.mjs";

const SPEC = {
  seed: 7,
  outcome: "score",
  sideEffects: ["rewards"],
  takes: [
    {
      label: "reach the gate",
      script: [{ key: "ArrowRight", holdMs: 600 }],
      expect: 1,
      effects: { rewards: { eq: 1 } },
    },
    { label: "jump early", script: [{ key: "Space" }, { wait: 200 }], expect: { eq: 0 } },
  ],
};
const snap = (score, rewards = 0, extra = {}) => ({ frame: 1, score, rewards, ...extra });
const run = (start, ...samples) => ({ start, samples, end: samples.at(-1) });
const good = () => ({
  control: run(snap(0), snap(0)),
  takes: [run(snap(0), snap(1, 1)), run(snap(0), snap(0), snap(0))],
});
const spec = () => validateSpec(SPEC).spec;

test("matches: bare value is eq, ops compose, numeric ops refuse non-numbers", () => {
  assert.equal(matches(1, 1), true);
  assert.equal(matches({ a: 1 }, { eq: { a: 1 } }), true);
  assert.equal(matches(3, { gte: 2, lt: 4 }), true);
  assert.equal(matches(4, { gte: 2, lt: 4 }), false);
  assert.equal(matches("won", { in: ["won", "lost"] }), true);
  assert.equal(matches("5", { gt: 1 }), false);
  assert.equal(matches(1, {}), false);
});

test("readPath walks dotted paths and reports a missing field as undefined", () => {
  assert.equal(readPath({ p: { lives: [3, 2] } }, "p.lives.1"), 2);
  assert.equal(readPath({ p: null }, "p.lives"), undefined);
  assert.equal(readPath({ score: 0 }, "score"), 0);
});

test("validateSpec: normal controls only — a test-API step is a malformed spec", () => {
  const bad = structuredClone(SPEC);
  bad.takes[0].script = [{ action: "right", ms: 300 }];
  const v = validateSpec(bad);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(), /normal controls only/);
  const extra = structuredClone(SPEC);
  extra.takes[1].script = [{ key: "Space", inject: true }];
  assert.match(validateSpec(extra).errors.join(), /unknown field\(s\) inject/);
});

test("validateSpec: needs an outcome, exactly two takes, an expect per take", () => {
  const v = validateSpec({ takes: [{ script: [{ wait: 1 }] }] });
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" | "), /outcome/);
  assert.match(v.errors.join(" | "), /exactly two/);
  assert.equal(validateSpec(null).ok, false);
  assert.equal(validateSpec(SPEC).ok, true);
  assert.equal(validateSpec(SPEC).spec.stepMs, 100);
});

test("validateSpec: recover needs a miss index that leaves a recovery step", () => {
  const s = {
    ...SPEC,
    recover: { script: [{ key: "Space" }], miss: { afterStep: 0, expect: 0 }, expect: 1 },
  };
  assert.match(validateSpec(s).errors.join(), /at least one recovery step/);
});

test("a real game passes: control holds, both takes hit their expected values, outcomes differ", () => {
  const r = evaluateDivergence(spec(), good());
  assert.equal(r.verdict.status, "pass", JSON.stringify(r.checks));
  assert.equal(r.verdict.checked, r.verdict.of);
  assert.deepEqual(r.firstDifference, { field: "score", step: 0, a: 1, b: 0 });
  assert.deepEqual(r.effects.takeA, { rewards: 1 });
});

test("a movie fails: the outcome progresses with no input and both takes end the same", () => {
  const runs = {
    control: run(snap(0), snap(1)),
    takes: [run(snap(0), snap(1, 1)), run(snap(0), snap(1), snap(1))],
  };
  const r = evaluateDivergence(spec(), runs);
  assert.equal(r.verdict.status, "fail");
  const failed = r.checks.filter((c) => !c.ok).map((c) => c.check);
  assert.ok(failed.includes("no-input control does not progress"));
  assert.ok(failed.includes("the two takes end in different outcomes"));
  assert.equal(r.firstDifference, null);
});

test("merely different is not enough: B must reach ITS expected value", () => {
  const runs = good();
  runs.takes[1] = run(snap(0), snap(2), snap(2));
  const r = evaluateDivergence(spec(), runs);
  assert.equal(r.verdict.status, "fail");
  assert.deepEqual(
    r.checks.filter((c) => !c.ok).map((c) => c.check),
    ["take B (jump early) reaches its expected outcome"],
  );
});

test("a double-fired reward is counted, not hidden behind 'changed'", () => {
  const runs = good();
  runs.takes[0] = run(snap(0), snap(1, 2));
  const r = evaluateDivergence(spec(), runs);
  assert.equal(r.verdict.status, "fail");
  assert.deepEqual(r.effects.takeA, { rewards: 2 });
  assert.match(r.checks.find((c) => !c.ok).check, /side effect rewards/);
});

test("an outcome field the snapshot does not carry is unverifiable, never a pass", () => {
  const runs = good();
  runs.control = run({ frame: 1 }, { frame: 2 });
  const r = evaluateDivergence(spec(), runs);
  assert.equal(r.verdict.status, "unverifiable");
  assert.match(r.verdict.reason, /"score" is not in the __GAME_TEST__ snapshot/);
});

test("recover: miss registers, then success", () => {
  const s = validateSpec({
    ...SPEC,
    outcome: "state",
    takes: [
      { script: [{ key: "ArrowRight" }], expect: "won" },
      { script: [{ key: "Space" }], expect: "missed" },
    ],
    recover: {
      script: [{ key: "Space" }, { key: "ArrowRight" }],
      miss: { afterStep: 0, expect: "missed" },
      expect: "won",
    },
  }).spec;
  const st = (state) => ({ state, rewards: 0 });
  const runs = {
    control: run(st("ready"), st("ready")),
    takes: [run(st("ready"), st("won")), run(st("ready"), st("missed"))],
    recover: run(st("ready"), st("missed"), st("won")),
  };
  assert.equal(evaluateDivergence(s, runs).verdict.status, "pass");
  runs.recover = run(st("ready"), st("ready"), st("won"));
  const r = evaluateDivergence(s, runs);
  assert.equal(r.verdict.status, "fail");
  assert.match(r.verdict.reason, /the miss registers/);
});

test("firstOutcomeDifference: shorter series holds its last value", () => {
  assert.deepEqual(firstOutcomeDifference([0, 0], [0, 0, 1]), { step: 2, a: 0, b: 1 });
  assert.equal(firstOutcomeDifference([1], [1, 1]), null);
  assert.deepEqual(effectDeltas({ a: 1 }, { a: "x" }, ["a", "b"]), { a: null, b: null });
});
