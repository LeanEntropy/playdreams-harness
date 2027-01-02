// Settings and approved requests share one costLedger writer, writeCostLedger. The first budget
// enables paid generation. Later raises loosen limits or reduce approval checks. Both decisions
// follow spend-limits.mjs, the reader every paid path uses.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  configModelLimit,
  MODEL_BUDGET_KEY,
  MODEL_BUDGET_MAX,
  modelBlock,
  modelIdsOf,
  modelLimitKey,
  modelOfKey,
} from "./model-budget.mjs";
import { budgetSet, DEFAULT_LIMITS, LIMIT_MAX, preapproves } from "./spend-limits.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

export const CONFIG_REL = ".playdreams/config.json";
/** costLedger key -> { capKey, label, max, canOff }. Run and day caps can never be turned off. */
export const BUDGET_FIELDS = Object.freeze({
  requireApprovalAboveUsd: {
    capKey: "approvalAboveUsd",
    label: "Ask before a job above",
    max: LIMIT_MAX.approvalAboveUsd,
    canOff: true,
  },
  perRunUsd: { capKey: "perRunUsd", label: "Per run", max: LIMIT_MAX.perRunUsd, canOff: false },
  perDayUsd: { capKey: "perDayUsd", label: "Per day", max: LIMIT_MAX.perDayUsd, canOff: false },
  monthlyBudgetUsd: {
    capKey: "perMonthUsd",
    label: "Per month",
    max: LIMIT_MAX.perMonthUsd,
    canOff: true,
  },
});
export const BUDGET_KEYS = Object.freeze(Object.keys(BUDGET_FIELDS));

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const usd = (v) => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const defaultOf = (key) => DEFAULT_LIMITS[BUDGET_FIELDS[key].capKey];

/** The limit a costLedger block sets for `key`, before env: a number, or Infinity when off. */
export function configLimit(key, ledger) {
  const model = modelOfKey(key);
  if (model) return configModelLimit(ledger, model);
  const f = BUDGET_FIELDS[key];
  if (!ledger || typeof ledger !== "object" || !Object.hasOwn(ledger, key)) return defaultOf(key);
  const v = usd(ledger[key]);
  if (v !== undefined) return v;
  return f.canOff ? Number.POSITIVE_INFINITY : defaultOf(key);
}

/** Keys that enable or loosen spend (both arguments are costLedger blocks or undefined). */
export function raisedKeys(prev, next) {
  const firstBudget = !budgetSet(prev) && budgetSet(next);
  // Every model either block names: a raised entry, and a removed one that falls back to the default.
  const models = modelIdsOf(prev, next).map(modelLimitKey);
  const raised = [...BUDGET_KEYS, ...models].filter((k) =>
    firstBudget ? rawOf(next, k).present : configLimit(k, next) > configLimit(k, prev),
  );
  // Even an empty map enables spend on a file write, with no flat model key to report.
  if (firstBudget && !models.length && Object.hasOwn(next, MODEL_BUDGET_KEY))
    raised.push(MODEL_BUDGET_KEY);
  // The EFFECTIVE policy too (sol review #2): setting perDayUsd turns the daily cap into the owner's
  // pre-approval and drops the default threshold, so it loosens even when the number goes down.
  const add = (k) => raised.includes(k) || raised.push(k);
  if (preapproves(next) && !preapproves(prev)) add("perDayUsd");
  if (effectiveThreshold(next) > effectiveThreshold(prev)) add("requireApprovalAboveUsd");
  return raised;
}

/** The approval threshold a costLedger block puts in effect (Infinity when none asks). */
const effectiveThreshold = (ledger) =>
  preapproves(ledger) && !Object.hasOwn(ledger ?? {}, "requireApprovalAboveUsd")
    ? Number.POSITIVE_INFINITY
    : configLimit("requireApprovalAboveUsd", ledger);

/** A raise big enough to need a second "yes": turning a limit off, doubling it, or +$100. */
export function isBigRaise(from, to) {
  if (!(to > from)) return false;
  return to === Number.POSITIVE_INFINITY || to > from * 2 || to - from > 100;
}

/** { text, cfg, ledger } of the project config ({} when absent or unreadable). */
export function readConfig(repoRoot) {
  let text = null;
  try {
    text = readFileSync(join(repoRoot, CONFIG_REL), "utf8");
    const cfg = JSON.parse(text);
    const ledger = cfg?.costLedger && typeof cfg.costLedger === "object" ? cfg.costLedger : {};
    return { text, cfg, ledger };
  } catch {
    return { text, cfg: null, ledger: {} };
  }
}

/**
 * Validated changes: { key: number | null }, rounded to cents. Throws 400 on an unknown key, a
 * negative, a non-number, a value over the field's max, or null for a limit that cannot be off.
 */
