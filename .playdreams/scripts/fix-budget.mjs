// THE FIX BUDGET (owner request 2026-12-17): how many review / visual reject -> fix attempts a feature
// gets before the harness stops and asks the user. The owner controls it from the Art Studio Settings
// page (Owner controls) or the project's .env; the `!` CLI (`scope-state-cli.mjs set-fix-budget`) is
// an extra route. The AGENT never raises it (self-unlock-guard; studio_settings_set only lowers).
//
// PRECEDENCE for the active feature, highest first:
//   1. the feature's own budget, `feature.fixBudget` in scope-state.json: an explicit per-feature
//      override (Studio Settings, or the `!` CLI). A feature started from now on has none (null);
//   2. PLAYDREAMS_FIX_BUDGET in the owner's own .env / .env.local (lib/owner-env.mjs: the FILES only,
//      never the process env, which an agent can set for its own command);
//   3. the project default the Studio Settings page sets, `fixBudgetDefault.n` in scope-state.json;
//   4. DEFAULT_FIX_BUDGET (3).
// Values: a whole number from 1 to MAX_FIX_BUDGET. A bad .env value warns and is ignored.
import { ownerEnv } from "./lib/owner-env.mjs";

export const DEFAULT_FIX_BUDGET = 3;
export const FIX_BUDGET_ENV = "PLAYDREAMS_FIX_BUDGET";
export const MAX_FIX_BUDGET = 99;

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const isBudget = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_FIX_BUDGET;

/** -> { ok: true, n } | { ok: false, reason } */
export function parseFixBudget(raw) {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) return { ok: false, reason: `"${s.slice(0, 24)}" is not a whole number` };
  const n = Number(s);
  return isBudget(n) ? { ok: true, n } : { ok: false, reason: `use 1 to ${MAX_FIX_BUDGET}` };
}

const rootOf = (opts) => opts.root ?? (process.env.HARNESS_PROJECT_DIR || process.cwd());

/**
 * The project default: { n, source: "env" | "studio" | "default", envVar, envFile, warning }.
 * `opts.env` injects ownerEnv's answer (tests); `opts.root` the project root.
 */
export function projectFixBudget(s, opts = {}) {
  const hit = (opts.env ?? ownerEnv(rootOf(opts), [FIX_BUDGET_ENV]))[FIX_BUDGET_ENV];
  const base = { envVar: FIX_BUDGET_ENV, envFile: null, warning: null };
  if (hit) {
    const h = typeof hit === "object" ? hit : { value: hit, file: ".env" };
    const p = parseFixBudget(h.value);
    if (p.ok) return { ...base, n: p.n, source: "env", envFile: h.file };
    base.warning = `${FIX_BUDGET_ENV} in ${h.file}: ${p.reason}; ignored`;
  }
  const studio = s?.fixBudgetDefault?.n;
  if (isBudget(studio)) return { ...base, n: studio, source: "studio" };
  return { ...base, n: DEFAULT_FIX_BUDGET, source: "default" };
}

/** The fix budget in effect for the ledger's active feature (see the precedence above). */
export function fixBudgetOf(s, opts = {}) {
  const own = s?.feature?.fixBudget;
  return Number.isInteger(own) && own >= 1 ? own : projectFixBudget(s, opts).n;
}

/** What Settings and studio_settings_get show. */
export function describeFixBudget(s, opts = {}) {
  const d = projectFixBudget(s, opts);
  const f = s?.feature;
  const override = Number.isInteger(f?.fixBudget) && f.fixBudget >= 1 ? f.fixBudget : null;
  return {
    default: {
      n: d.n,
      source: d.source,
      envVar: d.envVar,
      envOverride: d.source === "env",
      envFile: d.envFile,
      studio: isBudget(s?.fixBudgetDefault?.n) ? s.fixBudgetDefault.n : null,
      builtIn: DEFAULT_FIX_BUDGET,
      warning: d.warning,
    },
    feature: f?.id
      ? {
          id: f.id,
          status: f.status ?? null,
          attempts: f.fixAttempts ?? 0,
          budget: override ?? d.n,
          override,
        }
      : null,
    max: MAX_FIX_BUDGET,
  };
}

/** One owner action row in the ledger (`ownerActions`, newest last, the last 50 kept). */
export function withOwnerAction(s, row, at) {
  const next = structuredClone(s ?? {});
  next.ownerActions = [...(next.ownerActions ?? []), { at, by: "owner", ...row }].slice(-50);
  next.updatedAt = at;
  return next;
}

const checked = (n) => {
  if (n === null) return null;
  const p = parseFixBudget(n);
  if (!p.ok) throw fail(400, "BAD_VALUE", `fix budget: ${p.reason}`);
  return p.n;
};

/** Pure: the project default set (`n`) or cleared (null) by the owner, recorded as theirs. */
export function setProjectFixBudget(s, n, { via = "studio-settings", now = new Date() } = {}) {
  const v = checked(n);
  const at = now.toISOString();
  const next = withOwnerAction(s, { action: "fix-budget-default", value: v, via }, at);
  if (v === null) delete next.fixBudgetDefault;
  else next.fixBudgetDefault = { n: v, setAt: at, via };
  return next;
}

/** Pure: the active feature's own budget set (`n`) or cleared back to the default (null). */
export function setFeatureFixBudget(s, id, n, { via = "studio-settings", now = new Date() } = {}) {
  if (!id || s?.feature?.id !== id)
    throw fail(409, "NOT_ACTIVE", `${id ?? "?"} is not the active feature`);
  const v = checked(n);
  const at = now.toISOString();
  const next = withOwnerAction(s, { action: "fix-budget", feature: id, value: v, via }, at);
  next.feature = { ...next.feature, fixBudget: v };
  return next;
}
