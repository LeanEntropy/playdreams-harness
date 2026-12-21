// B29 review fixes (terra, e097d986): the probe's own args sit after Godot's `--`, the screen becomes
// current_scene and a run that logged runtime errors is not clean, budget values are type-checked,
// path aliases cannot dodge a screen override, per-second rows record stalls and partial seconds,
// and the CLI's `ok` follows the final verdict.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  collapseSeconds,
  normalizeScene,
  perfResult,
  readProbeResult,
  resolveBudgets,
  sceneArgError,
  UNVERIFIABLE_RUN_STATUSES,
} from "./lib/perf-screen.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { perfArgs } from "./run-perf.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROBE_SRC = readFileSync(path.join(here, "godot", "perf_probe.gd"), "utf8");

// ---- 1. probe args after `--` ----

test("F1: the probe's args follow Godot's `--` separator, in a fixed order", () => {
  const args = perfArgs({
    projectDir: "/proj",
    probeGd: "/h/p.gd",
    frames: 60,
    outPath: "/proj/m.json",
    scene: "res://a.tscn",
    runId: "r",
  });
  assert.deepEqual(args, [
    "--headless",
    "--path",
    "/proj",
    "--script",
    "/h/p.gd",
    "--",
    "--scene=res://a.tscn",
    "--run-id=r",
    "--frames=60",
    "--out=/proj/m.json",
  ]);
});

test("F1: the probe reads only the user args (after `--`), never the engine's", () => {
  assert.match(PROBE_SRC, /OS\.get_cmdline_user_args\(\)/);
  assert.doesNotMatch(PROBE_SRC, /OS\.get_cmdline_args\(\)/);
});

// ---- 2. current_scene + runtime errors ----

