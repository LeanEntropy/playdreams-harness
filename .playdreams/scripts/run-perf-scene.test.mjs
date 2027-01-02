// B29 / I286 — the perf gate can start at a named screen (`--scene res://...`), apply that screen's
// own budgets (`perf.screens[<scene>]` in .playdreams/config.json), and report per-second rows with
// runs of identical samples collapsed, so a deep screen is measurable and the output stays small.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  collapseRuns,
  collapseSeconds,
  newRunId,
  readPerfConfig,
  resolveBudgets,
  sceneArgError,
  UNVERIFIABLE_RUN_STATUSES,
} from "./lib/perf-screen.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { perfArgs, runPerf } from "./run-perf.mjs";

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  return child;
}

// ---- argv ----

test("perfArgs carries --scene after the probe script, and omits it when no scene is given", () => {
  const args = perfArgs({
    projectDir: "/proj",
    probeGd: "/h/perf_probe.gd",
    frames: 60,
    outPath: "/proj/perf-metrics.json",
    scene: "res://scenes/shop.tscn",
  });
  const sceneAt = args.indexOf("--scene=res://scenes/shop.tscn");
  assert.ok(sceneAt > args.indexOf("--script") + 1, "a probe user arg, after `--script <probe>`");
  const bare = perfArgs({ projectDir: "/proj", probeGd: "/h/p.gd", outPath: "/proj/m.json" });
  assert.ok(!bare.some((a) => a.startsWith("--scene")), "no --scene = the main scene, as before");
});

test("runPerf spawns the probe with the scene path", async () => {
  const calls = [];
  const children = [makeFakeChild(), makeFakeChild()];
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "res://ui/inventory.scn",
    runId: "r0",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ processMsAvg: 1, runId: "r0" }),
    spawnFn: (_b, args) => {
      calls.push(args);
      return children[calls.length - 1];
    },
  });
  children[0].emit("close", 0);
  await new Promise((r) => setImmediate(r));
  children[1].emit("close", 0);
  const r = await p;
  assert.ok(calls[1].includes("--scene=res://ui/inventory.scn"));
  assert.equal(r.status, "ran");
});

// ---- --scene validation ----

test("sceneArgError accepts a res:// .tscn/.scn and rejects everything else", () => {
  assert.equal(sceneArgError("res://scenes/shop.tscn"), null);
  assert.equal(sceneArgError("res://a/b/c.scn"), null);
  for (const bad of [
    "scenes/shop.tscn",
    "res://scripts/shop.gd",
    "res://",
    "res://.tscn",
    "C:/game/shop.tscn",
    "user://shop.tscn",
    "res://../outside.tscn",
    "res://a b.tscn",
  ]) {
    assert.match(String(sceneArgError(bad)), /--scene/, `must reject ${bad}`);
  }
});

// ---- scene load failure ----

test("a --scene the probe cannot load is scene_load_failed (unverifiable), never a pass", async () => {
  const children = [makeFakeChild(), makeFakeChild()];
  let n = 0;
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "res://missing.tscn",
    existsFn: () => false,
    spawnFn: () => children[n++],
  });
  children[0].emit("close", 0);
  await new Promise((r) => setImmediate(r));
  children[1].stderr.emit("data", "[PERF_PROBE] error=scene_load_failed:res://missing.tscn\n");
  children[1].emit("close", 1);
  const r = await p;
  assert.equal(r.status, "scene_load_failed");
  assert.equal(r.ok, false);
});

// ---- per-screen budgets ----

const PERF = {
  note: "x",
  processMsAvg: 16,
  maxNodeCount: 5000,
  maxOrphanNodes: 0,
  screens: {
    "res://scenes/shop.tscn": { maxNodeCount: 9000, processMsAvg: null, peakStaticMemMB: 300 },
  },
};

test("a screens entry merges over the globals; null un-asserts a budget for that screen", () => {
  const r = resolveBudgets(PERF, "res://scenes/shop.tscn");
  assert.equal(r.source, "screen");
  assert.deepEqual(r.budgets, {
    processMsAvg: null,
    maxNodeCount: 9000,
    maxOrphanNodes: 0,
    peakStaticMemMB: 300,
  });
});

