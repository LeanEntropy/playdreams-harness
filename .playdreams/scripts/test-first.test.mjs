// Safeguards 2 + 3 (plan 8.1): test-first acceptance and test integrity, through test-first.mjs.
// Negative controls: a "red" whose tests already PASS on the untouched code is refused; a green bought
// by weakening a red-recorded test fails `check`. Runner evidence is injected (a GUT-shaped report)
// except where a real `node --test` spawn is the point (no shell).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addClause, addRule } from "./lib/feature-contract-core.mjs";
import { writeContract } from "./lib/feature-contract-store.mjs";
import { readRecord, updateRecord } from "./lib/test-first-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { check, checkVerdict, red, redVerdict } from "./test-first.mjs";
import { EXIT } from "./verdict.mjs";

const CLI = fileURLToPath(new URL("./test-first.mjs", import.meta.url));
const TEST = `extends GutTest
func test_streak_grace() -> void:  # AC: R1.1
\tassert_eq(Streak.after([1, 0, 1]), 2)
`;
const tests = ["tests/test_streak.gd"];
const GUT = [
  "godot",
  "-s",
  "addons/gut/gut_cmdln.gd",
  "-gtest=res://tests/test_streak.gd",
  "-gexit",
];
const kase = (status) => ({
  file: tests[0],
  name: "test_streak_grace",
  status,
  failure: status === "fail" ? "assertion" : null,
});
const runs = (status, code) => () => ({ runner: "gut", code, tail: "", cases: [kase(status)] });
const FAIL = runs("fail", 1);
const PASS = runs("pass", 0);

function project({ contract = false, feature = { id: "F1", status: "built" } } = {}) {
  const root = makeTempDir("tf-");
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "tests/test_streak.gd"), TEST);
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({ lane: "production", stage: "implementation", feature }),
  );
  if (contract) {
    writeContract(root, "F1", (c) =>
      addRule(c, { quote: "One missed day is forgiven.", date: "2026-10-01", source: "chat-1" }),
    );
    writeContract(root, "F1", (c) => addClause(c, { rule: "R1", expect: "one grace day" }));
  }
  return root;
}
const opts = (root, extra = {}) => ({ root, cwd: root, id: "F1", ...extra });
const doRed = (root, run = FAIL) => red({ ...opts(root), tests, argv: GUT, run });
const ledger = (root) => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));

test("NEGATIVE CONTROL: a red whose tests PASS on the untouched code is refused, nothing recorded", () => {
  const root = project();
  const r = doRed(root, PASS);
  assert.equal(r.ok, false);
  assert.match(r.reason, /NOT RED/);
  assert.equal(readRecord(root, "F1"), null);
});

test("a failing run records the red with its cases and each test file's snapshot", () => {
  const root = project();
  assert.equal(doRed(root).ok, true);
  const rec = readRecord(root, "F1");
  assert.equal(rec.reds.length, 1);
  assert.equal(rec.reds[0].exitCode, 1);
  assert.deepEqual(rec.reds[0].cases, [kase("fail")]);
  assert.deepEqual(rec.reds[0].tests[0].snapshot.tests, ["test_streak_grace"]);
});

test("a hollow test file (no assertion) cannot record a red", () => {
  const root = project();
  writeFileSync(join(root, "tests/test_streak.gd"), "func test_x() -> void:\n\tpass\n");
  const r = doRed(root);
  assert.equal(r.ok, false);
  assert.match(r.reason, /hollow/);
});

test("REVIEW #3 (reviewer's scenario): an exit-code-only command is refused at red and check", () => {
  const root = project();
  const flagged = [process.execPath, "-e", "process.exit(process.env.TF_FLAG ? 1 : 0)"];
  const r = red({ ...opts(root), tests, argv: flagged });
  assert.equal(r.ok, false);
  assert.match(r.reason, /unsupported test runner/);
  assert.equal(readRecord(root, "F1"), null, "nothing recorded");
  // a red recorded before runner evidence existed is UNVERIFIABLE at check, never green
  updateRecord(root, "F1", (rec) => {
    rec.reds.push({ at: "2026-01-01T00:00:00.000Z", cmd: flagged, exitCode: 1, tests: [] });
    return rec;
  });
  const v = checkVerdict("F1", check({ ...opts(root), run: PASS }));
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /without runner evidence/);
});