test("F2: the probe makes the screen current_scene instead of parenting it under root", () => {
  assert.match(PROBE_SRC, /change_scene_to_packed\(/);
  assert.doesNotMatch(PROBE_SRC, /root\.add_child\(/);
  assert.match(PROBE_SRC, /current_scene/);
});

const fresh = (extra = {}) => ({
  outPath: "/proj/m.json",
  runId: "r",
  existsFn: () => true,
  readFileFn: () => JSON.stringify({ processMsAvg: 1, runId: "r" }),
  ...extra,
});

test("F2: a run whose output carries a script/runtime error is runtime_errors — a FAIL", () => {
  const out = "[PERF_PROBE] booted\nSCRIPT ERROR: Invalid call. Nonexistent function 'foo'.\n";
  const r = readProbeResult(fresh({ out }));
  assert.equal(r.status, "runtime_errors");
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((l) => l.startsWith("SCRIPT ERROR:")));
  assert.equal(UNVERIFIABLE_RUN_STATUSES.has("runtime_errors"), false, "a real defect: fail");
  assert.equal(readProbeResult(fresh({ out: "[PERF_PROBE] done\n" })).status, "ran");
});

// ---- 3. budget values type-checked ----

const KEYS = ["processMsAvg", "maxNodeCount"];
for (const bad of ["disabled", Number.NaN, -1, "16", Number.POSITIVE_INFINITY]) {
  test(`F3: budget value ${String(bad)} rejects the config, naming the key (screen and global)`, () => {
    const screen = resolveBudgets(
      { processMsAvg: 16, screens: { "res://a.tscn": { maxNodeCount: bad } } },
      "res://a.tscn",
    );
    assert.match(String(screen.error), /maxNodeCount/);
    const global = resolveBudgets({ processMsAvg: bad }, null);
    assert.match(String(global.error), /processMsAvg/);
  });
}

test("F3: finite non-negative numbers and explicit null are accepted", () => {
  const r = resolveBudgets({ processMsAvg: 0, maxNodeCount: null, note: "free text" }, null);
  assert.equal(r.error, undefined);
  assert.deepEqual(Object.keys(r.budgets).sort(), KEYS.sort());
});

test("F3: the CLI exits 2 (unverifiable) on a bad budget and never spawns Godot", () => {
  const dir = makeTempDir("perf-review-");
  mkdirSync(path.join(dir, ".playdreams"));
  writeFileSync(
    path.join(dir, ".playdreams", "config.json"),
    JSON.stringify({ perf: { processMsAvg: "disabled" } }),
  );
  const marker = path.join(dir, "godot-was-spawned");
  const win = process.platform === "win32";
  const bin = path.join(dir, win ? "godot.cmd" : "godot.sh");
  writeFileSync(
    bin,
    win ? `@echo off\r\necho x > "${marker}"\r\n` : `#!/bin/sh\necho x > "${marker}"\n`,
  );
  if (!win) chmodSync(bin, 0o755);
  let code = 0;
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, [path.join(here, "run-perf.mjs"), dir], {
      windowsHide: true,
      cwd: dir,
      env: { ...spawnEnvForTests(), GODOT_BIN: bin },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
  } catch (e) {
    code = e.status;
    stdout = String(e.stdout ?? "");
  }
  assert.equal(code, 2);
  assert.match(stdout, /processMsAvg/);
  assert.equal(existsSync(marker), false, "a rejected config never reaches Godot");
});

// ---- 4. path aliases ----

test("F4: a `.` segment is rejected; duplicate slashes normalise to the canonical path", () => {
  assert.match(String(sceneArgError("res://./a.tscn")), /--scene/);
  assert.match(String(sceneArgError("res://a/./b.tscn")), /--scene/);
  assert.equal(normalizeScene("res://a//b///c.tscn"), "res://a/b/c.tscn");
  assert.equal(sceneArgError("res://a//b.tscn"), null, "accepted once normalised");
});

test("F4: a screens key written with duplicate slashes still matches the canonical scene", () => {
  const r = resolveBudgets(
    { screens: { "res://a//b.tscn": { maxNodeCount: 9 } } },
    "res://a/b.tscn",
  );
  assert.equal(r.source, "screen");
  assert.equal(r.budgets.maxNodeCount, 9);
});

test("F4: a screens key differing only by case is refused, never a silent global fallback", () => {
  const r = resolveBudgets(
    { maxNodeCount: 5, screens: { "res://Scenes/Shop.tscn": { maxNodeCount: 9 } } },
    "res://scenes/shop.tscn",
  );
  assert.match(String(r.error), /case/i);
  assert.match(String(r.error), /res:\/\/Scenes\/Shop\.tscn/);
});

// ---- 5. per-second rows: stalls and partial seconds ----

test("F5: a stall shows as skipped seconds and runs never merge across the gap", () => {
  const c = collapseSeconds([
    { s: 0, frames: 60, nodeCount: 10, partial: false },
    { s: 1, frames: 60, nodeCount: 10, partial: false },
    { s: 4, frames: 3, nodeCount: 10, partial: true },
  ]);
  assert.deepEqual(c.nodeCount, [
    { from: 0, to: 1, value: 10 },
    { from: 4, to: 4, value: 10 },
  ]);
  assert.deepEqual(c.skippedSeconds, [2, 3]);
  assert.deepEqual(c.partialSeconds, [4]);
  assert.equal(c.seconds, 3);
  assert.equal(c.partial, undefined, "partial is reported as partialSeconds, not collapsed");
});

test("F5: a run under one second is one row, marked partial", () => {
  const c = collapseSeconds([{ s: 0, frames: 12, processMsMax: 1, partial: true }]);
  assert.equal(c.seconds, 1);
  assert.deepEqual(c.partialSeconds, [0]);
  assert.deepEqual(c.skippedSeconds, []);
});

test("F5: the probe buckets by absolute elapsed second and flags partial rows", () => {
  assert.match(PROBE_SRC, /"partial":/);
  assert.match(PROBE_SRC, /"frames":/);
  assert.match(PROBE_SRC, /\/ 1000/);
});

// ---- 6. ok follows the verdict ----

test("F6: the result's ok is the final verdict's pass, not the budget compare's", () => {
  const ev = { ok: true, asserted: 0, of: 5, breaches: [] };
  const run = { status: "ran", metrics: { processMsAvg: 1, seconds: [] }, outPath: "/m" };
  const vac = perfResult({ run, ev, v: unverifiable("nothing asserted"), scene: null });
  assert.equal(vac.ok, false);
  const pass = verdict({ status: "pass", checked: 1, of: 5, unit: "budget(s) asserted" });
  assert.equal(perfResult({ run, ev: { ...ev, asserted: 1 }, v: pass, scene: null }).ok, true);
  assert.equal(vac.metrics.seconds, undefined, "rows move to perSecond");
});
