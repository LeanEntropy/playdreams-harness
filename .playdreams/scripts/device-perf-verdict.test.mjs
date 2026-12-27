import assert from "node:assert/strict";
import { test } from "node:test";
import {
  corroborate,
  DEFAULT_DEVICE_CLASS,
  DEVICE_CLASSES,
  devicePerfVerdict,
  EXIT,
  mergeMetrics,
  rendererIsRepresentative,
  resolveBudgets,
} from "./device-perf-verdict.mjs";

const DEVICE_OK = { ok: true, serial: "S1", deviceType: "physical" };
// A healthy in-engine sample from a real renderer, comfortably inside the mid-range budgets.
const engineGood = (over = {}) => ({
  source: "engine",
  rendererName: "android/gl_compatibility/Adreno (TM) 642L",
  fps: { n: 900, p50: 59, p95: 52, mean: 58 },
  frameMs: { n: 900, p50: 16.8, p95: 21.0, max: 40 },
  drawCalls: { n: 900, max: 74 },
  textureMemMb: { n: 900, max: 41 },
  staticMemMb: { n: 900, max: 130 },
  firstUseStallMs: { worst: 60, worstLabel: "anim:pair-clear", attributed: true },
  ...over,
});
const osGood = (over = {}) => ({
  source: "os",
  framestats: { frameMs: { n: 400, p95: 19 }, gpuCompletionMs: { n: 400, p95: 9 } },
  summary: { jankPct: 1.2 },
  memory: { totalPssMb: 180 },
  present: { presentedFps: 58.4 },
  ...over,
});

test("the declared device class is mid-range Android ~3yr and every budget carries its provenance", () => {
  assert.equal(DEFAULT_DEVICE_CLASS, "midrange-android-3yr");
  const b = resolveBudgets();
  assert.equal(b.budgets.minFps.value, 47);
  assert.equal(b.budgets.frameMsP95.value, 29);
  assert.equal(b.budgets.drawCalls.value, 120);
  assert.equal(b.budgets.memoryMb.value, 256);
  for (const [k, v] of Object.entries(b.budgets))
    assert.ok(
      ["assumed", "measured"].includes(v.provenance),
      `${k} must state assumed vs measured`,
    );
  assert.match(DEVICE_CLASSES[DEFAULT_DEVICE_CLASS].exemplars, /Pixel 6a/);
});

test("a project override is marked as an override, not silently laundered into a measurement", () => {
  const b = resolveBudgets(DEFAULT_DEVICE_CLASS, { drawCalls: 200 });
  assert.equal(b.budgets.drawCalls.value, 200);
  assert.equal(b.budgets.drawCalls.provenance, "project-override");
});

test("an unknown device class throws rather than falling back to a plausible one", () => {
  assert.throws(() => resolveBudgets("flagship-2030"), /unknown device class/);
});

// ── the load-bearing refusals ────────────────────────────────────────────────

test("A MISSING DEVICE is UNVERIFIABLE and never a pass", () => {
  const v = devicePerfVerdict({
    engine: engineGood(),
    os: osGood(),
    device: { ok: false, reason: "no device/emulator attached (adb sees none)" },
  });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.ok, false);
  assert.match(v.reason, /no device/);
  assert.deepEqual(v.breaches, []);
  assert.equal(EXIT.unverifiable, 2, "the missing-device path must exit distinctly");
});

test("no device AND perfect numbers still cannot produce a pass", () => {
  const v = devicePerfVerdict({ engine: engineGood({ fps: { p50: 60 } }), device: null });
  assert.notEqual(v.status, "pass");
  assert.equal(v.status, "unverifiable");
});