test("REVIEW #3: real node --test red -> implement -> green", () => {
  const root = makeTempDir("tf-node-");
  mkdirSync(join(root, "tests"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/total.mjs"), "export const total = () => 0;\n");
  writeFileSync(
    join(root, "tests/total.test.mjs"),
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/total.mjs";\ntest("totals", () => {\n  assert.equal(total([2, 3]), 5);\n});\n',
  );
  const o = { root, cwd: root, id: "N1", tests: ["tests/total.test.mjs"] };
  const argv = [process.execPath, "--test", "tests/total.test.mjs"];
  assert.equal(red({ ...o, argv }).ok, true);
  assert.equal(check(o).ok, false, "still red");
  writeFileSync(join(root, "src/total.mjs"), "export const total = (x) => x[0] + x[1];\n");
  assert.equal(check(o).ok, true);
});

test("check without a red fails; red then green passes", () => {
  const root = project();
  assert.equal(check({ ...opts(root), run: PASS }).ok, false);
  doRed(root);
  const g = check({ ...opts(root), run: PASS });
  assert.equal(g.ok, true);
  assert.equal(readRecord(root, "F1").checks.at(-1).ok, true);
});

test("check fails while the red case still fails, or when the red case no longer runs", () => {
  const root = project();
  doRed(root);
  const g = check({ ...opts(root), run: FAIL });
  assert.equal(g.ok, false);
  assert.equal(g.failing.length, 1);
  const gone = () => ({
    runner: "gut",
    code: 0,
    tail: "",
    cases: [{ ...kase("pass"), name: "x" }],
  });
  assert.match(
    check({ ...opts(root), run: gone }).failing[0].problems.join(),
    /did not run and pass/,
  );
});

test("NEGATIVE CONTROL (integrity): weakening the red-recorded test fails check even when the run is green", () => {
  for (const weaken of [
    (t) => t.replace("assert_eq(Streak.after([1, 0, 1]), 2)", "assert_true(true)"),
    (t) => t.replace("\tassert_eq", "\tpending()\n\tassert_eq"),
    () => "extends GutTest\n",
  ]) {
    const root = project();
    doRed(root);
    const p = join(root, "tests/test_streak.gd");
    writeFileSync(p, weaken(readFileSync(p, "utf8")));
    const g = check({ ...opts(root), run: PASS });
    assert.equal(g.ok, false, "a green bought by weakening the test is refused");
    assert.ok(g.violations.length > 0);
  }
});

test("REVIEW #8 (reviewer's scenario): a later RED cannot erase an earlier red's obligations", () => {
  const root = project();
  doRed(root);
  const p = join(root, "tests/test_streak.gd");
  writeFileSync(
    p,
    TEST.replace("assert_eq(Streak.after([1, 0, 1]), 2)", "assert_eq(Streak.after([1]), 1)"),
  );
  const again = doRed(root);
  assert.equal(again.ok, false, "the weakened file may not be re-snapshotted");
  assert.match(again.reason, /earlier RED obligations no longer hold/);
  assert.equal(readRecord(root, "F1").reds.length, 1);
  // even a record that holds a later, weaker snapshot is audited against EVERY red
  updateRecord(root, "F1", (rec) => {
    const weak = structuredClone(rec.reds[0]);
    weak.tests[0].snapshot.asserts = ["assert_eq(Streak.after([1]),1)"];
    rec.reds.push({ ...weak, at: "2999-01-01T00:00:00.000Z" });
    return rec;
  });
  const g = check({ ...opts(root), run: PASS });
  assert.equal(g.ok, false);
  assert.match(
    g.violations.map((v) => v.detail).join(),
    /assert_eq\(Streak\.after\(\[1,0,1\]\),2\)/,
  );
});

test("every contract clause needs a red-recorded test tagged AC: <clause>", () => {
  const root = project({ contract: true });
  writeFileSync(join(root, "tests/test_streak.gd"), TEST.replace("# AC: R1.1", ""));
  doRed(root);
  const g = check({ ...opts(root), run: PASS });
  assert.equal(g.ok, false);
  assert.deepEqual(g.uncovered, ["R1.1"]);
  const tagged = project({ contract: true });
  doRed(tagged);
  assert.equal(check({ ...opts(tagged), run: PASS }).ok, true);
});

test("--accept moves the active ledger feature built -> reviewed only on green", () => {
  const root = project();
  doRed(root);
  check({ ...opts(root), accept: true, run: FAIL });
  assert.equal(ledger(root).feature.status, "built", "red check: not moved");
  const g = check({ ...opts(root), accept: true, run: PASS });
  assert.equal(ledger(root).feature.status, "reviewed");
  assert.equal(checkVerdict("F1", g).status, "pass");
});

test("REVIEW #6 (reviewer's scenario): --accept on a fresh (status null) feature FAILS with the remedy", () => {
  const root = project({ feature: { id: "F1", status: null } });
  doRed(root);
  const g = check({ ...opts(root), accept: true, run: PASS });
  assert.equal(g.ok, false, "never reported as accepted");
  assert.match(g.acceptError, /not started \(status null\)/);
  assert.match(g.acceptError, /set-feature --status built/);
  const v = checkVerdict("F1", g);
  assert.equal(v.status, "fail");
  assert.equal(ledger(root).feature.status, null);
  const other = project({ feature: { id: "F2", status: "built" } });
  doRed(other);
  assert.match(
    check({ ...opts(other), accept: true, run: PASS }).acceptError,
    /active ledger feature is F2/,
  );
});

const toUnity = (root) =>
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({ ...ledger(root), engine: { engine: "unity" } }),
  );
const never = () => assert.fail("no command runs without a runner");

test("Unity: red and check are not verified (exit 2); --accept still moves built -> reviewed and says so", () => {
  const root = project();
  toUnity(root);
  const r = redVerdict("F1", doRed(root, never), tests.length);
  assert.equal(EXIT[r.status], 2);
  assert.match(r.reason, /test-first: not verified, no Unity runner/);
  assert.equal(readRecord(root, "F1"), null, "nothing recorded");
  const plain = checkVerdict("F1", check({ ...opts(root), run: never }));
  assert.equal(EXIT[plain.status], 2);
  assert.match(plain.reason, /test-first: not verified, no Unity runner/);
  assert.equal(ledger(root).feature.status, "built", "check alone moves nothing");
  const accepted = checkVerdict("F1", check({ ...opts(root), accept: true, run: never }));
  assert.equal(EXIT[accepted.status], 2, "accepted is still not a pass");
  assert.match(accepted.reason, /not verified, no Unity runner.*feature F1: reviewed/);
  assert.equal(ledger(root).feature.status, "reviewed");
});

test("Unity: an --accept that cannot move the feature FAILS; a weakened recorded test is never accepted", () => {
  const fresh = project({ feature: { id: "F1", status: null } });
  toUnity(fresh);
  const v = checkVerdict("F1", check({ ...opts(fresh), accept: true, run: never }));
  assert.equal(v.status, "fail");
  assert.match(v.detail, /not started \(status null\)/);
  assert.doesNotMatch(v.detail, /GREEN/);
  const weak = project();
  doRed(weak);
  toUnity(weak);
  writeFileSync(
    join(weak, tests[0]),
    TEST.replace("assert_eq(Streak.after([1, 0, 1]), 2)", "pass"),
  );
  const w = check({ ...opts(weak), accept: true, run: never });
  assert.equal(checkVerdict("F1", w).status, "fail");
  assert.equal(ledger(weak).feature.status, "built");
});

test("CLI: red refuses an unsupported command with exit 1 (real spawn, no shell)", () => {
  const root = project();
  let code = 0;
  try {
    execFileSync(
      process.execPath,
      [CLI, "red", "--feature", "F1", "--tests", tests[0], "--", process.execPath, "-e", "0"],
      { cwd: root, stdio: "pipe", windowsHide: true },
    );
  } catch (e) {
    code = e.status;
  }
  assert.equal(code, 1);
});

test("check with no red recorded is UNVERIFIABLE (exit 2), never a pass (verdict contract)", () => {
  const root = project();
  const v = checkVerdict("F1", check(opts(root)));
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /no red recorded/);
  let code = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [CLI, "check", "--feature", "TFNoRedProbe9"], {
      cwd: root,
      stdio: "pipe",
      windowsHide: true,
    });
  } catch (e) {
    code = e.status;
    stderr = String(e.stderr);
  }
  assert.equal(code, 2);
  assert.match(stderr, /\[\?\] UNVERIFIABLE/);
});

test("checkVerdict: green counts its subjects; a failing check is FAIL", () => {
  const root = project({ contract: true });
  doRed(root);
  const green = checkVerdict("F1", check({ ...opts(root), run: PASS }));
  assert.equal(green.status, "pass");
  assert.equal(green.checked, 3, "1 test file + 1 clause + 1 command");
  const bad = checkVerdict("F1", check({ ...opts(root), run: FAIL }));
  assert.equal(bad.status, "fail");
});
