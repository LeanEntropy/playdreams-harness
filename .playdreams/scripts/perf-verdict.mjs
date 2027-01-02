// Perf-budget verdict (B2): compares a perf report (written by the runtime
// gates — web-smoke's FPS sample today; the Godot GUT probe per _gut-testing.md)
// against genre/dimension budgets. ADVISORY by design: the CLI always exits 0
// on a successful analysis — per-project config may promote it to a gate,
// never by default. Budgets live in config.json.perfBudget (the single config
// doctrine — no separate budget file): { profile: "2d"|"3d", mobile: bool,
// overrides: { minFps, maxFrameMsP95, maxDrawCalls, maxPhysicsMs, maxMemoryMb } }.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STATE_DIR } from "./paths.mjs";

export const PERF_REPORT = `${STATE_DIR}/perf-report.json`;

// Working defaults: 60fps-target 2D casual vs heavier 3D. Tune per project via
// config.json.perfBudget.overrides, never by editing these.
export const DEFAULT_BUDGETS = {
  "2d": { minFps: 55, maxFrameMsP95: 22, maxDrawCalls: 200, maxPhysicsMs: 4, maxMemoryMb: 512 },
  "3d": { minFps: 50, maxFrameMsP95: 28, maxDrawCalls: 600, maxPhysicsMs: 6, maxMemoryMb: 1024 },
};

// Device-class adjustment when the project targets mobile (android/ios):
// lower fps floor, wider frame budget, tighter draw calls + memory.
export const MOBILE_MULTIPLIERS = {
  minFps: 0.85,
  maxFrameMsP95: 1.3,
  maxDrawCalls: 0.6,
  maxPhysicsMs: 1.25,
  maxMemoryMb: 0.5,
};

export function resolveBudget({ profile = "2d", mobile = false, overrides = {} } = {}) {
  const base = DEFAULT_BUDGETS[profile] ?? DEFAULT_BUDGETS["2d"];
  const out = { ...base };
  if (mobile) for (const k of Object.keys(out)) out[k] = Math.round(out[k] * MOBILE_MULTIPLIERS[k]);
  return { ...out, ...overrides };
}

// Compare a report against a budget. Only metrics PRESENT in the report are
// checked (a web report has fps only; a Godot probe adds frame/physics/draw) —
// missing metrics are listed as unchecked, never breaches.
export function perfVerdict(report, budget) {
  const checks = [
    ["fps", "minFps", (v, b) => v >= b],
    ["frameMsP95", "maxFrameMsP95", (v, b) => v <= b],
    ["drawCalls", "maxDrawCalls", (v, b) => v <= b],
    ["physicsMs", "maxPhysicsMs", (v, b) => v <= b],
    ["memoryMb", "maxMemoryMb", (v, b) => v <= b],
  ];
  const breaches = [];
  const checked = [];
  const unchecked = [];
  for (const [metric, budgetKey, pass] of checks) {
    const v = Number(report?.[metric]);
    if (!Number.isFinite(v)) {
      unchecked.push(metric);
      continue;
    }
    checked.push(metric);
    if (!pass(v, budget[budgetKey])) breaches.push({ metric, value: v, budget: budget[budgetKey] });
  }
  return {
    ok: breaches.length === 0 && checked.length > 0,
    advisory: true,
    breaches,
    checked,
    unchecked,
    ...(checked.length === 0 ? { reason: "no perf metrics recorded yet" } : {}),
  };
}

// CLI: node .playdreams/scripts/perf-verdict.mjs [--report <path>] [--profile 2d|3d] [--mobile]
// Reads config.json.perfBudget for profile/mobile/overrides (flags override).
// Exit 0 on a successful analysis (advisory — breaches are FINDINGS); 1 only
// when the analysis itself fails.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(join(".playdreams", "config.json"), "utf8")).perfBudget ?? {};
  } catch {
    /* no config — defaults */
  }
  const budget = resolveBudget({
    profile: flag("profile") ?? cfg.profile ?? "2d",
    mobile: argv.includes("--mobile") || !!cfg.mobile,
    overrides: cfg.overrides ?? {},
  });
  const reportPath = flag("report") ?? PERF_REPORT;
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch (e) {
    console.error(
      `[perf-verdict] no readable perf report at ${reportPath} (${e.message}) — run a runtime gate that samples perf first (web-smoke, or the GUT perf probe).`,
    );
    process.exit(1);
  }
  const v = perfVerdict(report, budget);
  console.log(JSON.stringify({ ...v, budget, report: reportPath }));
  for (const b of v.breaches)
    console.error(`[perf-verdict] ADVISORY breach: ${b.metric}=${b.value} vs budget ${b.budget}`);
  process.exit(0);
}
