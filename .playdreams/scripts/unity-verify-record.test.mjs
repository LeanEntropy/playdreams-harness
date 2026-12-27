import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import { encodePng } from "./png-codec.mjs";
import { parseTestsRun } from "./unity-verify-record.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "unity-verify-record.mjs");

function tempRoot() {
  const root = makeTempDir("pd-unity-rec-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  writeFileSync(
    path.join(root, STATE_DIR, "scope-state.json"),
    JSON.stringify({ feature: { id: "F-8", status: "built" } }),
  );
  return root;
}
const readVerify = (root) => JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));

function writePng(file, varied) {
  const w = 32;
  const h = 32;
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = varied ? (i * 7) % 256 : 0;
    data[i * 4 + 1] = varied ? (i * 13) % 256 : 0;
    data[i * 4 + 2] = varied ? (i * 29) % 256 : 0;
    data[i * 4 + 3] = 255;
  }
  writeFileSync(file, encodePng({ width: w, height: h, data }));
  return file;
}

// exit code + stdout of the CLI (it exits 1 on a failed/unrecordable verdict, by design)
function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      windowsHide: true,
      encoding: "utf8",
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status ?? 1, stdout: String(e.stdout ?? "") };
  }
}

// ── the NUnit parser (tolerant of the shapes `tests-run --raw` emits, fail-closed) ──

test("parseTestsRun: an NUnit counts summary", () => {
  const r = parseTestsRun({ testCount: 12, passCount: 12, failCount: 0, skipCount: 0 });
  assert.equal(r.ok, true);
  assert.deepEqual([r.passed, r.failed, r.total], [12, 0, 12]);
  const bad = parseTestsRun({ testCount: 12, passCount: 11, failCount: 1 });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /1 test\(s\) failed/);
});

test("parseTestsRun: a per-test result array; an unknown outcome is NOT a pass", () => {
  assert.equal(parseTestsRun({ results: [{ name: "a", result: "Passed" }] }).ok, true);
  const mixed = parseTestsRun([
    { name: "a", result: "Passed" },
    { name: "b", result: "Failed" },
    { name: "c", result: "Skipped" },
  ]);
  assert.deepEqual([mixed.ok, mixed.passed, mixed.failed, mixed.skipped], [false, 1, 1, 1]);
  assert.equal(parseTestsRun([{ name: "a", result: "Weird" }]).ok, false, "unknown -> not a pass");
});

test("parseTestsRun: the MCP {content:[{text}]} envelope, JSON or plain text inside", () => {
  const json = parseTestsRun({
    isError: false,
    content: [{ type: "text", text: JSON.stringify({ passCount: 3, failCount: 0 }) }],
  });
  assert.equal(json.ok, true);
  const text = parseTestsRun({
    content: [{ type: "text", text: "Test run finished\nPassed: 5  Failed: 0  Skipped: 1" }],
  });
  assert.deepEqual([text.ok, text.passed, text.failed, text.skipped], [true, 5, 0, 1]);
  assert.equal(parseTestsRun({ isError: true, content: [{ text: "boom" }] }).ok, false);
});

test("parseTestsRun FAILS CLOSED: unparseable payload and a zero-test run are never a pass", () => {
  const junk = parseTestsRun("not json at all, no counts here");
  assert.equal(junk.ok, false);
  assert.equal(junk.unparseable, true);
  assert.match(junk.reason, /fail closed/);
  assert.equal(parseTestsRun("").ok, false);
  assert.equal(parseTestsRun({}).ok, false);
  const empty = parseTestsRun({ testCount: 0, passCount: 0, failCount: 0 });
  assert.equal(empty.ok, false, "a mistyped testClass matches 0 tests — that is not a green run");
  assert.match(empty.reason, /0 tests passed/);
});

test("parseTestsRun: a success flag without counts is NOT VERIFIED; a false flag is a failure", () => {
  for (const raw of [
    { success: true },
    { ok: true },
    { isError: false },
    { isError: false, content: [] },
    { status: "success", structured: { result: { success: true } } },
  ]) {
    const r = parseTestsRun(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(r.status, "not-verified", JSON.stringify(raw));
    assert.match(r.reason, /the run reported success but no test counts/);
    assert.match(r.reason, /run the Unity tests again with results included/);
  }
  const failed = parseTestsRun({ success: false });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, undefined, "a reported failure is a failure, not unknown");
  assert.equal(parseTestsRun({ success: false, data: { ok: true } }).status, undefined);
});

test("parseTestsRun: counts beside or after a nested success flag still decide", () => {
  const counts = { passCount: 5, failCount: 0 };
  assert.equal(parseTestsRun({ structured: { success: true }, result: counts }).ok, true);
  assert.equal(parseTestsRun({ data: { ok: true }, ...counts }).passed, 5);
  const content = [{ type: "text", text: '{"success":true}' }];
  assert.equal(parseTestsRun({ content }).status, "not-verified");
  assert.equal(parseTestsRun({ content, structured: counts }).passed, 5);
  assert.equal(parseTestsRun({ data: { ok: true }, passCount: 4, failCount: 1 }).failed, 1);
});

// ── the CLI: the record is DERIVED from the tool result, not typed ──

