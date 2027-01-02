// What the Settings page, studio_settings_get and `budget.mjs show` say about each spend limit:
// the value in effect and WHERE it comes from (split out of budget-settings.mjs, which re-exports
// both). source: "env" when the owner's own .env sets it (envOverride: true, both directions, it
// wins; the page shows that row read-only, "set in .env") or when the process env tightens it
// (envOverride: false); "config" when costLedger sets it; else "default". spend-limits.mjs has the
// precedence.
import { BUDGET_FIELDS, BUDGET_KEYS, configLimit, rawOf, readConfig } from "./budget-settings.mjs";
import { retiredReason } from "./image-model-profiles.mjs";
import {
  configModelLimit,
  DEFAULT_MODEL_MONTHLY_USD,
  MODEL_BUDGET_ENV,
  MODEL_BUDGET_MAX,
  modelCapOf,
  modelIdsOf,
  modelLimitKey,
  spendByModel,
} from "./model-budget.mjs";
import { DEFAULT_LIMITS, LIMIT_KEYS, ownerSpend, spendCaps } from "./spend-limits.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { retiredModel } from "./video-providers/retired-models.mjs";

const shown = (n) => (n === Number.POSITIVE_INFINITY ? null : n);
const sourceOf = ({ owned, effective, configured, present }) =>
  owned || effective < configured ? "env" : present ? "config" : "default";

/**
 * One row per limit: { key, label, max, canOff, config: rawOf, default, configured (number|null),
 * effective (number|null = off), source, envVar, envOverride, envFile, warning }.
 * `opts.owner` injects the owner's .env answer (tests).
 */
export function describeLimits(repoRoot, env = {}, opts = {}) {
  const { ledger } = readConfig(repoRoot);
  const own = ownerSpend(repoRoot, opts.owner);
  const caps = spendCaps(repoRoot, env, { owner: opts.owner });
  return BUDGET_KEYS.map((key) => {
    const f = BUDGET_FIELDS[key];
    const envVar = LIMIT_KEYS[f.capKey][1];
    const configured = configLimit(key, ledger);
    const effective = caps[f.capKey] ?? Number.POSITIVE_INFINITY;
    const raw = rawOf(ledger, key);
    const owned = Boolean(own.keys[envVar]);
    const present = raw.present && raw.value !== undefined;
    return {
      key,
      label: f.label,
      max: f.max,
      canOff: f.canOff,
      envVar,
      config: raw,
      default: DEFAULT_LIMITS[f.capKey],
      configured: shown(configured),
      effective: shown(effective),
      source: sourceOf({ owned, effective, configured, present }),
      envOverride: owned,
      envFile: own.keys[envVar]?.file ?? null,
      warning: own.warnings.find((w) => w.startsWith(`${envVar} `)) ?? null,
    };
  });
}

/**
 * One row per model's monthly cap: every `models` entry ({ id, kind, label }: the catalogue) plus
 * any other model the config names. { key, model, kind, label, max, config: rawOf, default,
 * configured, effective, source, envVar, envOverride, spentUsd } — spentUsd is this month's spend.
 */
export function describeModelBudgets(repoRoot, env = {}, models = [], now = new Date(), opts = {}) {
  const { ledger } = readConfig(repoRoot);
  const owned = ownerSpend(repoRoot, opts.owner).modelUsd !== undefined;
  const caps = spendCaps(repoRoot, env, { owner: opts.owner }).perModelMonthUsd;
  let events = [];
  try {
    events = readEvents(storeRoot(repoRoot), {
      since: `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`,
    });
  } catch {}
  const spent = spendByModel(events);
  const known = new Set(models.map((m) => m.id));
  const extra = modelIdsOf(ledger)
    .filter((id) => !known.has(id))
    .map((id) => ({
      id,
      kind: "other",
      label: retiredModel(id) || retiredReason(id) ? `${id} (no longer offered)` : id,
    }));
  return [...models, ...extra].map((m) => {
    const key = modelLimitKey(m.id);
    const raw = rawOf(ledger, key);
    const configured = configModelLimit(ledger, m.id);
    const effective = modelCapOf(caps, m.id);
    return {
      key,
      model: m.id,
      kind: m.kind,
      label: m.label ?? m.id,
      max: MODEL_BUDGET_MAX,
      config: raw,
      default: DEFAULT_MODEL_MONTHLY_USD,
      configured,
      effective,
      source: sourceOf({
        ...{ owned, effective, configured },
        // Not the default either: the lower cap of the model it replaced (configModelLimit).
        present: raw.present || configured !== DEFAULT_MODEL_MONTHLY_USD,
      }),
      envVar: MODEL_BUDGET_ENV,
      envOverride: owned,
      spentUsd: Math.round((spent[m.id] ?? 0) * 1e6) / 1e6,
    };
  });
}
