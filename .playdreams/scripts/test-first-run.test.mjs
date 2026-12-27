// test-first.mjs run: one command that runs the tests AND records the run. The record holds the real
// result and exit code, the runner's exit code is passed on, and the turn-end gate (testFirstReason)
// accepts a feature whose worker used nothing else.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  readRecord,
  recordImplDispatch,
  recordPath,
  testFirstReason,
  updateRecord,
} from "./lib/test-first-store.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { recordedRun } from "./test-first.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ENGINES = {
  godot: {
    file: "tests/test_streak.gd",
    text: "extends GutTest\nfunc test_grace() -> void:\n\tassert_eq(Streak.after([1, 0, 1]), 2)\n",
    argv: ["godot", "-s", "addons/gut/gut_cmdln.gd", "-gtest=res://tests/test_streak.gd", "-gexit"],
    runner: "gut",
  },
  unity: {
    file: "Assets/Tests/StreakTests.cs",
    text: "class StreakTests {\n  [Test]\n  public void Grace() { Assert.AreEqual(2, Streak.After(1)); }\n}\n",
    argv: ["node", "unity-test.mjs", "--project", ".", "--mode", "EditMode"],
    runner: "unity-test",
  },
  web: {
    file: "tests/total.test.mjs",
    text: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/total.mjs";\ntest("totals", () => {\n  assert.equal(total([2, 3]), 5);\n});\n',
    argv: [process.execPath, "--test", "tests/total.test.mjs"],
    runner: "node-test",
  },
};

function project(engine = "godot", status = null) {
  const root = makeTempDir("tfr-");
  const E = ENGINES[engine];
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  const ledger = (st) =>
    w(
      SCOPE_STATE,
      JSON.stringify({
        lane: "production",
        stage: "implementation",
        engine: { engine },
        feature: { id: "F1", status: st },
      }),
    );
  w(E.file, E.text);
  w("src/total.mjs", "export const total = () => 0;\n");
  ledger(status);
  let calls = 0;
  // A runner that reports `status` for each test file it is asked about.
  const fake =
    (st, code, failure = st === "fail" ? "assertion" : null) =>
    (_argv, o) => {
      calls++;
      const cases = o.tests.map((file) => ({ file, name: "grace", status: st, failure }));
      return { runner: E.runner, code, tail: "tail", cases };
    };
  const go = (run, extra = {}) =>
    recordedRun({ root, cwd: root, id: "F1", tests: [E.file], argv: E.argv, run, ...extra });
  return {
    root,
    E,
    w,
    ledger,
    go,
    FAIL: fake("fail", 1),
    PASS: fake("pass", 0),
    fake,
    calls: () => calls,
    rec: () => readRecord(root, "F1"),
    turnEnd: () => testFirstReason(root, root, JSON.parse(readFileSync(join(root, SCOPE_STATE)))),
  };
}

for (const engine of Object.keys(ENGINES))
  test(`${engine}: fail, then pass, with this command alone satisfies the turn-end gate`, () => {
    const p = project(engine);
    recordImplDispatch(p.root, "F1");
    p.ledger("built");
    assert.match(p.turnEnd(), /no RED run recorded/);
    const r = p.go(p.FAIL);
    assert.equal(r.exitCode, 1);
    assert.equal(p.rec().reds.length, 1, "the first failing run is the red");
    assert.equal(p.rec().runs[0].result, "fail");
    assert.equal(p.rec().runs[0].exitCode, 1);
    assert.match(p.turnEnd(), /no passing test-first check/);
    const g = p.go(p.PASS);
    assert.equal(g.exitCode, 0);
    assert.equal(p.rec().runs[1].result, "pass");
    assert.equal(p.rec().checks.at(-1).ok, true);
    assert.equal(p.turnEnd(), null, "the gate accepts the record");
    assert.equal(p.calls(), 2, "each command ran the tests once");
  });

test("a failing run after green is recorded as failing and closes the gate again", () => {
  const p = project("godot", "built");
  recordImplDispatch(p.root, "F1");
  p.go(p.FAIL);
  p.go(p.PASS);
  assert.equal(p.turnEnd(), null);
  assert.equal(p.go(p.FAIL).exitCode, 1);
  assert.equal(p.rec().reds.length, 1, "the same tests are not a second red");
  assert.equal(p.rec().checks.at(-1).ok, false);
  assert.match(p.turnEnd(), /no passing test-first check/);
});

test("the runner's own exit code is passed on and recorded, whatever it is", () => {
  const p = project();
  assert.equal(p.go(p.fake("fail", 7)).exitCode, 7);
  assert.equal(p.rec().runs.at(-1).exitCode, 7);
  assert.equal(p.rec().reds.at(-1).exitCode, 7);
});

test("a pass with no failing run before it is recorded as a run, never as a check", () => {
  const p = project("godot", "built");
  recordImplDispatch(p.root, "F1");
  const r = p.go(p.PASS);
  assert.equal(r.exitCode, 0);
  assert.equal(p.rec().runs[0].result, "pass");
  assert.deepEqual([p.rec().reds.length, p.rec().checks.length], [0, 0]);
  assert.match(r.lines.join("\n"), /no failing run/);
  assert.match(p.turnEnd(), /no RED run recorded/);
});

