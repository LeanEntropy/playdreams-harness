// Project config loading. Nothing project-specific lives in the skill: tiers, budgets, views and URLs
// come from the project's perf-gate.config.json, tiers.json and thresholds.json.
import fs from "node:fs";
import path from "node:path";

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

export const CONFIG_DEFAULTS = {
  projectDir: ".",
  tiersFile: "tiers.json",
  thresholdsFile: "thresholds.json",
  readyExpr: "!!window.__GAME_TEST__",
  readyTimeoutMs: 90_000,
  window: { width: 1920, height: 1080 },
  windowMs: 10_000,
  warmupMs: 10_000,
  phases: ["cold", "warm"],
  presented: true,
  outDir: "perf-runs",
  lock: { path: null, waitOn: [], maxWaitMin: 20 },
  device: { requireAc: true, maxCpuBusyPct: 50, maxGpuUtilPct: 30 },
};

export const THRESHOLD_DEFAULTS = {
  hitchMs: 50,
  minWindowMs: 10_000,
  defaults: {},
  cold: {},
  requirePresented: false,
  requireGpuTimer: false,
};

export function validateTier(name, t) {
  const errs = [];
  if (!t) return [`tier "${name}" not found`];
  if (!t.expect) errs.push(`tier "${name}": "expect" (adapter regex) is required`);
  if (t.flags && !Array.isArray(t.flags)) errs.push(`tier "${name}": "flags" must be an array`);
  try {
    new RegExp(t.expect, "i");
  } catch (e) {
    errs.push(`tier "${name}": bad expect regex: ${e.message}`);
  }
  return errs;
}

export function loadConfig(configFile, overrides = {}) {
  const abs = path.resolve(configFile);
  const dir = path.dirname(abs);
  const raw = readJson(abs);
  const cfg = { ...CONFIG_DEFAULTS, ...raw, ...overrides };
  cfg.lock = { ...CONFIG_DEFAULTS.lock, ...(raw.lock ?? {}) };
  cfg.device = { ...CONFIG_DEFAULTS.device, ...(raw.device ?? {}) };
  cfg.configDir = dir;
  cfg.projectDir = path.resolve(dir, cfg.projectDir);
  cfg.outDir = path.resolve(dir, cfg.outDir);
  const tiersDoc = readJson(path.resolve(dir, cfg.tiersFile));
  cfg.tiers = tiersDoc.tiers ?? tiersDoc;
  cfg.thresholds = { ...THRESHOLD_DEFAULTS, ...readJson(path.resolve(dir, cfg.thresholdsFile)) };
  if (!cfg.url) throw new Error(`${configFile}: "url" is required`);
  if (!Array.isArray(cfg.views) || !cfg.views.length)
    throw new Error(`${configFile}: "views" must list at least one {id, setupExpr}`);
  return cfg;
}

export function tierBudgets(cfg, tierName, phase) {
  const t = cfg.tiers[tierName] ?? {};
  return phase === "cold"
    ? { ...cfg.thresholds.cold, ...(t.coldBudgets ?? {}) }
    : { ...cfg.thresholds.defaults, ...(t.budgets ?? {}) };
}
