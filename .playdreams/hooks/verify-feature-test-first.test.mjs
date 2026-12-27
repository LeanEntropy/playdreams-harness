// Plan 8.1 safeguards 1-3 at turn end: a production feature driven by the native loop (an implementer
// dispatch declared it) cannot stand as `done` without the runner records AND a red-then-green
// test-first record whose acceptance tests are intact. NEGATIVE CONTROLS: no red, a check that
// predates the verify epoch, a test weakened after the green check, a damaged or lost record, and the
// reference-project completion path each BLOCK; a feature never enrolled is not under the rule.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stampFreshness, writeVerifyRecord } from "../scripts/feature-verify-record.mjs";
import { addClause, addRule } from "../scripts/lib/feature-contract-core.mjs";
import { writeContract } from "../scripts/lib/feature-contract-store.mjs";
import { colourPng, fixtureProject } from "../scripts/lib/reference-stage-fixture.mjs";
import {
  recordImplDispatch,
  recordPath,
  testFirstReason,
} from "../scripts/lib/test-first-store.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { FEATURE_VERIFY, SCOPE_STATE } from "../scripts/paths.mjs";
import { check, red } from "../scripts/test-first.mjs";
import { runVerifyGate } from "./verify-feature-gate.mjs";

const TEST =
  "extends GutTest\nfunc test_grace() -> void:\n\tassert_eq(Streak.after([1, 0, 1]), 2)\n";
const tests = ["tests/test_grace.gd"];
const GUT = ["godot", "-s", "addons/gut/gut_cmdln.gd", "-gexit"];
const runs = (status, code) => () => ({
  runner: "gut",
  code,
  tail: "",
  cases: [
    { file: tests[0], name: "test_grace", status, failure: status === "fail" ? "assertion" : null },
  ],
});
const FAIL = runs("fail", 1);
const green = runs("pass", 0);

function verifiedProject(engine = "godot") {
  const root = makeTempDir("vftf-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine, gameDir: "." }));
  if (engine === "unity") w("ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.1f1\n");
  else w("project.godot", "[application]\n");
  w("shots/cap.png", colourPng(1));
  w("tests/test_grace.gd", TEST);
  const png = path.join(root, "shots", "cap.png");
  writeVerifyRecord("smoke", { ok: true, featureId: "f1" }, { root });
  writeVerifyRecord("tests", { ok: true, featureId: "f1" }, { root });
  writeVerifyRecord(
    "capture",
    stampFreshness({ pngPath: png }, { featureId: "f1", root, pngPath: png }),
    {
      root,
    },
  );
  const feature = { id: "f1", status: "done" };
  w(
    SCOPE_STATE,
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      engine: { engine },
      feature,
    }),
  );
  const gate = () => runVerifyGate({ cwd: root, env: { GODOT_BIN: "/g/godot" } });
  const o = { root, cwd: root, id: "f1" };
  return { root, gate, o };
}
const redGreen = (o) => {
  assert.equal(red({ ...o, tests, argv: GUT, run: FAIL }).ok, true);
  assert.equal(check({ ...o, run: green }).ok, true);
};

test("control: runner records present and no implementer dispatch declared the feature -> passes (not under the rule)", () => {
  const { gate } = verifiedProject();
  assert.equal(gate().block, false);
});

test("NEGATIVE CONTROL: a native-loop feature with no RED run cannot stand as done", () => {
  const { root, gate } = verifiedProject();
  recordImplDispatch(root, "f1");
  const v = gate();
  assert.equal(v.block, true);
  assert.match(v.payload.reason, /no RED run recorded/);
});

// Unity has no runner test-first can read evidence from, so the rule cannot be met there: it is a
// stated notice, never a pass. Everything else the gate owes still blocks. (The art gate's warning
// beside this notice: verify-feature-gate.test.mjs.)
function unityProject() {
  const p = verifiedProject("unity");
  writeContract(p.root, "f1", (c) =>
    addRule(c, { quote: "One missed day is forgiven.", date: "2026-10-01", source: "chat-1" }),
  );
  writeContract(p.root, "f1", (c) => addClause(c, { rule: "R1", expect: "one grace day" }));
  recordImplDispatch(p.root, "f1");
  return p;
}
const NO_UNITY_RUNNER = /test-first: not verified, no Unity runner/;

test("Unity: good smoke, tests and capture end the turn, with the not-verified notice", () => {
  const { root, gate } = unityProject();
  const v = gate();
  assert.equal(v.block, false);
  assert.match(v.warning, NO_UNITY_RUNNER);
  rmSync(recordPath(root, "f1")); // enrolled, record lost: Unity has nothing to re-record
  assert.equal(gate().block, false);
  assert.match(gate().warning, NO_UNITY_RUNNER);
});

test("Unity: a feature never enrolled gets no notice; the engine falls back to config.json", () => {
  const { root, gate } = verifiedProject("unity");
  assert.doesNotMatch(gate().warning ?? "", /test-first/, "not under the rule");
  recordImplDispatch(root, "f1");
  const state = { feature: { id: "f1", status: "done" } };
  assert.equal(testFirstReason(root, root, state), null);
});

