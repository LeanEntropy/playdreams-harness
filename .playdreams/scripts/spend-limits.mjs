// The spend limits every paid path reserves against, from ONE place. PRECEDENCE, highest first:
//   1. the OWNER's own .env / .env.local (lib/owner-env.mjs; the keys in LIMIT_KEYS plus
//      JEN_MODEL_MONTHLY_BUDGET_USD): sets the limit in BOTH directions and wins. The agent can
//      neither write nor read those files (self-unlock-guard, block-secret-reads), so this is the
//      owner's own control, like the Studio Settings page;
//   2. the project config (`.playdreams/config.json` → `costLedger`: Studio Settings, approved
//      requests), else the harness defaults;
//   3. the PROCESS environment may only TIGHTEN a limit the owner's .env does not set (the lower of
//      the two wins), because an agent can set a variable for its own command (`X=1 node …`) and
//      must not loosen the caps or the approval threshold that way.
// A config or owner-.env value of null / "off" turns that limit off (the owner's explicit choice);
// a process value can still tighten it back on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownerEnv } from "./lib/owner-env.mjs";
import { MODEL_BUDGET_ENV, MODEL_BUDGET_MAX, modelCaps } from "./model-budget.mjs";

export const DEFAULT_LIMITS = Object.freeze({
  perRunUsd: 5,
  perDayUsd: 25,
  perMonthUsd: 10,
  approvalAboveUsd: 0.5,
});
/**
 * The run and day caps alone: what reserve()/generateTakes() apply when a caller passes no caps at
 * all (an internal caller or a test). Every user-facing path passes spendCaps(...) explicitly.
 */
export const BASE_CAPS = Object.freeze({
  perRunUsd: DEFAULT_LIMITS.perRunUsd,
  perDayUsd: DEFAULT_LIMITS.perDayUsd,
});
/** caps key -> [config.json costLedger key, env key]. */
export const LIMIT_KEYS = Object.freeze({
  perRunUsd: ["perRunUsd", "SPRITE_STUDIO_MAX_USD_PER_RUN"],
  perDayUsd: ["perDayUsd", "SPRITE_STUDIO_MAX_USD_PER_DAY"],
  perMonthUsd: ["monthlyBudgetUsd", "JEN_MONTHLY_BUDGET_USD"],
  approvalAboveUsd: ["requireApprovalAboveUsd", "JEN_APPROVAL_ABOVE_USD"],
});

/** The highest value each limit takes (Studio Settings and the owner's .env alike). */
export const LIMIT_MAX = Object.freeze({
  perRunUsd: 500,
  perDayUsd: 1000,
  perMonthUsd: 10000,
  approvalAboveUsd: 100,
});
/** The limits that may be off ("off" in the owner's .env, null in costLedger). */
const ENV_OFF = new Set(["perMonthUsd", "approvalAboveUsd"]);

const usd = (v) => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Every owner-.env key a spend limit reads. */
export const OWNER_SPEND_ENV = Object.freeze([
  ...Object.values(LIMIT_KEYS).map(([, e]) => e),
  MODEL_BUDGET_ENV,
]);

function parseOwnerUsd(raw, canOff, max) {
  const s = String(raw).trim();
  if (/^off$/i.test(s))
    return canOff ? { ok: true, usd: null } : { ok: false, reason: "this limit cannot be off" };
  if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, reason: `"${s.slice(0, 24)}" is not dollars` };
  const n = Math.round(Number(s) * 100) / 100;
  return n > max ? { ok: false, reason: `above the maximum of $${max}` } : { ok: true, usd: n };
}

/**
 * The owner's .env spend settings: { overlay (costLedger keys -> usd | null), modelUsd, keys
 * ({ envKey: { value, file } } in effect), warnings }. `found` injects ownerEnv's answer (tests).
 * A bad value (junk, a negative, over the maximum, "off" on a run or day cap) is ignored with a
 * warning: the config value stays in effect.
 */
