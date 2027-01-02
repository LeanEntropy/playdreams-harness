// Adapter assert, launcher flags, statistics, the vsync-interval trap, missing timer data, device rules.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkBudgets,
  hitchCause,
  refreshInterval,
  summarize,
  vsyncTrap,
  windowStats,
} from "./analyze.mjs";
import { evaluateDevice } from "./device.mjs";
import { buildLaunchOptions, checkAdapter, forbiddenIn, isSoftwareRenderer } from "./launch.mjs";
import { parsePresented } from "./trace.mjs";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "../test-fixtures");
const fx = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));

test("adapter mismatch: iGPU on a discrete tier is rejected with the hybrid-laptop hint", () => {
  const { tier, adapters } = fx("adapter-mismatch.json");
  const c = checkAdapter(adapters.igpu, tier);
  assert.equal(c.ok, false);
  assert.match(c.reasons.join(" "), /adapter-mismatch.*Intel.*iGPU/s);
});

test("software renderers are always rejected", () => {
  const { tier, adapters } = fx("adapter-mismatch.json");
  assert.equal(isSoftwareRenderer(adapters.swiftshader.renderer), true);
  const c = checkAdapter(adapters.swiftshader, { ...tier, expect: "." });
  assert.equal(c.ok, false);
  assert.match(c.reasons.join(" "), /software-renderer/);
});

test("a throwaway-canvas reading is reported as unverified even when the name matches", () => {
  const { tier, adapters } = fx("adapter-mismatch.json");
  const c = checkAdapter(adapters.throwaway, tier);
  assert.equal(c.ok, false);
  assert.match(c.reasons.join(" "), /adapter-unverified/);
  assert.equal(checkAdapter(adapters.ok, tier).ok, true);
});

test("forbidden flags are refused before launch; launches are headed", () => {
  assert.deepEqual(
    forbiddenIn([
      "--disable-gpu",
      "--use-angle=swiftshader",
      "--disable-gpu-vsync",
      "--force_high_performance_gpu",
      "--disable-gpu-sandbox",
    ]),
    ["--disable-gpu", "--use-angle=swiftshader", "--disable-gpu-vsync"],
  );
  assert.throws(
    () => buildLaunchOptions({ tier: { flags: ["--disable-frame-rate-limit"] } }),
    /forbidden/,
  );
  const o = buildLaunchOptions({ tier: { flags: ["--force_high_performance_gpu"] } });
  assert.equal(o.headless, false);
  assert.equal(o.channel, "chrome");
  assert.ok(o.ignoreDefaultArgs.includes("--enable-unsafe-swiftshader"));
  assert.match(o.windowMode, /fixed 1920x1080/);
  assert.equal(buildLaunchOptions({ tier: {}, window: "fullscreen" }).windowMode, "fullscreen");
});

test("percentiles are nearest-rank", () => {
  const s = summarize([...Array(100).keys()].map((i) => i + 1));
  assert.equal(s.p50, 50);
  assert.equal(s.p95, 95);
  assert.equal(s.p99, 99);
  assert.equal(refreshInterval([16.6, 16.7, 16.68, 16.66]), 16.67);
});

test("vsync trap: GPU p95 16.8 = frame p95 16.8 is flagged as a clue with confirming checks", () => {
  const st = windowStats(fx("vsync-trap.raw.json"));
  assert.equal(st.raf.p95, 16.8);
  assert.ok(Math.abs(st.gpu.p95 - 16.8) < 0.1);
  assert.equal(st.vsyncTrap.flag, true);
  assert.equal(st.vsyncTrap.verdict, "clue");
  assert.match(st.vsyncTrap.message, /not proof/);
  assert.ok(st.vsyncTrap.confirm.some((c) => /control/i.test(c)));
  assert.ok(st.vsyncTrap.confirm.some((c) => /lighter/i.test(c)));
});

test("vsync trap: control queries decide between artifact-likely and real-cost-possible", () => {
  assert.equal(
    vsyncTrap({ gpuP95: 16.8, frameP95: 16.8, refreshMs: 16.67, controlP95: 6.2 }).verdict,
    "artifact-likely",
  );
  assert.equal(
    vsyncTrap({ gpuP95: 16.8, frameP95: 16.8, refreshMs: 16.67, controlP95: 0.02 }).verdict,
    "real-cost-possible",
  );
  assert.equal(
    vsyncTrap({ gpuP95: 33.4, frameP95: 33.3, refreshMs: 16.67 }).flag,
    true,
    "2x interval",
  );
  assert.equal(vsyncTrap({ gpuP95: 7.9, frameP95: 16.8, refreshMs: 16.67 }).flag, false);
});

test("missing timer data is labelled unavailable and a GPU budget becomes pending, never a pass", () => {
  const st = windowStats(fx("no-timer.raw.json"));
  assert.match(st.gpu.timing, /unavailable/);
  assert.equal(st.gpu.p95, null);
  const b = checkBudgets(st, { gpuP95Ms: 22, rafP99Ms: 33.3 });
  assert.equal(b.pass, true);
  assert.deepEqual(b.unavailable, ["gpuP95Ms"]);
});

test("budgets fail on the metric that exceeds", () => {
  const b = checkBudgets({ raf: { p99: 40 }, over50: 2 }, { rafP99Ms: 33.3, over50Count: 0 });
  assert.equal(b.pass, false);
  assert.deepEqual(
    b.fail.map((f) => f.metric),
    ["rafP99Ms", "over50Count"],
  );
});

test("hitch causes come from the counters in the hitch frame", () => {
  assert.equal(hitchCause({ ms: 120, programs: 3 }), "shader compile/link");
  assert.equal(hitchCause({ ms: 80, texUploads: 2 }), "texture upload");
  assert.equal(hitchCause({ ms: 70, longTasks: [65] }), "long main-thread task");
  assert.match(hitchCause({ ms: 60 }), /unknown/);
});

test("presented timing: missing sync marks make it unusable, never substituted", () => {
  const p = parsePresented([], {});
  assert.equal(p.usable, false);
  assert.ok(p.reasons.includes("sync-missing"));
  const ev = [
    { name: "TimeStamp", pid: 1, ts: 1_000_000, args: { data: { message: "perfsync:100" } } },
    { name: "TimeStamp", pid: 1, ts: 1_100_000, args: { data: { message: "perfsync:200" } } },
  ];
  for (let i = 0; i < 6; i++) {
    const t = 1_000_000 + 10_000 + i * 16_667;
    ev.push({
      name: "PipelineReporter",
      pid: 1,
      cat: "cc",
      ph: "b",
      id2: { local: `f${i}` },
      ts: t - 5000,
      args: { frame_reporter: { state: "STATE_PRESENTED_ALL" } },
    });
    ev.push({
      name: "PipelineReporter",
      pid: 1,
      cat: "cc",
      ph: "e",
      id2: { local: `f${i}` },
      ts: t,
    });
  }
  const q = parsePresented(ev, { renderedFrames: 6 });
  assert.equal(q.usable, true, q.reasons.join());
  assert.equal(q.presented.length, 6);
  assert.ok(Math.abs(q.intervals[0] - 16.667) < 0.01);
});

test("device: battery or a busy machine is a pending reason", () => {
  assert.deepEqual(
    evaluateDevice({ power: { source: "ac" }, cpu: { busyPct: 10 }, gpu: { utilPct: 5 } }),
    [],
  );
  assert.deepEqual(
    evaluateDevice({ power: { source: "battery" }, cpu: { busyPct: 80 }, gpu: { utilPct: 60 } }),
    ["battery", "cpu-busy-80%", "gpu-busy-60%"],
  );
});