test("a FAILING tests-run writes smoke.ok:false AND tests.ok:false (--section both)", () => {
  const root = tempRoot();
  try {
    const f = path.join(root, "tr.json");
    writeFileSync(f, JSON.stringify({ testCount: 4, passCount: 3, failCount: 1 }));
    const r = runCli(["--from-tests-run", f, "--section", "both", "--root", root]);
    assert.equal(r.code, 1, "a red run exits nonzero");
    const s = readVerify(root);
    assert.equal(s.smoke.ok, false);
    assert.equal(s.tests.ok, false);
    assert.equal(s.smoke.failed, 1);
    assert.equal(s.smoke.featureId, "F-8", "bound to the active feature");
    assert.ok(s.smoke.ranAt, "freshness-stamped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a PASSING tests-run + a real PNG writes smoke, tests and a re-judged capture", () => {
  const root = tempRoot();
  try {
    const f = path.join(root, "tr.json");
    writeFileSync(f, JSON.stringify({ testCount: 6, passCount: 6, failCount: 0 }));
    const png = writePng(path.join(root, "shot.png"), true);
    const r = runCli(["--from-tests-run", f, "--section", "both", "--png", png, "--root", root]);
    assert.equal(r.code, 0);
    const s = readVerify(root);
    assert.equal(s.smoke.ok, true);
    assert.equal(s.tests.ok, true);
    assert.equal(s.capture.pngPath, png);
    assert.equal(s.capture.pixel.ok, true, "the PNG was actually decoded and judged");
    assert.equal(s.capture.featureId, "F-8");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: what each tests-run payload records, and its exit code", () => {
  const cases = [
    [{ success: true }, "not-verified", 1],
    [{ isError: false, content: [] }, "not-verified", 1],
    [{ passCount: 5, failCount: 0 }, "ran", 0],
    [{ testCount: 0, passCount: 0, failCount: 0 }, "failed", 1],
    [{ success: false }, "failed", 1],
  ];
  for (const [payload, status, code] of cases) {
    const root = tempRoot();
    const f = path.join(root, "tr.json");
    writeFileSync(f, JSON.stringify(payload));
    const r = runCli(["--from-tests-run", f, "--section", "both", "--root", root]);
    const label = JSON.stringify(payload);
    assert.equal(r.code, code, label);
    assert.equal(JSON.parse(r.stdout).ok, code === 0, label);
    const s = readVerify(root);
    for (const section of ["smoke", "tests"]) {
      assert.equal(s[section].status, status, label);
      assert.equal(s[section].ok, code === 0, label);
    }
    if (status === "not-verified") assert.match(s.tests.note, /no test counts/);
  }
});

test("CLI: a result that cannot be saved fails the command and is not listed as recorded", () => {
  const root = tempRoot();
  mkdirSync(path.join(root, FEATURE_VERIFY)); // a folder where the file goes: every write fails
  const f = path.join(root, "tr.json");
  writeFileSync(f, JSON.stringify({ passCount: 5, failCount: 0 }));
  const run = (...args) => {
    const r = runCli([...args, "--root", root]);
    return { code: r.code, out: JSON.parse(r.stdout) };
  };
  const failed = { code: 1, out: { ok: false, recorded: [] } };
  assert.deepEqual(run("--from-tests-run", f, "--section", "both"), failed);
  const png = writePng(path.join(root, "shot.png"), true);
  assert.deepEqual(run("--png", png), failed);
  assert.deepEqual(run("--from-tests-run", f, "--png", png), failed);
});

test("a BLANK PNG records NO capture and exits 1 (a black frame must not read as a pass)", () => {
  const root = tempRoot();
  try {
    const png = writePng(path.join(root, "black.png"), false);
    const r = runCli(["--png", png, "--root", root]);
    assert.equal(r.code, 1);
    assert.equal(
      existsSync(path.join(root, FEATURE_VERIFY)),
      false,
      "nothing recorded at all — the gate then blocks, correctly",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unparseable tests-run records ok:false with the reason (never a silent green)", () => {
  const root = tempRoot();
  try {
    const f = path.join(root, "tr.txt");
    writeFileSync(f, "the editor crashed");
    const r = runCli(["--from-tests-run", f, "--root", root]);
    assert.equal(r.code, 1);
    const s = readVerify(root);
    assert.equal(s.smoke.ok, false);
    assert.equal(s.smoke.status, "unparseable");
    assert.match(s.smoke.note, /fail closed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin 1.x tests-run shape: structured.result.Summary counts (observed on 1.7.1)", () => {
  const run = (failed) => ({
    status: "success",
    structured: {
      result: {
        Summary: {
          Status: failed ? "Failed" : "Passed",
          TotalTests: 1,
          PassedTests: failed ? 0 : 1,
          FailedTests: failed ? 1 : 0,
          SkippedTests: 0,
        },
        Results: [
          { Name: "PlaydreamsTests.BootSmokeTest.Boot", Status: failed ? "Failed" : "Passed" },
        ],
      },
    },
  });
  const ok = parseTestsRun(run(false));
  assert.equal(ok.ok, true);
  assert.equal(ok.passed, 1);
  const bad = parseTestsRun(run(true));
  assert.equal(bad.ok, false);
  assert.equal(bad.failed, 1);
  const listOnly = parseTestsRun({ structured: { result: { Results: [{ Status: "Failed" }] } } });
  assert.equal(listOnly.ok, false);
});