export function validateChanges(changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes))
    throw fail(400, "BAD_CHANGES", "changes must be an object of costLedger keys");
  const out = {};
  for (const [k, v] of Object.entries(changes)) {
    // A model's monthly cap (perModelMonthlyUsd.<id>): never off, at most MODEL_BUDGET_MAX.
    const f = modelOfKey(k) ? { max: MODEL_BUDGET_MAX, canOff: false } : BUDGET_FIELDS[k];
    if (!f)
      throw fail(
        400,
        "UNKNOWN_LIMIT",
        `unknown limit "${k}": ${BUDGET_KEYS.join(", ")} or ${MODEL_BUDGET_KEY}.<model id>`,
      );
    if (v === null) {
      if (!f.canOff) throw fail(400, "CANNOT_TURN_OFF", `${k} cannot be turned off`);
      out[k] = null;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
      throw fail(400, "BAD_VALUE", `${k} must be a non-negative number of dollars or null (off)`);
    if (v > f.max) throw fail(400, "TOO_HIGH", `${k} may be at most $${f.max}`);
    out[k] = Math.round(v * 100) / 100;
  }
  if (!Object.keys(out).length) throw fail(400, "NO_CHANGES", "no limit to change");
  return out;
}

/** The raw costLedger value for `key`: { present, value } (value null = off). */
export function rawOf(ledger, key) {
  const model = modelOfKey(key);
  const block = model ? modelBlock(ledger) : (ledger ?? {});
  const k = model ?? key;
  return Object.hasOwn(block, k)
    ? { present: true, value: block[k] ?? null }
    : { present: false, value: null };
}
/** `ledger` with `key` set to `value` (a model key writes into the per-model block). */
function withValue(ledger, key, value) {
  const model = modelOfKey(key);
  if (!model) return { ...ledger, [key]: value };
  return { ...ledger, [MODEL_BUDGET_KEY]: { ...modelBlock(ledger), [model]: value } };
}
/** The costLedger block after validated `changes` (flat keys) are applied. */
export const withChanges = (ledger, changes) =>
  Object.entries(changes).reduce((l, [k, v]) => withValue(l, k, v), { ...(ledger ?? {}) });
const sameRaw = (a, b) => a.present === b.present && (!a.present || a.value === b.value);

export const LOCK_STALE_MS = 30_000;
/**
 * The ONE interprocess lock for every costLedger read-modify-write (a Settings save, a request's
 * apply, a terminal apply), so no writer can erase another's change between its read and its write.
 * An exclusive lock directory in the studio store; one left by a dead process is broken after 30 s.
 */
export function withBudgetLock(repoRoot, fn) {
  const dir = storeRoot(repoRoot);
  const lock = join(dir, "budget.lock");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true });
      } catch {}
      if (i > 400) throw fail(409, "BUSY", "another budget change is in progress: try again");
      const until = Date.now() + 10;
      while (Date.now() < until) {}
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Write ONLY costLedger (the caller holds withBudgetLock): every other key, its order and the file's
 * indent and trailing newline are kept. `expect` ({ key: rawOf }) refuses 409 STALE when the file moved since the caller read it.
 * Atomic (temp file + rename). Returns { before, after } costLedger blocks.
 */
export function writeCostLedger(repoRoot, changes, { expect } = {}) {
  const valid = validateChanges(changes);
  const { text, cfg, ledger } = readConfig(repoRoot);
  if (text !== null && cfg === null)
    throw fail(409, "BAD_CONFIG", `${CONFIG_REL} does not parse: fix it by hand first`);
  for (const [k, want] of Object.entries(expect ?? {}))
    if (!sameRaw(rawOf(ledger, k), want))
      throw fail(409, "STALE", `${k} changed since this was asked: ask again`);
  const before = { ...ledger };
  const after = withChanges(ledger, valid);
  const next = { ...(cfg ?? {}), costLedger: after };
  const indent = /\n([ \t]+)"/.exec(text ?? "")?.[1] ?? "  ";
  const eol = (text ?? "\n").includes("\r\n") ? "\r\n" : "\n";
  let body = JSON.stringify(next, null, indent);
  if (eol === "\r\n") body = body.replace(/\n/g, "\r\n");
  const file = join(repoRoot, CONFIG_REL);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text === null || /\r?\n$/.test(text) ? `${body}${eol}` : body);
  renameSync(tmp, file);
  return { before, after };
}

/** Spend counted against the caps (charged + unresolved reserved) since the start of day / month. */
export function spendToDate(repoRoot, now = new Date()) {
  const iso = now.toISOString();
  let events = [];
  try {
    events = readEvents(storeRoot(repoRoot), { since: `${iso.slice(0, 7)}-01T00:00:00.000Z` });
  } catch {}
  const total = (rows) => replayLedger(rows).totalAgainstCap ?? 0;
  const day = `${iso.slice(0, 10)}T00:00:00.000Z`;
  return {
    dayUsd: total(events.filter((e) => String(e.t ?? "") >= day)),
    monthUsd: total(events),
  };
}

// The Settings view of each limit (value in effect + its source) lives in budget-describe.mjs.
export { describeLimits, describeModelBudgets } from "./budget-describe.mjs";