test("a run that never tested the named files is no pass, even with exit 0", () => {
  const p = project("godot", "built");
  recordImplDispatch(p.root, "F1");
  p.go(p.FAIL);
  const none = () => ({ runner: "gut", code: 0, tail: "", cases: [] });
  const skipped = p.fake("skip", 0);
  for (const run of [none, skipped]) {
    assert.equal(p.go(run).exitCode, 2);
    assert.equal(p.rec().runs.at(-1).result, "no-evidence");
    assert.equal(p.rec().runs.at(-1).exitCode, 0, "the real code stays in the record");
    assert.ok(!p.rec().checks.at(-1).ok);
  }
  const odd = p.go(p.fake("fail", 0));
  assert.equal(odd.exitCode, 2, "a failed case is never exit 0");
  const dead = () => ({ runner: "gut", code: null, tail: "ENOENT", cases: null });
  assert.equal(p.go(dead).exitCode, 2);
  assert.equal(p.rec().runs.at(-1).result, "not-run");
});

test("NEGATIVE CONTROL: a weakened test does not become green", () => {
  const p = project("godot", "built");
  recordImplDispatch(p.root, "F1");
  p.go(p.FAIL);
  p.w(p.E.file, p.E.text.replace("assert_eq(Streak.after([1, 0, 1]), 2)", "assert_true(true)"));
  const r = p.go(p.PASS);
  assert.equal(r.exitCode, 2, "a pass the check refuses is never exit 0");
  assert.equal(p.rec().runs.at(-1).exitCode, 0, "the real code stays in the record");
  assert.equal(p.rec().checks.at(-1).ok, false);
  assert.match(r.lines.join("\n"), /weakened|assert/i);
  assert.match(p.turnEnd(), /no passing test-first check/);
});

test("a pass of one command reruns the other red commands before it counts as green", () => {
  const p = project("godot", "built");
  p.w("tests/test_b.gd", p.E.text.replace("test_grace", "test_b"));
  const b = { tests: ["tests/test_b.gd"], argv: [...p.E.argv, "-gb"] };
  p.go(p.FAIL);
  p.go(p.FAIL, b);
  const onlyB = (argv, o) => (argv.includes("-gb") ? p.PASS : p.FAIL)(argv, o);
  assert.equal(p.go(onlyB, b).exitCode, 2);
  assert.equal(p.rec().checks.at(-1).ok, false, "the first command still fails");
  assert.equal(p.go(p.PASS, b).exitCode, 0);
  assert.equal(p.rec().checks.at(-1).ok, true);
});

test("a command that cannot be recorded is not run: exit 2, nothing written", () => {
  const p = project();
  const never = () => assert.fail("not run");
  for (const extra of [
    { argv: [process.execPath, "-e", "0"] },
    { argv: [] },
    { tests: [] },
    { tests: ["tests/missing.gd"] },
  ]) {
    const r = p.go(never, extra);
    assert.equal(r.exitCode, 2, JSON.stringify(extra));
    assert.equal(p.rec(), null);
  }
  const file = recordPath(p.root, "F1");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "{ damaged");
  assert.equal(p.go(never).exitCode, 2);
  assert.equal(readFileSync(file, "utf8"), "{ damaged", "a damaged record is not overwritten");
});

test("fields this version does not know are kept", () => {
  const p = project();
  updateRecord(p.root, "F1", (r) => ({ ...r, later: { a: 1 }, reds: [], checks: [] }));
  p.go(p.FAIL);
  p.go(p.PASS);
  assert.deepEqual(p.rec().later, { a: 1 });
});

test("Unity: a compile error first does not cost a new feature its runner", () => {
  const p = project("unity");
  const broken = () => ({
    runner: "unity-test",
    code: 2,
    tail: "",
    cases: null,
    problem: "CS0103",
  });
  assert.equal(p.go(broken).exitCode, 2);
  assert.equal(p.rec().runs[0].result, "fail");
  p.go(p.FAIL);
  assert.equal(p.rec().reds.length, 1);
});

test("Unity feature from before the runner: runs and records, claims no check", () => {
  const p = project("unity", "built");
  const r = p.go(p.PASS);
  assert.equal(r.exitCode, 0);
  assert.equal(p.rec().runs.length, 1);
  assert.deepEqual([p.rec().reds.length, p.rec().checks.length], [0, 0]);
  assert.match(r.lines.join("\n"), /not verified, no Unity runner/);
});

test("CLI, real node --test: shows the runner's output, records, passes the exit code on", () => {
  const p = project("web");
  const link = join(p.root, ".playdreams", "scripts");
  symlinkSync(SCRIPTS, link, "junction"); // the CLI's project root is where its file lies
  const cli = (...args) =>
    spawnSync(
      process.execPath,
      ["--preserve-symlinks", "--preserve-symlinks-main", join(link, "test-first.mjs"), ...args],
      { cwd: p.root, env: spawnEnvForTests(), encoding: "utf8", windowsHide: true },
    );
  const args = ["run", "--feature", "F1", "--tests", p.E.file, "--", ...p.E.argv];
  try {
    const red = cli(...args);
    assert.equal(red.status, 1, red.stderr);
    assert.match(red.stdout, /totals/);
    assert.match(red.stdout, /0 !== 5/, "why it failed, so nobody runs the tests again to see it");
    assert.equal(p.rec().reds.length, 1);
    p.w(
      "src/total.mjs",
      'console.log("x".repeat(300_000) + " END");\nexport const total = (x) => x[0] + x[1];\n',
    );
    const green = cli(...args);
    assert.equal(green.status, 0, green.stderr);
    assert.match(green.stdout, /x END/, "long output is not cut off");
    assert.equal(p.rec().checks.at(-1).ok, true);
    assert.equal(cli("run", "--feature", "F1").status, 2);
  } finally {
    rmSync(link, { force: true });
  }
  assert.ok(existsSync(join(SCRIPTS, "test-first.mjs")));
});
