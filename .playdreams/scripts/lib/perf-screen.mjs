// perf-screen — the screen-scoped half of run-perf.mjs (B29 / I286): the budget rules and their type
// check, the `--scene` value check, the per-screen budget merge, the probe-result decoding, the
// per-second row collapse and the CLI result shape. Pure apart from readPerfConfig.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { scanBootErrors } from "../run-smoke-boot-only.mjs";

// Each budget key maps to a metric key. All are upper bounds (the metric must be <= the budget).
export const BUDGET_RULES = [
  { budget: "processMsAvg", metric: "processMsAvg", label: "avg process ms" },
  { budget: "physicsMsAvg", metric: "physicsMsAvg", label: "avg physics ms" },
  { budget: "peakStaticMemMB", metric: "peakStaticMemMB", label: "peak static memory MB" },
  { budget: "maxNodeCount", metric: "maxNodeCount", label: "max node count" },
  { budget: "maxOrphanNodes", metric: "maxOrphanNodes", label: "max orphan nodes" },
];

// res:// + the rest with runs of `/` collapsed: `res://a//b.tscn` and `res://a/b.tscn` are one scene.
export function normalizeScene(v) {
  if (typeof v !== "string" || !v.startsWith("res://")) return v;
  return `res://${v.slice("res://".length).replace(/\/{2,}/g, "/")}`;
}

// A `--scene` value must be a res:// path to a .tscn/.scn with no `.`/`..` segment and no whitespace
// (checked after normalizeScene). Returns an error string for the runner-cli `checks` hook, or null.
export function sceneArgError(v) {
  const n = normalizeScene(v);
  const ok =
    typeof n === "string" &&
    /^res:\/\/(?:[^\s/]+\/)*[^\s/]+\.(tscn|scn)$/.test(n) &&
    !n
      .slice("res://".length)
      .split("/")
      .some((seg) => seg === "." || seg === "..");
  return ok ? null : `--scene must be a res:// path to a .tscn or .scn scene, got ${v}`;
}

// The project's `perf` block from <projectDir>/.playdreams/config.json; {} when absent/unparseable.
export function readPerfConfig(
  projectDir,
  readFileFn = (p) => readFileSync(p, "utf8"),
  existsFn = existsSync,
) {
  const cfgPath = path.join(projectDir, ".playdreams", "config.json");
  if (!existsFn(cfgPath)) return {};
  try {
    const cfg = JSON.parse(readFileFn(cfgPath));
    return cfg.perf && typeof cfg.perf === "object" ? cfg.perf : {};
  } catch {
    return {};
  }
}

// The recognised budget keys of one block. Each must be a finite number >= 0 or an explicit null;
// anything else ("disabled", NaN, -1, "16") rejects the whole config. Other keys (note) are ignored.
function pickBudgets(block, where) {
  const budgets = {};
  for (const { budget: k } of BUDGET_RULES) {
    if (!(k in block)) continue;
    const v = block[k];
    if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v >= 0)) {
      const shown = typeof v === "string" ? JSON.stringify(v) : String(v);
      return { error: `${where}.${k} must be a finite number >= 0 or null, got ${shown}` };
    }
    budgets[k] = v;
  }
  return { budgets };
}

// MERGE RULE. The globals are the recognised budget keys of `perf`. With a `--scene` whose path has
// an entry in `perf.screens` (keys compared after normalizeScene), the effective budgets are the
// globals overridden key by key by that entry: a key it sets replaces the global, a key set to `null`
// un-asserts that budget for this screen, a key it omits keeps the global. No `--scene`, or no entry,
// = the globals. A key that matches only when case is ignored is REFUSED (an error), never a silent
// fallback to the globals. Returns { budgets, source: "global" | "screen" } or { error }.
export function resolveBudgets(perf, scene) {
  const g = pickBudgets(perf ?? {}, "perf");
  if (g.error) return { error: g.error };
  const screens = perf?.screens;
  if (!scene || !screens || typeof screens !== "object")
    return { budgets: g.budgets, source: "global" };
  const keys = Object.keys(screens);
  const key = keys.find((k) => normalizeScene(k) === scene);
  if (key === undefined) {
    const near = keys.find((k) => normalizeScene(k).toLowerCase() === scene.toLowerCase());
    if (near !== undefined)
      return { error: `perf.screens key ${near} differs from --scene ${scene} only by case` };
    return { budgets: g.budgets, source: "global" };
  }
  if (!screens[key] || typeof screens[key] !== "object")
    return { error: `perf.screens["${key}"] must be an object of budgets` };
  const s = pickBudgets(screens[key], `perf.screens["${key}"]`);
  if (s.error) return { error: s.error };
  return { budgets: { ...g.budgets, ...s.budgets }, source: "screen" };
}

