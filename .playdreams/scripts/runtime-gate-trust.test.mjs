// Field regression lock: a Godot runtime gate (boot-smoke, capture, perf) never reports a PASS it
// cannot trust. Five cases, each pinned for every runner it applies to:
//   1. a pass alongside a SCRIPT ERROR / ERROR: line in Godot's output   -> fail
//   2. Godot's exit code and the result disagree                         -> never pass
//   3. the result is absent                                              -> never pass
//   4. the result checked zero subjects (tests / frames / screens)       -> never pass
//   5. a stale result left on disk is never read as this run's           -> never pass
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { readProbeResult, UNVERIFIABLE_RUN_STATUSES } from "./lib/perf-screen.mjs";
import { okAgrees, runCapture } from "./run-capture.mjs";
import { gateCaptureResult } from "./run-capture-cli.mjs";
import { runPerf } from "./run-perf.mjs";
import { runSmoke, smokeVerdict } from "./run-smoke.mjs";
import { featureVerdict } from "./verify-feature.mjs";
import { CHECKS } from "./verify-feature-checks.mjs";

const TOTALS = (failing = 0, tests = 5, scripts = 2) =>
  `Scripts          ${scripts}\nTests            ${tests}\nPassing tests    ${tests - failing}\nFailing tests    ${failing}\n`;
const PROGRESS = "[SMOKE-PROGRESS] screens=2 stateDelta=true\n";
const CLEAN = `${TOTALS()}${PROGRESS}`;
const smoke = (exitCode, output, extra = {}) => smokeVerdict({ exitCode, output, ...extra });

// A fake Godot child: emits `out` on stdout/stderr, then closes with `code` (next tick).
function child(code, { stdout = "", stderr = "" } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => {};
  setImmediate(() => {
    if (stdout) c.stdout.emit("data", stdout);
    if (stderr) c.stderr.emit("data", stderr);
    setImmediate(() => c.emit("close", code));
  });
  return c;
}
// Every runner warms the import first: spawn #1 is the import (exit 0), #2 the real run.
const spawnSeq = (run) => {
  let n = 0;
  return () => (n++ === 0 ? child(0) : run());
};

test("baseline: a clean smoke run passes (so every refusal below is the case under test)", () => {
  assert.equal(smoke(0, CLEAN).ok, true);
});

// ---- 1. pass + SCRIPT ERROR in the output ----

for (const line of [
  "SCRIPT ERROR: Invalid call. Nonexistent function 'foo' in base 'Node'.",
  'SCRIPT ERROR: Parse Error: Identifier "x" not declared in the current scope.',
  'ERROR: Failed to load script "res://a.gd" with error "Parse error".',
  "USER ERROR: boom",
]) {
  test(`1. smoke: exit 0 + a green summary + "${line.slice(0, 24)}..." is a fail`, () => {
    const v = smoke(0, `${CLEAN}${line}\n`);
    assert.equal(v.ok, false);
    assert.equal(v.errorCount, 1);
  });
}

test("1. smoke (runSmoke): a SCRIPT ERROR on stderr fails a GUT run that exits 0", async () => {
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn: spawnSeq(() =>
      child(0, { stdout: CLEAN, stderr: "SCRIPT ERROR: Invalid get index 'hp'.\n" }),
    ),
  });
  assert.equal(r.ok, false);
  assert.equal(r.errorCount, 1);
});

test("1. capture: a saved shot with a SCRIPT ERROR in the run's output is runtime_errors", async () => {
  const r = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: false }),
    drainGraceMs: 1000,
    spawnFn: () =>
      child(0, {
        stdout: "[SCREENSHOT] saved=screenshots/x.png label=x\n",
        stderr: "SCRIPT ERROR: Invalid call.\n",
      }),
  });
  assert.equal(r.status, "runtime_errors");
  assert.match(r.error, /^SCRIPT ERROR:/);
});

test("1. perf: a fresh metrics file beside a SCRIPT ERROR is runtime_errors (a fail)", () => {
  const r = readProbeResult({
    out: "SCRIPT ERROR: x\n",
    outPath: "/p/m.json",
    runId: "r",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ runId: "r", framesSampled: 60 }),
  });
  assert.equal(r.status, "runtime_errors");
  assert.equal(UNVERIFIABLE_RUN_STATUSES.has(r.status), false);
});

// ---- 2. exit code vs result disagree ----

test("2. smoke: a nonzero exit over a clean, green summary is a fail", () => {
  assert.equal(smoke(1, CLEAN).ok, false);
});

test("2. smoke: exit 0 while GUT's own summary counts failing tests is failing_tests", () => {
  const v = smoke(0, `${TOTALS(2)}${PROGRESS}`);
  assert.equal(v.ok, false);
  assert.equal(v.status, "failing_tests");
});

