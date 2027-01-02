import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { evaluatePerf, importArgs, perfArgs, runPerf } from "./run-perf.mjs";

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  return child;
}

// A complete, sane metrics object (well under any reasonable budget).
const GOOD_METRICS = {
  schema: 1,
  framesRequested: 180,
  framesSampled: 180,
  processMsAvg: 0.5,
  processMsP95: 0.9,
  physicsMsAvg: 0.3,
  physicsMsP95: 0.6,
  peakStaticMemMB: 46.3,
  maxNodeCount: 147,
  maxOrphanNodes: 0,
  renderMs: null,
};

// ---- evaluatePerf (pure) ----

test("evaluatePerf passes when every metric is within budget", () => {
  const v = evaluatePerf(GOOD_METRICS, {
    processMsAvg: 5,
    physicsMsAvg: 5,
    peakStaticMemMB: 256,
    maxNodeCount: 2000,
    maxOrphanNodes: 0,
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.breaches, []);
});

test("evaluatePerf breaches on avg process ms over budget", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, processMsAvg: 12 }, { processMsAvg: 5 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches.length, 1);
  assert.equal(v.breaches[0].key, "processMsAvg");
  assert.equal(v.breaches[0].reason, "over_budget");
  assert.equal(v.breaches[0].actual, 12);
  assert.equal(v.breaches[0].budget, 5);
});

test("evaluatePerf breaches on avg physics ms over budget", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, physicsMsAvg: 9 }, { physicsMsAvg: 4 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].key, "physicsMsAvg");
});

test("evaluatePerf breaches on peak static memory over budget", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, peakStaticMemMB: 512 }, { peakStaticMemMB: 256 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].key, "peakStaticMemMB");
});

test("evaluatePerf breaches on max node count over budget", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, maxNodeCount: 5000 }, { maxNodeCount: 2000 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].key, "maxNodeCount");
});

test("evaluatePerf breaches on orphan nodes over budget (leak proxy)", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, maxOrphanNodes: 7 }, { maxOrphanNodes: 0 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].key, "maxOrphanNodes");
});

test("evaluatePerf reports EVERY breach, not just the first", () => {
  const v = evaluatePerf(
    { ...GOOD_METRICS, processMsAvg: 12, peakStaticMemMB: 999, maxOrphanNodes: 3 },
    { processMsAvg: 5, peakStaticMemMB: 256, maxOrphanNodes: 0, maxNodeCount: 2000 },
  );
  assert.equal(v.ok, false);
  assert.equal(v.breaches.length, 3);
  assert.deepEqual(v.breaches.map((b) => b.key).sort(), [
    "maxOrphanNodes",
    "peakStaticMemMB",
    "processMsAvg",
  ]);
});

test("evaluatePerf does NOT assert a budget that is absent (missing budget = skip)", () => {
  // processMsAvg is 12 but there is no processMsAvg budget — must not breach.
  const v = evaluatePerf({ ...GOOD_METRICS, processMsAvg: 12 }, { maxOrphanNodes: 0 });
  assert.equal(v.ok, true);
  assert.deepEqual(v.breaches, []);
});

test("evaluatePerf treats a null budget value the same as absent (not asserted)", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, processMsAvg: 12 }, { processMsAvg: null });
  assert.equal(v.ok, true);
});

test("evaluatePerf passes with NO budgets at all (nothing asserted)", () => {
  assert.equal(evaluatePerf(GOOD_METRICS, {}).ok, true);
});

test("evaluatePerf breaches when a budgeted metric is MISSING from the data (never silent-pass)", () => {
  const { processMsAvg, ...withoutProc } = GOOD_METRICS;
  void processMsAvg;
  const v = evaluatePerf(withoutProc, { processMsAvg: 5 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].reason, "metric_missing");
});

test("evaluatePerf breaches when a budgeted metric is non-numeric (NaN/string)", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, processMsAvg: "fast" }, { processMsAvg: 5 });
  assert.equal(v.ok, false);
  assert.equal(v.breaches[0].reason, "metric_missing");
});

test("evaluatePerf fails on malformed (null / non-object) metrics", () => {
  assert.equal(evaluatePerf(null, { processMsAvg: 5 }).ok, false);
  assert.equal(evaluatePerf(null, { processMsAvg: 5 }).breaches[0].reason, "malformed_metrics");
  assert.equal(evaluatePerf("nope", {}).ok, false);
});

test("evaluatePerf equal-to-budget passes (boundary is inclusive)", () => {
  const v = evaluatePerf({ ...GOOD_METRICS, processMsAvg: 5 }, { processMsAvg: 5 });
  assert.equal(v.ok, true);
});

// ---- perfArgs / importArgs (pure argv builders) ----

test("perfArgs points Godot at the project via --path and runs the probe via --script", () => {
  const args = perfArgs({
    projectDir: "/proj",
    probeGd: "/h/perf_probe.gd",
    frames: 180,
    outPath: "/proj/perf-metrics.json",
  });
  assert.ok(args.includes("--headless"));
  assert.equal(args[args.indexOf("--path") + 1], "/proj");
  assert.equal(args[args.indexOf("--script") + 1], "/h/perf_probe.gd");
  assert.ok(args.includes("--frames=180"));
  assert.ok(args.includes("--out=/proj/perf-metrics.json"));
});

test("perfArgs omits --frames when not given (probe default applies)", () => {
  const args = perfArgs({
    projectDir: "/proj",
    probeGd: "/h/perf_probe.gd",
    outPath: "/proj/perf-metrics.json",
  });
  assert.ok(!args.some((a) => a.startsWith("--frames=")));
});

