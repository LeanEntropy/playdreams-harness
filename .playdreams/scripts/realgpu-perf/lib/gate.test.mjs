// Attempt manifest and gate: incomplete attempts count, reruns cannot erase a stall,
// rejected runs are listed but are not evidence, cold and warm are reported separately.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../lib/test-tmp.mjs";
import { evaluateSession, formatGate } from "./gate.mjs";
import { endAttempt, readAttempts, startAttempt } from "./manifest.mjs";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "../test-fixtures");
const okAdapter = { adapter: { renderer: "NVIDIA X" }, adapterCheck: { ok: true, reasons: [] } };
const stats = (o = {}) => ({
  elapsedMs: 10100,
  refreshMs: 16.67,
  raf: { p95: 16.8, p99: 17.1 },
  over50: 0,
  gpu: { p95: 6, timing: "ok" },
  gameCpu: { p95: 3 },
  draws: { max: 120 },
  tris: { max: 1e5 },
  presented: { usable: true, p95: 16.8, p99: 17 },
  hitches: [],
  vsyncTrap: { flag: false },
  ...o,
});
const budgetsFor = (phase) =>
  phase === "cold" ? { rafP99Ms: 50 } : { rafP99Ms: 33.3, over50Count: 0, gpuP95Ms: 22 };

test("an attempt with no terminal line is INCOMPLETE and blocks PASS", () => {
  const dir = makeTempDir("pd-rgpg-gate-");
  fs.copyFileSync(path.join(FIX, "incomplete.attempts.jsonl"), path.join(dir, "attempts.jsonl"));
  const { attempts } = readAttempts(dir);
  assert.equal(attempts.find((a) => a.id === "a2").status, "INCOMPLETE");
  const g = evaluateSession({
    attempts,
    results: { a1: { ...okAdapter, stats: stats() } },
    tier: "medium",
    requiredViews: ["start"],
    budgetsFor,
  });
  assert.equal(g.verdict, "PENDING");
  assert.ok(g.pending.some((p) => p.startsWith("incomplete-attempt:a2")));
  assert.ok(g.pending.includes("missing:start/warm"));
});

test("manifest is written before the run: start, then terminal status", () => {
  const dir = makeTempDir("pd-rgpg-man-");
  const id = startAttempt(dir, { view: "v", phase: "warm", tier: "t" });
  assert.equal(readAttempts(dir).attempts[0].status, "INCOMPLETE");
  endAttempt(dir, id, "COMPLETE", { result: "x.json" });
  const a = readAttempts(dir).attempts[0];
  assert.equal(a.status, "COMPLETE");
  assert.equal(a.result, "x.json");
  assert.throws(() => endAttempt(dir, id, "PASSED"));
});

test("a rerun cannot erase an observed stall: the worst valid attempt decides", () => {
  const attempts = [
    { id: "r1", view: "v", phase: "warm", tier: "m", status: "COMPLETE" },
    { id: "r2", view: "v", phase: "warm", tier: "m", status: "COMPLETE" },
    { id: "c1", view: "v", phase: "cold", tier: "m", status: "COMPLETE" },
  ];
  const results = {
    r1: {
      ...okAdapter,
      stats: stats({
        over50: 1,
        raf: { p95: 17, p99: 60 },
        hitches: [{ atMs: 4000, ms: 412, cause: "shader compile/link" }],
      }),
    },
    r2: { ...okAdapter, stats: stats() },
    c1: { ...okAdapter, stats: stats({ raf: { p95: 18, p99: 45 } }) },
  };
  const g = evaluateSession({ attempts, results, tier: "m", requiredViews: ["v"], budgetsFor });
  assert.equal(g.verdict, "FAIL");
  assert.equal(g.failed[0].id, "r1");
  assert.equal(g.warm[0]["raf.p99"], 60);
  assert.equal(g.warm[0].attempts, 2);
  assert.equal(g.cold[0]["raf.p99"], 45, "cold reported separately, within its own budget");
  assert.equal(g.warm[0].hitches[0].cause, "shader compile/link");
});

test("wrong GPU and short windows are REJECTED: listed, not evidence", () => {
  const attempts = [
    { id: "w", view: "v", phase: "warm", tier: "m", status: "COMPLETE" },
    { id: "s", view: "v", phase: "warm", tier: "m", status: "COMPLETE" },
  ];
  const results = {
    w: {
      adapter: { renderer: "Intel UHD" },
      adapterCheck: { ok: false, reasons: ["adapter-mismatch"] },
      stats: stats(),
    },
    s: { ...okAdapter, stats: stats({ elapsedMs: 4000 }) },
  };
  const g = evaluateSession({
    attempts,
    results,
    tier: "m",
    requiredViews: ["v"],
    phases: ["warm"],
    budgetsFor,
  });
  assert.equal(g.verdict, "INVALID");
  assert.equal(g.counts.rejected, 2);
  assert.match(formatGate(g), /REJECTED.*adapter-mismatch/);
  assert.match(formatGate(g), /window-too-short/);
});

test("an idle page (no draws, no game callbacks) is REJECTED, not a fast pass", () => {
  const attempts = [{ id: "i", view: "v", phase: "warm", tier: "m", status: "COMPLETE" }];
  const g = evaluateSession({
    attempts,
    results: { i: { ...okAdapter, stats: stats({ noGameFrames: true }) } },
    tier: "m",
    requiredViews: ["v"],
    phases: ["warm"],
    budgetsFor,
  });
  assert.equal(g.verdict, "INVALID");
  assert.match(g.attempts[0].reasons.join(), /no-game-frames/);
});

test("a clean, complete session passes; vsync-capped views get a note", () => {
  const attempts = ["a", "b"].flatMap((v) =>
    ["cold", "warm"].map((p) => ({
      id: `${v}${p}`,
      view: v,
      phase: p,
      tier: "m",
      status: "COMPLETE",
    })),
  );
  const results = Object.fromEntries(attempts.map((a) => [a.id, { ...okAdapter, stats: stats() }]));
  const g = evaluateSession({
    attempts,
    results,
    tier: "m",
    requiredViews: ["a", "b"],
    budgetsFor,
  });
  assert.equal(g.verdict, "PASS");
  assert.ok(g.notes.some((n) => n.verdict === "vsync-capped"));
});

test("device pending reasons and the vsync trap propagate", () => {
  const attempts = [{ id: "x", view: "v", phase: "warm", tier: "m", status: "COMPLETE" }];
  const trap = {
    flag: true,
    verdict: "clue",
    message: "GPU p95 16.8 ms equals the refresh interval",
  };
  const results = {
    x: { ...okAdapter, devicePending: ["cpu-busy-80%"], stats: stats({ vsyncTrap: trap }) },
  };
  const g = evaluateSession({
    attempts,
    results,
    tier: "m",
    requiredViews: ["v"],
    phases: ["warm"],
    budgetsFor,
  });
  assert.equal(g.verdict, "PENDING");
  assert.ok(g.pending.includes("device:cpu-busy-80%"));
  assert.equal(g.notes[0].verdict, "clue");
});
