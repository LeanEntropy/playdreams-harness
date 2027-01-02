import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { DEFAULT_IMPORT_TIMEOUT_MS, importFailure, runGodotImport } from "./lib/godot-import.mjs";
import {
  BUDGET_RULES,
  newRunId,
  normalizeScene,
  perfResult,
  readPerfConfig,
  readProbeResult,
  resolveBudgets,
  sceneArgError,
  UNVERIFIABLE_RUN_STATUSES,
} from "./lib/perf-screen.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// Headless performance-regression gate for an arbitrary Godot project.
//
// SCOPE: a CPU/logic/memory regression PROXY, not absolute web/GPU perf. Godot
// --headless uses a dummy renderer, so frame/GPU render time is meaningless and is
// NOT measured (see godot/perf_probe.gd). We sample only what is real headless:
// process/physics ms (avg + p95), peak static memory (MB), max node + orphan counts.
//
// An --import warmup runs first (class_name discovery, as run-smoke.mjs) — without it the boot fails
// with spurious "Could not find type X" errors. `--scene res://x.tscn` boots that screen instead of
// the main scene, with its own budgets (perf.screens); samples are reported per second, collapsed.

// Absolute path to the shipped Godot-side probe script.
const PROBE_GD = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "godot",
  "perf_probe.gd",
);
// The probe writes this file at the project root (a real OS path we hand it via --out).
const METRICS_FILENAME = "perf-metrics.json";

// BUDGET_RULES (each budget an upper bound on one metric) live in lib/perf-screen.mjs, beside the
// type check every configured budget value must pass.

// Pure: compare sampled metrics against budgets. A budget key that is absent/null is
// NOT asserted. A metric that the probe did not produce for a present budget is a
// breach ("metric_missing") — we never silently pass an unmeasured budget. Returns
// { ok, breaches: [...], asserted, of } — the two integers the verdict rests on.
//
// NEVER DELETE THE PERMISSIVE BRANCH — COUNT IT. `if (budget == null) continue` stays exactly as
// it was; what changed is that the skipped rules now appear in the DENOMINATOR. Deleting the branch
// would turn a silent pass into a hard fail on every project that budgets a subset, which is how a
// gate gets switched off; counting it makes the silence visible. `of` is the number of rules this
// gate COULD assert, `asserted` the number it did — and a run where those two differ by everything
// (`asserted === 0`) is the vacuous pass this gate shipped with, now refused by the CLI below.
export function evaluatePerf(metrics, budgets = {}) {
  const breaches = [];
  const of = BUDGET_RULES.length;
  const asserted = BUDGET_RULES.filter((r) => budgets[r.budget] != null).length;
  if (metrics == null || typeof metrics !== "object") {
    return {
      ok: false,
      asserted,
      of,
      breaches: [{ key: "metrics", label: "metrics", reason: "malformed_metrics" }],
    };
  }
  for (const rule of BUDGET_RULES) {
    const budget = budgets[rule.budget];
    if (budget == null) continue; // unbudgeted = not asserted (counted in `of`, absent from `asserted`)
    const actual = metrics[rule.metric];
    if (typeof actual !== "number" || Number.isNaN(actual)) {
      breaches.push({
        key: rule.budget,
        label: rule.label,
        budget,
        actual: actual ?? null,
        reason: "metric_missing",
      });
      continue;
    }
    if (actual > budget) {
      breaches.push({ key: rule.budget, label: rule.label, budget, actual, reason: "over_budget" });
    }
  }
  return { ok: breaches.length === 0, asserted, of, breaches };
}

// Build the probe argv. Godot reads the target project via --path and runs the probe via --script;
// the probe's OWN args follow a bare `--` (OS.get_cmdline_user_args) — `--scene` is also a real
// engine option, and the engine may discard or reinterpret custom args placed before `--`.
// `scene` (a res:// .tscn/.scn) starts the probe at that screen instead of the main scene.
export function perfArgs({ projectDir, probeGd = PROBE_GD, frames, outPath, scene, runId }) {
  const args = ["--headless", "--path", projectDir, "--script", probeGd, "--"];
  if (scene != null) args.push(`--scene=${scene}`);
  if (runId != null) args.push(`--run-id=${runId}`);
  if (frames != null) args.push(`--frames=${frames}`);
  if (outPath != null) args.push(`--out=${outPath}`);
  return args;
}

