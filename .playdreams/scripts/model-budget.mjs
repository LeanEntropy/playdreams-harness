// Per-model monthly budgets: every catalogue model (image and video) has its own monthly cap, kept in
// the project config as `costLedger.perModelMonthlyUsd` = { "<model id>": usd }. A model with no
// entry has the default, $3, so a fresh project never starts with an empty budget. The rules are
// the other limits' rules (spend-limits.mjs, budget-settings.mjs): the process env may only TIGHTEN
// (JEN_MODEL_MONTHLY_BUDGET_USD lowers every model's cap) while the same key in the owner's own .env
// sets every model's cap both ways (it wins), an agent may lower a cap but never
// raise one (hooks/budget-guard.mjs), a raise goes through a budget request, and every change is
// written under the one costLedger lock and audited. In the flat "changes" vocabulary the Settings
// page, budget requests and the audit log speak, one model's cap is the key
// `perModelMonthlyUsd.<model id>`. Pure: no catalogue import, so the hook can load it cheaply.
export const MODEL_BUDGET_KEY = "perModelMonthlyUsd";
export const DEFAULT_MODEL_MONTHLY_USD = 3;
export const MODEL_BUDGET_MAX = 1000;
export const MODEL_BUDGET_ENV = "JEN_MODEL_MONTHLY_BUDGET_USD";
// Catalogue ids are like "gpt-image-2.5-flare" or "blackforestlabs/flux-2/dev/text-to-image".
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;
const PREFIX = `${MODEL_BUDGET_KEY}.`;

const usd = (v) => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** The flat key for one model's cap: `perModelMonthlyUsd.<id>`. */
export const modelLimitKey = (id) => `${PREFIX}${id}`;
/** The model id a flat key names, or null when it is not a per-model key. */
export function modelOfKey(key) {
  if (typeof key !== "string" || !key.startsWith(PREFIX)) return null;
  const id = key.slice(PREFIX.length);
  return MODEL_ID_RE.test(id) ? id : null;
}

/** The costLedger's per-model block, or {} when absent or not an object. */
export function modelBlock(ledger) {
  const b = ledger?.[MODEL_BUDGET_KEY];
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}

// A model that took the place of a retired one is held to that one's cap too until it has its own.
const TOOK_OVER_FROM = new Map([["gemini-omni-1.2-flash", "veo-3.1-fast-generate-preview"]]);

/**
 * One model's cap as the config sets it, before env: a valid entry, else the $3 default, or less
 * when the model it replaced has a lower cap.
 */
export function configModelLimit(ledger, id) {
  const b = modelBlock(ledger);
  const own = (m) => (Object.hasOwn(b, m) ? usd(b[m]) : undefined);
  return (
    own(id) ??
    Math.min(DEFAULT_MODEL_MONTHLY_USD, own(TOOK_OVER_FROM.get(id)) ?? DEFAULT_MODEL_MONTHLY_USD)
  );
}

/** Every model id the blocks name, so an entry removed (back to the default) is compared too. */
export const modelIdsOf = (...ledgers) =>
  [...new Set(ledgers.flatMap((l) => Object.keys(modelBlock(l))))].filter((id) =>
    MODEL_ID_RE.test(id),
  );

/**
 * { defaultUsd, byModel } with the env applied: the lower of config and env wins, per model. An
 * `ownerUsd` (the owner's .env, spend-limits.mjs ownerSpend) sets every model's cap, both ways.
 */
export function modelCaps(ledger, env = {}, ownerUsd = undefined) {
  const e = usd(env?.[MODEL_BUDGET_ENV]);
  const tight = (v) => (ownerUsd !== undefined ? ownerUsd : e === undefined ? v : Math.min(v, e));
  const byModel = {};
  // Named only when the retired model's cap is in the config; else the default says it all.
  const heirs = [...TOOK_OVER_FROM.keys()].filter((id) =>
    Object.hasOwn(modelBlock(ledger), TOOK_OVER_FROM.get(id)),
  );
  for (const id of [...modelIdsOf(ledger), ...heirs])
    byModel[id] = tight(configModelLimit(ledger, id));
  return { defaultUsd: tight(DEFAULT_MODEL_MONTHLY_USD), byModel };
}
export const modelCapOf = (caps, id) => caps?.byModel?.[id] ?? caps?.defaultUsd;

/** The per-item model ids of a job: one id for every item, or a list as long as the job. */
export function itemModelsOf(models, count) {
  if (typeof models === "string" && models) return Array(count).fill(models);
  if (
    Array.isArray(models) &&
    models.length === count &&
    models.every((m) => typeof m === "string" && m)
  )
    return [...models];
  return null;
}

/**
 * Each item's share of the job's worst case: in proportion to the per-item prices when every one
 * is known (a mixed batch), else even. The shares always sum to `total`.
 */
export function itemShares(count, itemUsd, total) {
  const raw = Array.isArray(itemUsd) && itemUsd.length === count ? itemUsd.map(usd) : [];
  const sum = raw.length && raw.every((v) => v !== undefined) ? raw.reduce((a, b) => a + b, 0) : 0;
  return Array.from({ length: count }, (_, i) =>
    sum > 0 ? (total * raw[i]) / sum : total / count,
  );
}

/** One share per item in a reserved ledger event. */
export function reservationShares(event) {
  return itemShares(event.items?.length ?? 0, event.itemUsd, event.usd);
}

/** { model: usd } over parallel lists. */
export function sumByModel(models, shares) {
  const out = {};
  models.forEach((m, i) => {
    out[m] = (out[m] ?? 0) + (shares[i] ?? 0);
  });
  return out;
}

/**
 * Spend per model against its cap (charged + still-unresolved reserved or unknown), replayed from
 * ledger events the way replayLedger counts the totals. Only reservations that name their items'
 * models count: older ones predate this and are attributed to no model.
 */
export function spendByModel(events) {
  const items = new Map();
  const out = {};
  const add = (m, v) => {
    out[m] = (out[m] ?? 0) + v;
  };
  for (const e of events ?? []) {
    if (e.kind === "reserved") {
      if (!Array.isArray(e.models)) continue;
      const shares = reservationShares(e);
      for (const [i, id] of (e.items ?? []).entries())
        items.set(`${e.op}/${id}`, { model: e.models[i], share: shares[i], resolved: false });
      continue;
    }
    if (e.kind !== "charged" && e.kind !== "released" && e.kind !== "adjusted") continue;
    const rec = items.get(`${e.op}/${e.item}`);
    if (!rec) continue;
    if (e.kind !== "released") add(rec.model, e.usd ?? 0);
    rec.resolved = true;
  }
  for (const r of items.values()) if (!r.resolved && r.model) add(r.model, r.share);
  return out;
}