// Fold identical consecutive values into { from, to, value } runs (inclusive). `idx` gives each
// value's second; a run never spans a gap in it (a stall), so it stays honest about skipped time.
export function collapseRuns(values, idx = values.map((_, i) => i)) {
  const runs = [];
  values.forEach((value, i) => {
    const last = runs[runs.length - 1];
    if (last && last.value === value && last.to === idx[i] - 1) last.to = idx[i];
    else runs.push({ from: idx[i], to: idx[i], value });
  });
  return runs;
}

// The probe's per-second rows ({ s, frames, partial, <monitor>: number, ... }, `s` the absolute
// elapsed-second index) as one collapsed run list per monitor, plus `skippedSeconds` (seconds with no
// frame: a stall) and `partialSeconds` (rows that did not cover a full second). null when no rows.
export function collapseSeconds(seconds) {
  if (!Array.isArray(seconds)) return null;
  const idx = seconds.map((row, i) => (Number.isInteger(row.s) ? row.s : i));
  const keys = [...new Set(seconds.flatMap((row) => Object.keys(row)))].filter(
    (k) => k !== "s" && k !== "partial",
  );
  const have = new Set(idx);
  const skippedSeconds = [];
  for (let s = 0; s <= Math.max(-1, ...idx); s++) if (!have.has(s)) skippedSeconds.push(s);
  const out = {
    seconds: seconds.length,
    skippedSeconds,
    partialSeconds: idx.filter((_, i) => seconds[i].partial === true),
  };
  for (const k of keys)
    out[k] = collapseRuns(
      seconds.map((row) => row[k] ?? null),
      idx,
    );
  return out;
}

// Run statuses the CLI reports as UNVERIFIABLE (exit 2): nothing was measured on this run. Any other
// non-"ran" status is a FAIL — the probe ran and its own output, or the game, is broken.
export const UNVERIFIABLE_RUN_STATUSES = new Set([
  "godot_missing",
  "import_unverifiable",
  "timeout", // the limit was reached: nothing was measured
  "scene_load_failed",
  "stale_metrics",
  "no_samples",
]);

// A per-run token handed to the probe (`--run-id=`) and stamped into its metrics. A token match, not
// a delete-before-spawn: deleting can fail on Windows while a file is locked, a token cannot.
export const newRunId = () => `${Date.now().toString(36)}-${randomUUID()}`;

// Decide the probe's result once it has exited. No file = the boot never reached _finish; a file
// without THIS run's id is a leftover (or a crash before writing); a run that logged a script or
// runtime error (run-smoke's boot scan) is `runtime_errors`, a FAIL — none of them is ever a pass.
// The probe's own `exitCode` must agree: a nonzero exit over a fresh, clean file (a crash after the
// write) is `nonzero_exit`, a FAIL. Zero sampled frames measured nothing: `no_samples`, unverifiable.
export function readProbeResult({
  out,
  outPath,
  scene,
  runId,
  exitCode = 0,
  existsFn,
  readFileFn,
}) {
  if (!existsFn(outPath)) {
    // A --scene the probe could not load: that screen was never measured (unverifiable).
    if (scene != null && out.includes("[PERF_PROBE] error=scene_load_failed"))
      return { status: "scene_load_failed", ok: false, output: out, outPath, scene };
    return { status: "no_metrics", ok: false, output: out, outPath };
  }
  let metrics;
  try {
    metrics = JSON.parse(readFileFn(outPath));
  } catch (e) {
    return { status: "bad_metrics", ok: false, output: out, outPath, error: String(e) };
  }
  if (metrics?.runId !== runId) {
    const note = `${outPath} is not this run's (runId ${metrics?.runId ?? "absent"}, expected ${runId})`;
    return { status: "stale_metrics", ok: false, output: out, outPath, note };
  }
  const errors = scanBootErrors(out);
  if (errors.length > 0)
    return { status: "runtime_errors", ok: false, output: out, outPath, metrics, errors };
  if (exitCode !== 0)
    return { status: "nonzero_exit", ok: false, output: out, outPath, metrics, exitCode };
  if (typeof metrics.framesSampled === "number" && !(metrics.framesSampled >= 1)) {
    const note = `the probe sampled ${metrics.framesSampled} frames — nothing was measured`;
    return { status: "no_samples", ok: false, output: out, outPath, metrics, note };
  }
  return { status: "ran", ok: true, metrics, output: out, outPath };
}

// The CLI's result for a run that produced metrics. `ok` is the FINAL verdict's pass — a run that
// cleared every budget it asserted but asserted none is unverifiable, and is not ok.
export function perfResult({ run, ev, v, scene, budgets, budgetSource }) {
  const { seconds, ...metrics } = run.metrics ?? {};
  return {
    status: run.status,
    ok: v.status === "pass",
    verdict: v,
    scene,
    metrics,
    perSecond: collapseSeconds(seconds),
    budgets,
    budgetSource,
    asserted: ev.asserted,
    of: ev.of,
    breaches: ev.breaches,
    metricsPath: run.outPath,
  };
}