export function ownerSpend(repoRoot, found = undefined) {
  const hits = found ?? ownerEnv(repoRoot, OWNER_SPEND_ENV);
  const out = { overlay: {}, modelUsd: undefined, keys: {}, warnings: [] };
  const take = (envKey, canOff, max, put) => {
    const hit = hits[envKey];
    if (!hit) return;
    const h = typeof hit === "object" ? hit : { value: hit, file: ".env" };
    const p = parseOwnerUsd(h.value, canOff, max);
    if (!p.ok) return out.warnings.push(`${envKey} in ${h.file}: ${p.reason}; ignored`);
    out.keys[envKey] = h;
    put(p.usd);
  };
  for (const [capKey, [confKey, envKey]] of Object.entries(LIMIT_KEYS))
    take(envKey, ENV_OFF.has(capKey), LIMIT_MAX[capKey], (v) => {
      out.overlay[confKey] = v;
    });
  take(MODEL_BUDGET_ENV, false, MODEL_BUDGET_MAX, (v) => {
    out.modelUsd = v;
  });
  return out;
}

/** Keys that may be null (off); a null run or day cap falls back to its default (never off). */
const NULLABLE = new Set(["requireApprovalAboveUsd", "monthlyBudgetUsd", "perRunUsd", "perDayUsd"]);

/**
 * The project's costLedger block → { ledger, error }. No config file is the defaults (a fresh
 * project); anything else that is not a clean read — unreadable, unparseable, a costLedger that is
 * not an object, a limit that is neither a non-negative number nor an allowed null — is `error`,
 * and every paid path refuses on it (fail closed; reserve() and the approvers check caps.configError).
 */
export function readLedger(repoRoot) {
  if (!repoRoot) return { ledger: {}, error: null };
  let text;
  try {
    text = readFileSync(join(repoRoot, ".playdreams", "config.json"), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { ledger: {}, error: null };
    return { ledger: {}, error: `.playdreams/config.json is unreadable (${e?.code ?? e})` };
  }
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    return { ledger: {}, error: ".playdreams/config.json does not parse" };
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg))
    return { ledger: {}, error: ".playdreams/config.json is not a JSON object" };
  const ledger = cfg.costLedger;
  if (ledger === undefined) return { ledger: {}, error: null };
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger))
    return { ledger: {}, error: "costLedger is not an object" };
  for (const confKey of Object.values(LIMIT_KEYS).map(([k]) => k)) {
    if (!Object.hasOwn(ledger, confKey)) continue;
    const v = ledger[confKey];
    if (v === null ? !NULLABLE.has(confKey) : usd(v) === undefined || typeof v !== "number")
      return { ledger: {}, error: `costLedger.${confKey} is not a non-negative number or null` };
  }
  const models = ledger.perModelMonthlyUsd;
  const badAmount = (v) => typeof v !== "number" || !Number.isFinite(v) || v < 0;
  if (
    models !== undefined &&
    (!models ||
      typeof models !== "object" ||
      Array.isArray(models) ||
      Object.values(models).some(badAmount))
  )
    return {
      ledger: {},
      error: "costLedger.perModelMonthlyUsd is not an object of dollar amounts",
    };
  return { ledger, error: null };
}

/** The project's costLedger block, or {} when absent or invalid (readLedger has the error). */
export const configLimits = (repoRoot) => readLedger(repoRoot).ledger;

/** True when the owner set any budget key in this costLedger block (a null "off" counts). */
export const budgetSet = (ledger) =>
  Boolean(ledger) &&
  [...Object.values(LIMIT_KEYS).map(([k]) => k), "perModelMonthlyUsd"].some((k) =>
    Object.hasOwn(ledger, k),
  );

/** The refusal every paid path gives while the project has no budget (no config or no keys). */
export const BUDGET_NOT_SET_TEXT =
  "no spend budget is set for this project, so paid generation is off. Set one in the Art Studio " +
  "Settings page (Spend limits), or in the project's .env (e.g. SPRITE_STUDIO_MAX_USD_PER_DAY=10), " +
  "or ask Claude to file a request (node .playdreams/scripts/budget.mjs request --perDayUsd <usd>) " +
  "and approve it. Quotes and dry runs still work.";