// The --import warmup is lib/godot-import.mjs (own timeout, completeness check); importArgs is
// re-exported so existing callers keep this import site.
export { importArgs } from "./lib/godot-import.mjs";

// Run the probe and resolve a raw run result (no budget verdict yet). spawnFn/existsFn/
// readFileFn injectable for testing. Result:
//   { status: "ran"|"timeout"|"godot_missing"|"import_unverifiable"|"scene_load_failed"|
//             "no_metrics"|"bad_metrics"|"stale_metrics"|"runtime_errors", ok, ... }
export function runPerf({
  godotBin,
  projectDir,
  frames,
  scene,
  runId = newRunId(), // the probe stamps it into its metrics; another run's file never passes
  probeGd = PROBE_GD,
  metricsFilename = METRICS_FILENAME,
  timeoutMs = timeLimits().startMs,
  importTimeoutMs = DEFAULT_IMPORT_TIMEOUT_MS, // the warmup's own budget, never the probe's
  spawnFn = spawn,
  existsFn = existsSync,
  readFileFn = (p) => readFileSync(p, "utf8"),
}) {
  const outPath = path.resolve(projectDir, metricsFilename);
  return new Promise((resolve) => {
    runGodotImport({ godotBin, projectDir, spawnFn, timeoutMs: importTimeoutMs }).then((imp) => {
      if (!imp.ok) {
        resolve({ ...importFailure(imp), error: imp.reason });
        return;
      }
      let child;
      try {
        child = spawnFn(godotBin, perfArgs({ projectDir, probeGd, frames, outPath, scene, runId }));
      } catch (e) {
        resolve({ status: "godot_missing", ok: false, error: String(e) });
        return;
      }
      let out = "";
      let settled = false;
      const finish = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill();
        } catch {
          /* already gone */
        }
        resolve(r);
      };
      const timer = setTimeout(
        () => finish({ status: "timeout", ok: false, output: out }),
        timeoutMs,
      );
      child.on("error", (e) => finish({ status: "godot_missing", ok: false, error: String(e) }));
      child.stdout?.on("data", (d) => {
        out += d.toString();
      });
      child.stderr?.on("data", (d) => {
        out += d.toString();
      });
      // No file, a load failure, a parse failure, another run's file or a logged runtime error:
      // never a pass (lib/perf-screen readProbeResult).
      // ...or a probe whose own exit code disagrees with its clean file (a crash after the write).
      child.on("close", (code) =>
        finish(
          readProbeResult({ out, outPath, scene, runId, exitCode: code, existsFn, readFileFn }),
        ),
      );
    });
  });
}

// CLI: run-perf.mjs <projectDir> [frames] [--scene res://...]
// Reads the perf budgets from <projectDir>/.playdreams/config.json (the perf object; per-screen
// overrides under perf.screens — merge rule in lib/perf-screen.mjs), runs the probe, evaluates,
// prints JSON, exits through the verdict contract.