test("a software-GL emulator is refused as a perf source exactly as launch refuses it", () => {
  const v = devicePerfVerdict({
    engine: engineGood({ rendererName: "android/gl_compatibility/Android Emulator (SwiftShader)" }),
    os: osGood(),
    device: DEVICE_OK,
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /software-GL/);
});

test("a dummy/headless renderer cannot issue a perf verdict at all", () => {
  assert.equal(
    rendererIsRepresentative({ rendererName: "headless/gl_compatibility/Dummy" }).ok,
    false,
  );
  const v = devicePerfVerdict({
    engine: engineGood({ rendererName: "headless" }),
    device: DEVICE_OK,
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /dummy\/headless/);
});

test("a renderer the probe could not name is refused (fail-closed)", () => {
  const v = devicePerfVerdict({ engine: engineGood({ rendererName: "" }), device: DEVICE_OK });
  assert.equal(v.status, "unverifiable");
});

test("a STATIC LINT can never produce a passing verdict on its own", () => {
  const v = devicePerfVerdict({
    engine: null,
    os: null,
    advisory: [{ kind: "static-lint", tool: "asset-perf-lint", ok: true, findings: [] }],
    device: DEVICE_OK,
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /in-engine probe produced no sample/);
  assert.equal(
    v.advisory[0].canPass,
    false,
    "an advisory source is explicitly marked non-deciding",
  );
});

test("a clean lint alongside a FAILING device run still fails", () => {
  const v = devicePerfVerdict({
    engine: engineGood({ drawCalls: { max: 480 } }),
    os: osGood(),
    advisory: [{ kind: "static-lint", ok: true }],
    device: DEVICE_OK,
  });
  assert.equal(v.status, "fail");
  assert.ok(v.breaches.some((b) => b.metric === "drawCalls" && b.value === 480));
});

// ── the measuring path ───────────────────────────────────────────────────────

test("a healthy corroborated run passes and names which source supplied each metric", () => {
  const v = devicePerfVerdict({ engine: engineGood(), os: osGood(), device: DEVICE_OK });
  assert.equal(v.status, "pass");
  assert.equal(v.ok, true);
  assert.equal(v.confidence, "corroborated");
  assert.equal(v.provenance.drawCalls, "engine");
  assert.equal(
    v.provenance.gpuCompletionMsP95,
    "os",
    "the GPU bucket is only visible from outside the engine",
  );
  assert.equal(
    v.provenance.memoryMb,
    "os",
    "peak resident PSS beats the engine's static-memory counter",
  );
});

test("each budget breach is reported with its value, budget and direction", () => {
  const v = devicePerfVerdict({
    engine: engineGood({ fps: { p50: 31 }, frameMs: { p95: 44 }, textureMemMb: { max: 210 } }),
    os: osGood({ present: { presentedFps: 30.4 } }),
    device: DEVICE_OK,
  });
  assert.equal(v.status, "fail");
  const byMetric = Object.fromEntries(v.breaches.map((b) => [b.metric, b]));
  assert.equal(byMetric.fps.direction, "min");
  assert.equal(byMetric.frameMsP95.budget, 29);
  assert.equal(byMetric.textureMemMb.value, 210);
});

test("an engine counter the compositor contradicts does NOT pass alone", () => {
  const v = devicePerfVerdict({
    engine: engineGood({ fps: { p50: 60 } }),
    os: osGood({ present: { presentedFps: 22 } }),
    device: DEVICE_OK,
  });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.corroboration.state, "disagree");
  assert.match(v.corroboration.detail, /does not pass alone/);
});

test("absent OS present-timing is reported as single-source, not as agreement", () => {
  const c = corroborate({ engine: engineGood(), os: osGood({ present: { presentedFps: null } }) });
  assert.equal(c.state, "unavailable");
  const v = devicePerfVerdict({
    engine: engineGood(),
    os: osGood({ present: { presentedFps: null } }),
    device: DEVICE_OK,
  });
  assert.equal(v.status, "pass");
  assert.equal(v.confidence, "single-source");
});

test("metrics no source produced are listed as unchecked, never as passing", () => {
  const v = devicePerfVerdict({
    engine: engineGood({ textureMemMb: { n: 0 } }),
    os: osGood({ summary: {} }),
    device: DEVICE_OK,
  });
  assert.ok(v.unchecked.includes("textureMemMb"));
  assert.ok(v.unchecked.includes("jankPct"));
  assert.ok(!v.checked.includes("textureMemMb"));
});

test("a run that produced no comparable metric at all is unverifiable", () => {
  const v = devicePerfVerdict({
    engine: { rendererName: "android/gl_compatibility/Adreno" },
    os: null,
    device: DEVICE_OK,
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /no comparable metric/);
});

test("mergeMetrics ignores non-finite readings rather than coercing them to 0", () => {
  const { metrics } = mergeMetrics({ engine: { fps: { p50: null }, drawCalls: { max: 12 } } });
  assert.equal(metrics.fps, undefined);
  assert.equal(metrics.drawCalls, 12);
});