test("importArgs builds a headless --import warmup for the project dir", () => {
  const a = importArgs("/proj");
  assert.ok(a.includes("--headless"));
  assert.ok(a.includes("--import"));
  assert.equal(a[a.indexOf("--path") + 1], "/proj");
  assert.ok(!a.includes("--script"), "import warmup runs no probe");
});

// ---- runPerf (orchestration, injected I/O) ----

test("runPerf runs an --import warmup BEFORE the probe spawn (class_name discovery)", async () => {
  const calls = [];
  const importChild = makeFakeChild();
  const probeChild = makeFakeChild();
  const children = [importChild, probeChild];
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    frames: 30,
    runId: "r",
    existsFn: () => true,
    readFileFn: () => JSON.stringify({ ...GOOD_METRICS, runId: "r" }),
    spawnFn: (_bin, args) => {
      calls.push(args);
      return children[calls.length - 1];
    },
  });
  importChild.emit("close", 0);
  await new Promise((r) => setImmediate(r));
  probeChild.emit("close", 0);
  const r = await p;
  assert.equal(calls.length, 2, "two spawns: import warmup then probe");
  assert.ok(calls[0].includes("--import"), "first spawn is the --import warmup");
  assert.ok(!calls[0].includes("--script"), "warmup has no probe script");
  assert.ok(calls[1].includes("--script"), "second spawn runs the probe");
  assert.equal(r.status, "ran");
  assert.equal(r.ok, true);
  assert.deepEqual(r.metrics, { ...GOOD_METRICS, runId: "r" });
});

test("runPerf reports godot_missing when the spawn throws", async () => {
  const r = await runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    spawnFn: () => {
      throw new Error("spawn godot ENOENT");
    },
  });
  assert.equal(r.status, "godot_missing");
  assert.equal(r.ok, false);
});

test("runPerf reports no_metrics when the probe writes no file (boot failed / crash)", async () => {
  const importChild = makeFakeChild();
  const probeChild = makeFakeChild();
  const children = [importChild, probeChild];
  let n = 0;
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    existsFn: () => false, // perf-metrics.json never written
    spawnFn: () => children[n++],
  });
  importChild.emit("close", 0);
  await new Promise((r) => setImmediate(r));
  probeChild.emit("close", 1);
  const r = await p;
  assert.equal(r.status, "no_metrics");
  assert.equal(r.ok, false);
});

test("runPerf reports bad_metrics when perf-metrics.json is unparseable", async () => {
  const importChild = makeFakeChild();
  const probeChild = makeFakeChild();
  const children = [importChild, probeChild];
  let n = 0;
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    existsFn: () => true,
    readFileFn: () => "{ not json",
    spawnFn: () => children[n++],
  });
  importChild.emit("close", 0);
  await new Promise((r) => setImmediate(r));
  probeChild.emit("close", 0);
  const r = await p;
  assert.equal(r.status, "bad_metrics");
  assert.equal(r.ok, false);
});

test("runPerf reports timeout when the probe never closes", async () => {
  const importChild = makeFakeChild();
  const probeChild = makeFakeChild();
  const children = [importChild, probeChild];
  let n = 0;
  const p = runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    timeoutMs: 30,
    existsFn: () => true,
    readFileFn: () => JSON.stringify(GOOD_METRICS),
    spawnFn: () => children[n++],
  });
  importChild.emit("close", 0);
  // never close the probe child — let the timer fire
  const r = await p;
  assert.equal(r.status, "timeout");
  assert.equal(r.ok, false);
});

// ── THE DENOMINATOR, AND THE VACUOUS PASS IT MAKES VISIBLE ────────────────────
// A project with no `perf` block hit `if (budget == null) continue` on every rule and exited 0
// having asserted nothing. These tests fail against the version that returned only `{ok,breaches}`.

test("evaluatePerf reports the two integers the verdict rests on, not just ok", () => {
  const r = evaluatePerf({ processMsAvg: 1, maxNodeCount: 10 }, { processMsAvg: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.asserted, 1, "one budget was actually tested");
  assert.equal(r.of, 5, "out of the five this gate can test");
});

test("NO BUDGETS: ok is true but `asserted` is 0 — the number the caller must refuse on", () => {
  const r = evaluatePerf({ processMsAvg: 999999, maxOrphanNodes: 4000 }, {});
  assert.equal(r.ok, true, "nothing breached, because nothing was asserted");
  assert.equal(r.asserted, 0, "and THAT is the fact that makes the pass vacuous");
  assert.equal(r.of, 5);
});

test("the permissive branch is COUNTED, not deleted — a partial budget set still asserts", () => {
  // Deleting `if (budget == null) continue` would fail every project that budgets a subset. The
  // skipped rules appear in `of` and are absent from `asserted`; nothing became a breach.
  const r = evaluatePerf(
    { processMsAvg: 1, physicsMsAvg: 1, peakStaticMemMB: 1, maxNodeCount: 1, maxOrphanNodes: 1 },
    { processMsAvg: 5, maxNodeCount: 100 },
  );
  assert.equal(r.ok, true);
  assert.equal(r.breaches.length, 0);
  assert.equal(r.asserted, 2);
  assert.equal(r.of, 5);
});

test("a malformed metrics payload still reports its census", () => {
  const r = evaluatePerf(null, { processMsAvg: 5 });
  assert.equal(r.ok, false);
  assert.equal(r.asserted, 1);
  assert.equal(r.of, 5);
});

test("B07: a non-zero import exit is import_unverifiable and the probe never spawns", async () => {
  let n = 0;
  const r = await runPerf({
    godotBin: "godot",
    projectDir: "/proj",
    spawnFn: () => {
      n++;
      const c = makeFakeChild();
      setImmediate(() => c.emit("close", 2));
      return c;
    },
  });
  assert.equal(n, 1);
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
});