function main() {
  // help / unknown flag exit here, before env loading or any spawn (I195)
  const cli = guardRunnerCli(process.argv.slice(2), {
    usage:
      "usage: run-perf.mjs <projectDir> [frames] [--scene res://path.tscn] [--import-timeout-ms N]",
    importTimeout: true,
    values: ["scene"],
    checks: { scene: sceneArgError },
  });
  const [projectArg, framesArg] = cli.positional;
  if (!projectArg) {
    console.log(
      JSON.stringify({
        status: "error",
        ok: false,
        error: "usage: run-perf.mjs <projectDir> [frames]",
      }),
    );
    process.exit(1);
    return;
  }
  const projectDir = path.resolve(projectArg);
  // GODOT_BIN comes from the single .env at the HARNESS root (this script's project),
  // matching run-smoke.mjs / run-capture.mjs.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const harnessRoot = path.resolve(here, "..", "..");
  loadEnvOrExit(harnessRoot);
  const scene = cli.flags.scene != null ? normalizeScene(cli.flags.scene) : null;
  const {
    budgets,
    source: budgetSource,
    error,
  } = resolveBudgets(readPerfConfig(projectDir), scene);
  if (error) {
    // A budget the gate cannot read is no budget at all: unverifiable, and Godot is never started.
    console.log(JSON.stringify({ status: "bad_config", ok: false, error, scene }));
    const of = { of: BUDGET_RULES.length, unit: "budget(s) asserted" };
    process.exit(report("run-perf", unverifiable(`bad perf config: ${error}`, of)));
    return;
  }
  runPerf({
    godotBin: process.env.GODOT_BIN || "godot",
    projectDir,
    frames: framesArg != null ? Number(framesArg) : undefined,
    scene: scene ?? undefined,
    importTimeoutMs: cli.importTimeoutMs ?? undefined,
  }).then((run) => {
    if (!run.ok) {
      // The probe could not produce metrics — surface the run status, do not evaluate. A box with
      // no Godot is UNVERIFIABLE (the instrument was never there); a probe that ran and produced
      // nothing usable is a FAIL (the instrument is broken, and that is a real defect).
      console.log(JSON.stringify({ ...run, output: undefined, budgets, evaluated: false }));
      // So are an incomplete import, a --scene that would not load, and another run's metrics file.
      const noToolchain = UNVERIFIABLE_RUN_STATUSES.has(run.status);
      process.exit(
        report(
          "run-perf",
          noToolchain
            ? unverifiable(
                `the perf probe could not run: ${run.status} — ${run.note ?? (run.status === "timeout" ? "it did not finish in time" : run.scene ? `could not load ${run.scene}` : "no Godot on this box")}, so no budget was tested`,
                { of: BUDGET_RULES.length, unit: "budget(s) asserted" },
              )
            : verdict({
                status: "fail",
                checked: 0,
                of: BUDGET_RULES.length,
                unit: "budget(s) asserted",
                reason: `the perf probe failed: ${run.status}${run.errors ? ` — ${run.errors[0]}` : ""}`,
              }),
        ),
      );
      return;
    }
    const ev = evaluatePerf(run.metrics, budgets);
    // THE VACUOUS PASS THIS GATE SHIPPED WITH. `readPerfConfig` returns `{}` for a project with no
    // `perf` block, every rule then hits `if (budget == null) continue`, and the gate exited 0
    // having asserted NOTHING — the same colour as a run that cleared five budgets. A project that
    // never authored budgets shipped regressions under a green perf gate. Zero asserted is now
    // UNVERIFIABLE (exit 2): the run happened and the samples are real, but no budget was tested,
    // and that is not a pass. It is also not a failure — there is nothing here to have failed.
    const v =
      ev.asserted === 0
        ? unverifiable(
            `${budgetSource === "screen" ? `perf.screens["${scene}"] nulls every budget` : "no `perf` block in the project's .playdreams/config.json"} — this run measured samples but asserted no budget`,
            { of: ev.of, unit: "budget(s) asserted" },
          )
        : verdict({
            status: ev.ok ? "pass" : "fail",
            checked: ev.asserted,
            of: ev.of,
            unit: "budget(s) asserted",
            detail: ev.ok
              ? `no breach over ${framesArg ?? "default"} frame(s) on ${scene ?? "the main scene"}`
              : `${ev.breaches.length} breach(es): ${ev.breaches.map((b) => b.key).join(", ")}`,
          });
    // `ok` follows the final verdict; per-second rows leave `metrics` for a collapsed `perSecond`.
    const result = perfResult({ run, ev, v, scene, budgets, budgetSource });
    console.log(JSON.stringify(result, null, 2));
    process.exit(report("run-perf", v));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