test("a scene with no screens entry, or no --scene at all, falls back to the globals", () => {
  const globals = { processMsAvg: 16, maxNodeCount: 5000, maxOrphanNodes: 0 };
  assert.deepEqual(resolveBudgets(PERF, "res://scenes/other.tscn"), {
    budgets: globals,
    source: "global",
  });
  assert.deepEqual(resolveBudgets(PERF, null), { budgets: globals, source: "global" });
  assert.deepEqual(resolveBudgets({}, "res://x.tscn"), { budgets: {}, source: "global" });
});

test("readPerfConfig reads the project's perf block, {} when absent or unparseable", () => {
  const dir = makeTempDir("perf-screen-");
  assert.deepEqual(readPerfConfig(dir), {});
  mkdirSync(path.join(dir, ".playdreams"));
  writeFileSync(path.join(dir, ".playdreams", "config.json"), JSON.stringify({ perf: PERF }));
  assert.deepEqual(readPerfConfig(dir), PERF);
  writeFileSync(path.join(dir, ".playdreams", "config.json"), "{ nope");
  assert.deepEqual(readPerfConfig(dir), {});
});

// ---- per-second rows, collapsed ----

test("collapseRuns folds identical consecutive samples into {from,to,value}", () => {
  assert.deepEqual(collapseRuns([3, 3, 3, 4, 4, 3]), [
    { from: 0, to: 2, value: 3 },
    { from: 3, to: 4, value: 4 },
    { from: 5, to: 5, value: 3 },
  ]);
  assert.deepEqual(collapseRuns([]), []);
});

test("collapseSeconds collapses each per-second monitor independently", () => {
  const seconds = [
    { s: 0, processMsMax: 2, nodeCount: 100 },
    { s: 1, processMsMax: 2, nodeCount: 100 },
    { s: 2, processMsMax: 5, nodeCount: 100 },
  ];
  const c = collapseSeconds(seconds);
  assert.equal(c.seconds, 3);
  assert.deepEqual(c.nodeCount, [{ from: 0, to: 2, value: 100 }]);
  assert.deepEqual(c.processMsMax, [
    { from: 0, to: 1, value: 2 },
    { from: 2, to: 2, value: 5 },
  ]);
  assert.equal(collapseSeconds(undefined), null, "an older probe with no rows reports null");
});

// ---- a leftover perf-metrics.json never stands in for this run ----
// The probe stamps the run id it was handed (`--run-id=`) into its metrics; a file without THIS
// run's id is a previous run's leftover (or a crashed probe's), and is unverifiable — never a pass.

function probeRun({ fileBody, runId }) {
  const calls = [];
  const children = [makeFakeChild(), makeFakeChild()];
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    runId,
    existsFn: () => true, // a perf-metrics.json is on disk from an earlier run
    readFileFn: () => fileBody,
    spawnFn: (_b, args) => {
      calls.push(args);
      return children[calls.length - 1];
    },
  });
  children[0].emit("close", 0);
  return { p, calls, children };
}

test("a stale metrics file plus a probe that dies before writing is stale_metrics, never ran", async () => {
  const stale = JSON.stringify({ processMsAvg: 0.1, runId: "an-earlier-run" });
  const { p, calls, children } = probeRun({ fileBody: stale, runId: "this-run" });
  await new Promise((r) => setImmediate(r));
  assert.ok(calls[1].includes("--run-id=this-run"), "the probe is handed this run's id");
  children[1].emit("close", 1); // crashed before writing
  const r = await p;
  assert.equal(r.status, "stale_metrics");
  assert.equal(r.ok, false);
  assert.ok(UNVERIFIABLE_RUN_STATUSES.has("stale_metrics"), "the CLI maps it to unverifiable");
});

test("a metrics file with no run id at all (an older probe's leftover) is stale_metrics", async () => {
  const { p, children } = probeRun({ fileBody: JSON.stringify({ processMsAvg: 1 }), runId: "r1" });
  await new Promise((r) => setImmediate(r));
  children[1].emit("close", 0);
  assert.equal((await p).status, "stale_metrics");
});

test("the file this run wrote (matching run id) is accepted", async () => {
  const fresh = JSON.stringify({ processMsAvg: 1, runId: "r2" });
  const { p, children } = probeRun({ fileBody: fresh, runId: "r2" });
  await new Promise((r) => setImmediate(r));
  children[1].emit("close", 0);
  const r = await p;
  assert.equal(r.status, "ran");
  assert.equal(r.ok, true);
});

test("each run gets a fresh, distinct run id by default", () => {
  assert.notEqual(newRunId(), newRunId());
  assert.match(newRunId(), /^[\w-]+$/);
});