test("Unity NEGATIVE CONTROL: a missing smoke, tests or capture record still blocks", () => {
  for (const section of ["smoke", "tests", "capture"]) {
    const { root, gate } = unityProject();
    const p = path.join(root, FEATURE_VERIFY);
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), [section]: null }));
    const v = gate();
    assert.equal(v.block, true, section);
    assert.match(v.payload.reason, new RegExp(`missing or failed: ${section}`));
  }
});

test("Unity NEGATIVE CONTROL: a damaged record, or a weakened recorded test, still blocks", () => {
  const damaged = unityProject();
  writeFileSync(recordPath(damaged.root, "f1"), "{ not json");
  assert.match(damaged.gate().payload.reason, /the test-first record for f1 is damaged/);
  // A red recorded before the project moved to Unity keeps its obligations.
  const { root, gate, o } = verifiedProject();
  recordImplDispatch(root, "f1");
  redGreen(o);
  const p = path.join(root, SCOPE_STATE);
  const s = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...s, engine: { engine: "unity" } }));
  mkdirSync(path.join(root, "Assets"), { recursive: true });
  assert.match(gate().warning, NO_UNITY_RUNNER, "control: the intact test passes with the notice");
  const t = path.join(root, tests[0]);
  writeFileSync(
    t,
    readFileSync(t, "utf8").replace("assert_eq(Streak.after([1, 0, 1]), 2)", "pass"),
  );
  assert.match(gate().payload.reason, /weakened/);
});

test("red then green: the turn ends", () => {
  const { root, gate, o } = verifiedProject();
  recordImplDispatch(root, "f1");
  redGreen(o);
  assert.equal(gate().block, false);
});

test("REVIEW #1 (reviewer's scenario): corrupting the record of an enrolled feature BLOCKS as UNVERIFIABLE", () => {
  for (const damage of ["{ not json", JSON.stringify({ version: 1, feature: "f1", reds: [] })]) {
    const { root, gate } = verifiedProject();
    recordImplDispatch(root, "f1");
    writeFileSync(recordPath(root, "f1"), damage);
    const v = gate();
    assert.equal(
      v.block,
      true,
      `damaged record (${damage}) must not drop the feature from the rule`,
    );
    assert.match(v.payload.reason, /UNVERIFIABLE — the test-first record for f1 is damaged/);
    assert.match(v.payload.reason, /restore it from version control/);
  }
});

test("REVIEW #1: deleting the evidence file of an enrolled feature does not grandfather it", () => {
  const { root, gate } = verifiedProject();
  recordImplDispatch(root, "f1");
  rmSync(recordPath(root, "f1"));
  const v = gate();
  assert.equal(v.block, true);
  assert.match(v.payload.reason, /enrolled under test-first but its record is missing/);
  // the ledger flag alone also enrolls (the marker dir lost too)
  const state = { feature: { id: "f9", status: "done", testFirst: true } };
  assert.match(testFirstReason(root, root, state), /enrolled under test-first/);
});

test("REVIEW #2: a reference-project feature goes through test-first on its finalCheck path", () => {
  const ctx = fixtureProject("feature-complete");
  const env = { GODOT_BIN: "godot" };
  assert.equal(runVerifyGate({ cwd: ctx.root, env }).block, false, "control: not enrolled");
  const id = JSON.parse(readFileSync(path.join(ctx.root, SCOPE_STATE), "utf8")).feature.id;
  recordImplDispatch(ctx.root, id);
  const v = runVerifyGate({ cwd: ctx.root, env });
  assert.equal(v.block, true, "an enrolled reference feature with no RED cannot stand as done");
  assert.match(v.payload.reason, /no RED run recorded/);
  rmSync(ctx.root, { recursive: true, force: true });
});

test("NEGATIVE CONTROL: a test weakened AFTER the green check blocks done", () => {
  const { root, gate, o } = verifiedProject();
  recordImplDispatch(root, "f1");
  redGreen(o);
  const p = path.join(root, tests[0]);
  writeFileSync(
    p,
    readFileSync(p, "utf8").replace("assert_eq(Streak.after([1, 0, 1]), 2)", "pass"),
  );
  const v = gate();
  assert.equal(v.block, true);
  assert.match(v.payload.reason, /weakened/);
});

test("NEGATIVE CONTROL: a green check older than the current verify epoch (a fix since) is refused", () => {
  // The runner records are epoch-bound too, so this asserts the test-first verdict on its own.
  const { root, o } = verifiedProject();
  recordImplDispatch(root, "f1");
  redGreen(o);
  const state = (startedAt) => ({ feature: { id: "f1", status: "done", startedAt } });
  assert.equal(testFirstReason(root, root, state("2000-01-01T00:00:00.000Z")), null);
  assert.match(
    testFirstReason(root, root, state("2999-01-01T00:00:00.000Z")),
    /predates the current verify epoch/,
  );
});