test("2. capture: a saved shot whose Godot then exits nonzero is an error, not ok", async () => {
  const r = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: false }),
    drainGraceMs: 1000,
    spawnFn: () => child(3, { stdout: "[SCREENSHOT] saved=screenshots/x.png label=x\n" }),
  });
  assert.equal(r.status, "error");
  assert.match(r.error, /exited 3/);
  assert.equal(okAgrees({ status: "ok" }, "", 0).status, "ok", "exit 0 + clean output stays ok");
  assert.equal(okAgrees({ status: "ok" }, "", null).status, "ok", "killed by us: code unknown");
});

test("2. perf (runPerf): a fresh, clean metrics file from a probe that exited nonzero fails", async () => {
  const r = await runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    runId: "r",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ runId: "r", framesSampled: 60, processMsAvg: 1 }),
    spawnFn: spawnSeq(() => child(1)),
  });
  assert.equal(r.status, "nonzero_exit");
  assert.equal(r.ok, false);
  assert.equal(UNVERIFIABLE_RUN_STATUSES.has(r.status), false, "a crash is a real defect: fail");
});

// ---- 3. result absent ----

test("3. smoke: a strict run with no GUT summary is no_tests, never a pass", () => {
  const v = smoke(0, PROGRESS, { strictCollection: true });
  assert.equal(v.ok, false);
  assert.equal(v.status, "no_tests");
});

test("3. smoke: an exit-0 run with NO output at all never passes the turn-end gate", async () => {
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://tests/integration/test_boot_smoke.gd",
    existsFn: () => true,
    spawnFn: spawnSeq(() => child(0)),
  });
  // The runner's migration hedge warns; the gate refuses the record it writes (no progress proof).
  const rec = { ok: r.ok, status: r.status, exitCode: r.exitCode, progress: r.progress };
  assert.notEqual(CHECKS.smoke(rec).why, null);
});

test("3. gate: an absent smoke record is missing, never a pass", () => {
  const v = featureVerdict(
    { smoke: null, tests: { ok: true }, capture: { pngPath: "x.png" } },
    { judgeFn: () => ({ ok: true }) },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
});

test("3. perf: no metrics file is never ok; capture: no marker is never ok", async () => {
  const p = readProbeResult({ out: "", outPath: "/p/m.json", runId: "r", existsFn: () => false });
  assert.equal(p.ok, false);
  const c = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: false }),
    spawnFn: () => child(0),
  });
  assert.equal(c.status, "no_marker");
});

// ---- 4. zero subjects checked ----

test("4. smoke: zero collected tests or scripts is no_tests, never a pass", () => {
  assert.equal(smoke(0, `${TOTALS(0, 0)}${PROGRESS}`).status, "no_tests");
  assert.equal(smoke(0, `${TOTALS(0, 0, 0)}${PROGRESS}`).status, "no_tests");
});

test("4. smoke: zero screens walked is hollow, never a pass", () => {
  const v = smoke(0, `${TOTALS()}[SMOKE-PROGRESS] screens=0 stateDelta=true\n`);
  assert.equal(v.ok, false);
  assert.equal(v.status, "hollow");
});

test("4. perf: a fresh metrics file with zero sampled frames is no_samples (unverifiable)", () => {
  const r = readProbeResult({
    out: "",
    outPath: "/p/m.json",
    runId: "r",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ runId: "r", framesSampled: 0 }),
  });
  assert.equal(r.status, "no_samples");
  assert.equal(UNVERIFIABLE_RUN_STATUSES.has("no_samples"), true);
});

test("4. capture: a burst that finished with zero saved frames is unverified, not ok", () => {
  const r = gateCaptureResult({ status: "ok", pngPaths: [], expected: 0 });
  assert.equal(r.status, "unverified");
});

// ---- 5. stale result on disk ----

test("5. perf: another run's metrics file is stale_metrics (unverifiable), never this run's", () => {
  const r = readProbeResult({
    out: "",
    outPath: "/p/m.json",
    runId: "this-run",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ runId: "old-run", framesSampled: 60 }),
  });
  assert.equal(r.status, "stale_metrics");
  assert.equal(UNVERIFIABLE_RUN_STATUSES.has(r.status), true);
});

test("5. smoke: the verdict is derived only from THIS run's output and exit code", async () => {
  // runSmoke reads no result file at all: a failing run fails whatever an earlier run recorded.
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn: spawnSeq(() => child(1, { stdout: CLEAN })),
  });
  assert.equal(r.ok, false);
});

test("5. gate: a smoke record from before the current verify epoch is stale, never a pass", () => {
  const v = featureVerdict(
    {
      smoke: { ok: true, featureId: "F", ranAt: "2026-01-01T00:00:00.000Z" },
      tests: { ok: true, featureId: "F", ranAt: "2026-02-01T00:00:00.000Z" },
      capture: { pngPath: "x.png", featureId: "F", ranAt: "2026-02-01T00:00:00.000Z" },
    },
    {
      judgeFn: () => ({ ok: true }),
      scopeFeatureId: "F",
      featureStartedAt: "2026-01-15T00:00:00.000Z",
    },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
});
