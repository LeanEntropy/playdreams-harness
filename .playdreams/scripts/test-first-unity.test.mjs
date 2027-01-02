// Unity opts in to test-first per feature. A feature enrolled as new has `runner=unity-test` in its
// marker file and is held to the whole rule; every feature from before keeps the "not verified" notice
// in red, check, the turn-end check and done-proof (testFirstBlock), for good.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide } from "../hooks/feature-dispatch-gate.mjs";
import {
  ENROLL_DIR,
  enroll,
  isNewFeature,
  readRecord,
  recordImplDispatch,
  recordPath,
  testFirstBlock,
} from "./lib/test-first-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { check, checkVerdict, red, redVerdict } from "./test-first.mjs";

const FILE = "Assets/Tests/StreakTests.cs";
const CS = `class StreakTests {
  [TestCase(1, 1)]
  [TestCase(2, 3)]
  public void Counts(int n, int want) { Assert.AreEqual(want, Streak.After(n)); }
}
`;
const NOTICE = /test-first: not verified, no Unity runner/;
const argv = ["node", "unity-test.mjs", "--project", "."];
const cases = (status, failure = null) =>
  ["1,1", "2,3"].map((p) => ({ file: FILE, name: `T::StreakTests.Counts(${p})`, status, failure }));
const runs = (code, list) => () => ({ runner: "unity-test", code, tail: "", cases: list });
const FAIL = runs(1, cases("fail", "assertion"));
const PASS = runs(0, cases("pass"));
const never = () => assert.fail("no command runs for a feature without a runner");

function project(status = null, { engine = "unity", testFirst } = {}) {
  const root = makeTempDir("tfu-");
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  const ledger = (st, extra = {}) =>
    w(
      SCOPE_STATE,
      JSON.stringify({
        lane: "production",
        stage: "implementation",
        engine: { engine },
        feature: { id: "F1", status: st, ...extra },
      }),
    );
  w(FILE, CS);
  ledger(status, testFirst ? { testFirst } : {});
  const o = { root, cwd: root, id: "F1" };
  const state = () => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  return {
    root,
    w,
    ledger,
    state,
    marker: () => readFileSync(join(root, ENROLL_DIR, "F1"), "utf8"),
    red: (run = FAIL) => red({ ...o, tests: [FILE], argv, run }),
    check: (run = PASS, accept = false) => check({ ...o, run, accept }),
    turnEnd: () => testFirstBlock(root, state(), "F1"),
  };
}
const OPTED_IN = /^\S+\nrunner=unity-test\n$/;

test("a new feature: its first red enrols it; green moves it and satisfies the turn-end check", () => {
  const p = project();
  assert.equal(p.red().ok, true);
  assert.match(p.marker(), OPTED_IN);
  p.ledger("built");
  assert.match(p.turnEnd().payload.reason, /no passing test-first check/);
  assert.equal(p.check(FAIL, true).ok, false);
  assert.equal(p.state().feature.status, "built");
  const v = checkVerdict("F1", p.check(PASS, true));
  assert.equal(v.status, "pass");
  assert.equal(p.state().feature.status, "reviewed");
  assert.deepEqual(p.turnEnd(), { block: false });
});

test("NEGATIVE CONTROL: a refused red (exceptions only) neither records nor enrols", () => {
  const p = project();
  const r = p.red(runs(1, cases("fail", "error")));
  assert.equal(r.ok, false);
  assert.match(r.reason, /on an ASSERTION/);
  assert.equal(readRecord(p.root, "F1"), null);
  assert.equal(existsSync(join(p.root, ENROLL_DIR, "F1")), false);
});

test("an opted-in feature is held to the rule: a weakened test or a lost parameter set fails", () => {
  const p = project();
  p.red();
  p.check();
  p.w(FILE, CS.replace("  [TestCase(2, 3)]\n", ""));
  const g = p.check(runs(0, cases("pass").slice(0, 1)));
  assert.equal(g.ok, false);
  assert.match(g.violations[0].detail, /TestCase\(2,3\)/);
  assert.match(g.failing[0].problems.join(), /Counts\(2,3\)" did not run and pass/);
  p.w(FILE, CS.replace("Assert.AreEqual(want, Streak.After(n))", "Assert.IsTrue(true)"));
  assert.match(p.check().violations[0].detail, /Assert\.AreEqual\(want,Streak\.After\(n\)\)/);
  assert.match(p.turnEnd().payload.reason, /no passing|weakened/);
});

test("the dispatch gate opts a fresh feature in, although it moves the ledger first", () => {
  const p = project();
  const prompt = "ROLE: impl\nFEATURE: F1";
  const payload = { tool_name: "Task", tool_use_id: "t1", tool_input: { prompt } };
  assert.equal(decide(payload, { root: p.root }).block, false);
  assert.equal(p.state().feature.status, "built");
  assert.match(p.marker(), OPTED_IN);
  assert.match(p.turnEnd().payload.reason, /no RED run recorded/);
  assert.equal(decide(payload, { root: p.root }).block, false, "a second dispatch");
  assert.match(p.marker(), OPTED_IN);
});

test("BACK-COMPAT: a feature enrolled before the update behaves as before, for good", () => {
  for (const status of [null, "built", "fixed"]) {
    const p = project(status);
    p.w(join(ENROLL_DIR, "F1"), "2026-12-01T00:00:00.000Z\n"); // the marker 1.216.0 writes
    const r = p.red(never);
    assert.match(redVerdict("F1", r, 1).reason, NOTICE);
    assert.equal(redVerdict("F1", r, 1).status, "unverifiable");
    recordImplDispatch(p.root, "F1");
    enroll(p.root, "F1", undefined, { fresh: true });
    assert.equal(p.marker(), "2026-12-01T00:00:00.000Z\n", "the marker never changes");
    p.ledger("built", { testFirst: true });
    const v = checkVerdict("F1", p.check(never, true));
    assert.equal(v.status, "unverifiable");
    assert.match(v.reason, /no Unity runner.*feature F1: reviewed/);
    assert.equal(p.turnEnd().block, false);
    assert.match(p.turnEnd().warning, NOTICE);
  }
});

test("BACK-COMPAT: a feature with earlier work but no marker is not new", () => {
  const lost = project("built", { testFirst: true }); // the marker file was lost
  assert.match(lost.red(never).reason, NOTICE);
  assert.match(lost.turnEnd().warning, NOTICE);
  recordImplDispatch(lost.root, "F1");
  assert.doesNotMatch(lost.marker(), /runner=/);
  const started = project("built"); // work began before anything enrolled it
  assert.match(started.red(never).reason, NOTICE);
  const recorded = project();
  recorded.w(
    recordPath("", "F1").replace(/^[\\/]+/, ""),
    JSON.stringify({ version: 1, feature: "F1", implDispatches: [], reds: [], checks: [] }),
  );
  assert.equal(isNewFeature(recorded.root, "F1"), false);
  const prompt = "ROLE: impl\nFEATURE: F1";
  const payload = { tool_name: "Task", tool_use_id: "t1", tool_input: { prompt } };
  const running = project("built");
  assert.equal(decide(payload, { root: running.root }).block, false);
  assert.doesNotMatch(running.marker(), /runner=/);
  assert.match(running.turnEnd().warning, NOTICE);
});

test("other engines: the marker file stays one line, and red enrols nothing", () => {
  const p = project(null, { engine: "godot" });
  assert.equal(p.red().ok, true);
  assert.equal(existsSync(join(p.root, ENROLL_DIR, "F1")), false);
  recordImplDispatch(p.root, "F1");
  assert.match(p.marker(), /^\S+\n$/);
});