/** True when this costLedger block turns the daily limit into the owner's pre-approval. */
export const preapproves = (ledger) =>
  Boolean(ledger) && Object.hasOwn(ledger, "perDayUsd") && usd(ledger.perDayUsd) !== undefined;

/**
 * spendCaps(repoRoot, env) -> { perRunUsd, perDayUsd, perMonthUsd?, approvalAboveUsd?,
 *   perModelMonthUsd: { defaultUsd, byModel } }.
 * Per key: the owner's .env value when set (both directions), else the config value (null = off,
 * absent = the default) min() the process env value. `repoRoot` null means defaults only; `env` {}
 * means no tightening; `owner` injects ownerEnv's answer (tests).
 */
export function spendCaps(repoRoot, env = {}, { owner } = {}) {
  const { ledger: fromFile, error } = readLedger(repoRoot);
  const own = repoRoot ? ownerSpend(repoRoot, owner) : ownerSpend(null, {});
  // The owner's .env reads as if written in costLedger: it counts as a set budget and its daily
  // limit is the owner's pre-approval, exactly like the Settings page's value.
  const conf = error ? fromFile : { ...fromFile, ...own.overlay };
  if (!error && own.modelUsd !== undefined) conf.perModelMonthlyUsd ??= {};
  // No budget the owner set (no config file, or no costLedger budget key) means no paid generation:
  // every paid path refuses on configError, coded BUDGET_NOT_SET. repoRoot null stays the defaults.
  const out = error
    ? { configError: error, configCode: "BUDGET_CONFIG_INVALID" }
    : repoRoot && !budgetSet(conf)
      ? { configError: BUDGET_NOT_SET_TEXT, configCode: "BUDGET_NOT_SET" }
      : {};
  for (const [key, [confKey, envKey]] of Object.entries(LIMIT_KEYS)) {
    const fromConf = Object.hasOwn(conf, confKey) ? usd(conf[confKey]) : DEFAULT_LIMITS[key];
    const fromEnv = Object.hasOwn(own.overlay, confKey) ? undefined : usd(env?.[envKey]);
    const v =
      fromConf === undefined
        ? fromEnv
        : fromEnv === undefined
          ? fromConf
          : Math.min(fromConf, fromEnv);
    if (v !== undefined) out[key] = v;
  }
  // The run and day caps are never off: a missing one falls back to its default.
  out.perRunUsd ??= DEFAULT_LIMITS.perRunUsd;
  out.perDayUsd ??= DEFAULT_LIMITS.perDayUsd;
  // A daily limit the owner SET (costLedger.perDayUsd) is their pre-approval: a job that keeps
  // today's spend within it runs with no per-job ask, and one past it asks (approvalNeeded). The
  // default threshold then steps aside; a threshold the owner set too (config or env) still asks.
  if (preapproves(conf)) {
    out.dailyPreapproval = true;
    const thresholdSet =
      Object.hasOwn(conf, "requireApprovalAboveUsd") ||
      usd(env?.[LIMIT_KEYS.approvalAboveUsd[1]]) !== undefined;
    if (!thresholdSet) delete out.approvalAboveUsd;
  }
  // Every model's monthly cap ($3 unless the config says otherwise; model-budget.mjs). Never off.
  out.perModelMonthUsd = modelCaps(conf, env, own.modelUsd);
  return out;
}

/**
 * Why a job of `usd` needs the human's yes, or null when it runs without asking: "threshold" (above
 * caps.approvalAboveUsd) or "daily" (an owner-set daily limit that `dayUsd` + `usd` would pass). The
 * ONE rule: the approvers (art-gen-consent spendGate, the studio host) and reserve() all ask it.
 */
export function approvalNeeded(caps, usd, dayUsd = 0) {
  if (caps?.configError || !Number.isFinite(usd)) return "config";
  if (Number.isFinite(caps?.approvalAboveUsd) && !(usd <= caps.approvalAboveUsd))
    return "threshold";
  const day = Math.round(((Number(dayUsd) || 0) + usd) * 1e9) / 1e9;
  if (caps?.dailyPreapproval && !(day <= caps.perDayUsd)) return "daily";
  return null;
}
