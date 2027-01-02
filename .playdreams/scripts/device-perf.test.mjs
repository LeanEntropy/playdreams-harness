import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectOsPerf,
  distribution,
  parseFramestats,
  parseGfxinfoSummary,
  parseMeminfo,
  parseSurfaceFlingerLatency,
  percentile,
} from "./device-perf.mjs";

// One framestats row, in nanoseconds, in the documented column order.
const HEADER =
  "Flags,IntendedVsync,Vsync,OldestInputEvent,NewestInputEvent,HandleInputStart,AnimationStart," +
  "PerformTraversalsStart,DrawStart,SyncQueued,SyncStart,IssueDrawCommandsStart,SwapBuffers," +
  "FrameCompleted,DequeueBufferDuration,QueueBufferDuration,GpuCompleted,";
const MS = 1e6;
function row({ flags = 0, start = 0, issue = 8, gpu = 14, completed = 16 } = {}) {
  const c = [
    flags,
    start * MS,
    start * MS,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    issue * MS,
    0,
    completed * MS,
    0,
    0,
    gpu * MS,
  ];
  return c.join(",");
}
const profiledata = (rows) =>
  ["---PROFILEDATA---", HEADER, ...rows, "---PROFILEDATA---"].join("\n");

test("percentile is nearest-rank and returns null on an empty set", () => {
  assert.equal(percentile([], 95), null, "an absent distribution must never read as 0");
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
});

test("distribution reports n:0 rather than zeros when nothing was sampled", () => {
  assert.deepEqual(distribution([]), { n: 0 });
  const d = distribution([10, 20, 30, 40]);
  assert.equal(d.n, 4);
  assert.equal(d.max, 40);
  assert.equal(d.mean, 25);
});

test("framestats: total frame time and the GPU-completion bucket are read by COLUMN NAME", () => {
  const p = parseFramestats(profiledata([row({ start: 0, issue: 8, gpu: 14, completed: 16 })]));
  assert.equal(p.frames.length, 1);
  assert.equal(p.frames[0].totalMs, 16);
  assert.equal(p.frames[0].gpuMs, 6, "GpuCompleted - IssueDrawCommandsStart");
  assert.equal(p.gpuColumnPresent, true);
});

test("framestats: rows the platform flags as non-comparable are EXCLUDED, not averaged in", () => {
  const p = parseFramestats(
    profiledata([
      row({ flags: 1, completed: 400 }),
      row({ completed: 16 }),
      row({ completed: 18 }),
    ]),
  );
  assert.equal(p.frames.length, 2);
  assert.equal(p.excluded, 1);
  assert.equal(p.frameMs.max, 18, "the 400 ms flagged frame must not reach the distribution");
});

test("framestats: a device without the GpuCompleted column still yields frame times", () => {
  const header = HEADER.replace(",GpuCompleted,", ",");
  const text = [
    "---PROFILEDATA---",
    header,
    "0,0,0,0,0,0,0,0,0,0,0,8000000,0,16000000,0,0",
    "---PROFILEDATA---",
  ].join("\n");
  const p = parseFramestats(text);
  assert.equal(p.frames.length, 1);
  assert.equal(p.frames[0].totalMs, 16);
  assert.equal(p.gpuColumnPresent, false, "an inferred GPU bucket is not a measured one");
});

test("framestats: an empty profiled block is zero frames, not a fast game", () => {
  const p = parseFramestats(profiledata([]));
  assert.equal(p.frames.length, 0);
  assert.deepEqual(p.frameMs, { n: 0 });
});

test("gfxinfo summary parses the jank rate and percentile ladder", () => {
  const s = parseGfxinfoSummary(
    [
      "Total frames rendered: 1000",
      "Janky frames: 43 (4.30%)",
      "50th percentile: 8ms",
      "90th percentile: 14ms",
      "95th percentile: 19ms",
      "99th percentile: 33ms",
      "Number Missed Vsync: 3",
    ].join("\n"),
  );
  assert.equal(s.totalFrames, 1000);
  assert.equal(s.jankPct, 4.3);
  assert.equal(s.p95Ms, 19);
  assert.equal(s.missedVsync, 3);
});

test("gfxinfo summary yields nulls, never zeros, when the fields are absent", () => {
  const s = parseGfxinfoSummary("Applications Graphics Acceleration Info:");
  assert.equal(s.totalFrames, null);
  assert.equal(s.jankPct, null);
});

test("meminfo reads TOTAL PSS in MB, and falls back to the table row on older formats", () => {
  assert.equal(parseMeminfo("TOTAL PSS:   262144            TOTAL RSS:   524288").totalPssMb, 256);
  assert.equal(parseMeminfo("             TOTAL   131072    12    0").totalPssMb, 128);
  assert.equal(parseMeminfo("nothing useful").totalPssMb, null);
});

test("SurfaceFlinger latency: pending sentinels and zeros are dropped before the fps read", () => {
  const NS = 1e6;
  const lines = [
    String(16666667),
    `0 ${1 * NS} 0`,
    `0 ${17 * NS} 0`,
    `0 ${33 * NS} 0`,
    "0 9223372036854775807 0",
    "0 0 0",
  ];
  const p = parseSurfaceFlingerLatency(lines.join("\n"));
  assert.equal(p.refreshHz, 60);
  assert.equal(p.intervalMs.n, 2, "three usable presents give two intervals");
  assert.equal(p.presentedFps, 62.5);
});

test("SurfaceFlinger latency on empty output reports nothing rather than 0 fps", () => {
  assert.deepEqual(parseSurfaceFlingerLatency(""), {
    refreshHz: null,
    presentedFps: null,
    intervalMs: { n: 0 },
  });
});

test("collectOsPerf issues the three dumpsys reads through the injected runner (no adb spawned)", () => {
  const calls = [];
  const run = (_cmd, args) => {
    calls.push(args.join(" "));
    if (args.includes("gfxinfo")) return { code: 0, stdout: profiledata([row({ completed: 16 })]) };
    if (args.includes("meminfo")) return { code: 0, stdout: "TOTAL PSS:   262144" };
    return { code: 0, stdout: "16666667\n0 1000000 0\n0 17000000 0" };
  };
  const out = collectOsPerf({ pkg: "com.x.y", serial: "S1", run });
  assert.equal(calls.length, 3);
  assert.ok(
    calls.every((c) => c.startsWith("-s S1 ")),
    "the serial is pinned on every read",
  );
  assert.equal(out.source, "os");
  assert.equal(out.memory.totalPssMb, 256);
  assert.equal(out.coverage, "profiled");
});

test("collectOsPerf NAMES partial gfxinfo coverage instead of implying a clean run", () => {
  const run = () => ({ code: 0, stdout: "" });
  const out = collectOsPerf({ pkg: "com.x.y", run });
  assert.match(out.coverage, /^none —/);
});
