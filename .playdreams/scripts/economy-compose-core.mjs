// economy-compose-core — the pure, side-effect-free merge engine of the economy composer (W2-3):
// $param substitution, role binding, row dedup, tier-schedule EV-collapse, KB-field stripping, and
// feature normalization (alias -> canonical id, applicability filter, requires-closure, conflict
// detection, topological sort). economy-compose.mjs orchestrates these over a mutable context + does
// the IO/CLI; economy-compose-audit.mjs holds the audits + canonicalizer. Split for the 300-line cap.
import { benchValue } from "./economy-invariants.mjs";
import { appliesUnder, resolveGenre, resolveParams, resolveRoleDefault } from "./economy-kb.mjs";

// -- generic transforms -------------------------------------------------------------------------

export const deepClone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

// A single-key { "$param": "<name>" } sentinel.
const isParamRef = (n) =>
  n &&
  typeof n === "object" &&
  !Array.isArray(n) &&
  Object.keys(n).length === 1 &&
  typeof n.$param === "string";

// Recursively replace every { "$param": name } with params[name] (deep-cloned, verbatim: a bare
// number stays bare, an object/array is spliced in whole). An unknown param throws (never drop).
export function substituteParams(node, params) {
  if (isParamRef(node)) {
    if (!(node.$param in params)) throw new Error(`compose: unknown $param "${node.$param}"`);
    return deepClone(params[node.$param]);
  }
  if (Array.isArray(node)) return node.map((n) => substituteParams(n, params));
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = substituteParams(v, params);
    return out;
  }
  return node;
}

// Deep-merge src into a clone of target, src winning on leaf conflicts (objects recurse; arrays/
// scalars replace). The composer appends arrays explicitly where it wants union.
export function deepMerge(target, src) {
  const out = deepClone(target) ?? {};
  for (const [k, v] of Object.entries(src ?? {})) {
    const both =
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === "object" &&
      !Array.isArray(out[k]);
    out[k] = both ? deepMerge(out[k], v) : deepClone(v);
  }
  return out;
}

// KB-only tags that must never reach the emitted model (its schema is additionalProperties:false —
// a stray `role` fails validation). Stripped as the last compose step.
const KB_ONLY = new Set(["role", "fromRoleDefault", "ifRolePresent"]);
export function stripKbFields(node) {
  if (Array.isArray(node)) {
    for (const el of node) stripKbFields(el);
  } else if (node && typeof node === "object") {
    for (const k of Object.keys(node)) {
      if (KB_ONLY.has(k)) delete node[k];
      else stripKbFields(node[k]);
    }
  }
  return node;
}

// EV-collapse every { byTier:[e0,...] } schedule to its tier-0 entry (the day loop reads scalars; an emitted byTier would be dead — benchValue collapses the same).
export function collapseSchedules(node, report, path = "") {
  if (node && typeof node === "object" && !Array.isArray(node) && Array.isArray(node.byTier)) {
    report?.collapsed.push(path || "(amount)");
    return node.byTier.length ? node.byTier[0] : node;
  }
  if (Array.isArray(node)) return node.map((n, i) => collapseSchedules(n, report, `${path}[${i}]`));
  if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node))
      node[k] = collapseSchedules(v, report, path ? `${path}.${k}` : k);
  return node;
}

// -- feature normalization ----------------------------------------------------------------------

// alias -> canonical id, dedupe, applicability filter (drop features whose appliesWhen is unmet vs
// resolved.levelModel — a `skipped` line each, dragging in no requires), requires-closure, conflict
// detection (only among survivors, so a skipped rider never throws a phantom conflict — §1
// skip-before-conflict), topo sort (ties alphabetical → input-order-independent output).
export function normalizeFeatures(featureIds, kb, resolved = {}) {
  const features = kb?.features ?? {};
  const levelModel = resolved?.levelModel;
  const alias = {};
  for (const [id, f] of Object.entries(features)) {
    alias[id] = id;
    for (const a of f.aliases ?? []) if (!(a in alias)) alias[a] = id;
  }
  const unmatched = [];
  const requested = new Set();
  for (const raw of featureIds ?? []) {
    const id = alias[raw];
    if (id) requested.add(id);
    else unmatched.push(raw);
  }
  // Applicability filter — BEFORE requires-closure and conflict detection (load-bearing fail-closed).
  const skipped = [];
  const set = new Set();
  for (const id of requested) {
    if (appliesUnder(features[id], levelModel)) set.add(id);
    else
      skipped.push(
        `${id} (appliesWhen.levelModel=[${features[id].appliesWhen.levelModel.join(",")}], resolved=${levelModel ?? "undeclared"})`,
      );
  }
  const added = [];
  const queue = [...set];
  while (queue.length) {
    const id = queue.shift();
    for (const req of features[id]?.requires ?? [])
      if (features[req] && !set.has(req)) {
        set.add(req);
        added.push(req);
        queue.push(req);
      }
  }
  const conflicts = [];
  for (const id of set)
    for (const c of features[id]?.conflicts ?? [])
      if (set.has(c) && id < c) conflicts.push([id, c]);
  const ordered = [];
  const done = new Set();
  const remaining = new Set(set);
  while (remaining.size) {
    const ready = [...remaining]
      .filter((id) => (features[id]?.requires ?? []).every((r) => !set.has(r) || done.has(r)))
      .sort();
    const next = ready[0] ?? [...remaining].sort()[0]; // a cycle degrades to alphabetical
    ordered.push(next);
    done.add(next);
    remaining.delete(next);
  }
  return { ordered, added, unmatched, conflicts, skipped };
}

// -- role binding + row placement (mutates ctx.model; ctx = { model, roleTo, deferred, report,
// archetype, mode ("compose"|"apply") }) --------------------------------------------------------

// Resolve a role to a concrete currency id, instantiating the archetype roleDefault ONCE if absent
// (bind-at-compose). Undefined when no default exists — hyper-casual/idle omit hard-primary.
function ensureRole(ctx, role, genreId, kb) {
  if (ctx.roleTo[role]) return ctx.roleTo[role];
  const def = resolveRoleDefault({ role, genreId, kb, archetype: ctx.archetype });
  if (!def) return undefined;
  const cur = deepClone(def);
  delete cur.role;
  ctx.model.currencies.push(cur);
  ctx.roleTo[role] = cur.id;
  ctx.report.added.push(`currency ${cur.id} (role ${role})`);
  return cur.id;
}

// Bind an @-reference to the currency holding that role; a plain id passes through.
function bindRef(ctx, ref, genreId, kb) {
  if (typeof ref !== "string" || ref[0] !== "@") return ref;
  if (ref === "@soft") return ctx.roleTo["soft-primary"] ?? ref;
  if (ref === "@hard") return ensureRole(ctx, "hard-primary", genreId, kb) ?? ref;
  const m = ref.match(/^@self:(.+)$/);
  return m ? (ctx.roleTo[m[1]] ?? ref) : ref;
}

const evOf = (row) => (benchValue(row.amount) ?? 0) * (row.probability ?? 1);

// A concrete currency row (pass-points / roleDefault clone); dedupes by role (start = max), an id clash on a new role -> suggestion (apply) or schema catch.
function addCurrency(ctx, c) {
  const role = c.role;
  if (role && ctx.roleTo[role]) {
    if (ctx.mode === "apply")
      return void ctx.suggestions.push(
        `currency for role ${role} already present (${ctx.roleTo[role]})`,
      );
    const ex = ctx.model.currencies.find((x) => x.id === ctx.roleTo[role]);
    ex.start = Math.max(ex.start ?? 0, c.start ?? 0);
    return;
  }
  if (ctx.model.currencies.some((x) => x.id === c.id))
    return void ctx.suggestions.push(`currency id ${c.id} collides with an existing currency`);
  const cur = deepClone(c);
  delete cur.role;
  delete cur.fromRoleDefault;
  ctx.model.currencies.push(cur);
  if (role) ctx.roleTo[role] = cur.id;
  ctx.report.added.push(`currency ${cur.id}`);
}

// Bind + place a faucet/drain row. Same role from two sources -> ONE row, amount = max(EV) (never sum); a different role with a colliding id -> suffix.
function placeRow(ctx, table, row, genreId, kb, featureId) {
  const r = deepClone(row);
  delete r.ifRolePresent;
  r.currency = bindRef(ctx, r.currency, genreId, kb);
  for (const g of r.grants ?? []) g.currency = bindRef(ctx, g.currency, genreId, kb);
  const arr = ctx.model[table];
  if (r.role) {
    const ex = arr.find((x) => x.role === r.role);
    if (ex) {
      if (ctx.mode === "apply")
        return void ctx.suggestions.push(
          `${table}: role ${r.role} already present (${ex.id}) — review, not auto-merged`,
        );
      if (evOf(r) > evOf(ex)) ex.amount = r.amount;
      ctx.report.merged.push(`${table} ${ex.id} <- ${r.id} (role ${r.role}, amount=max EV)`);
      return;
    }
  }
  if (arr.some((x) => x.id === r.id)) {
    if (ctx.mode === "apply")
      return void ctx.suggestions.push(`${table}: id ${r.id} collides with an existing row`);
    r.id = `${featureId}-${r.id}`;
  }
  arr.push(r);
  ctx.report.added.push(`${table} ${r.id}`);
}

function placeGacha(ctx, g, genreId, kb) {
  const gg = deepClone(g);
  delete gg.role;
  if (gg.price) gg.price.currency = bindRef(ctx, gg.price.currency, genreId, kb);
  const bindGrants = (list) => {
    for (const o of list ?? [])
      for (const gr of o.grants ?? []) gr.currency = bindRef(ctx, gr.currency, genreId, kb);
  };
  bindGrants(gg.outcomes);
  for (const tbl of gg.tablesByTier ?? []) bindGrants(tbl);
  ctx.model.gacha ??= [];
  if (ctx.model.gacha.some((x) => x.id === gg.id))
    return void ctx.suggestions.push(`gacha id ${gg.id} collides`);
  ctx.model.gacha.push(gg);
  ctx.report.added.push(`gacha ${gg.id}`);
}

function applyMonetization(ctx, mon, genreId, kb) {
  ctx.model.monetization ??= {};
  for (const [k, v] of Object.entries(mon)) {
    if (k === "iapCatalog") {
      ctx.model.monetization.iapCatalog ??= [];
      for (const pack of v) {
        const p = deepClone(pack);
        for (const g of p.grants ?? []) g.currency = bindRef(ctx, g.currency, genreId, kb);
        if (ctx.model.monetization.iapCatalog.some((x) => x.id === p.id)) {
          ctx.suggestions.push(`pack ${p.id} collides with an existing pack`);
          continue;
        }
        ctx.model.monetization.iapCatalog.push(p);
        ctx.report.added.push(`pack ${p.id}`);
      }
    } else if (k === "ads") {
      ctx.model.monetization.ads = deepMerge(ctx.model.monetization.ads ?? {}, v);
    } else {
      ctx.model.monetization[k] = deepMerge(ctx.model.monetization[k] ?? {}, v);
    }
  }
}

// patches edit base-owned entities: applied on fresh compose, downgraded to suggestions on apply
// (Civi's hand-tuning is untouchable). Only `segments` (iap wiring) is a real target; else deep-merge.
function applyPatches(ctx, patches) {
  for (const [target, value] of Object.entries(patches)) {
    if (ctx.mode === "apply") {
      ctx.suggestions.push(`patch ${target}: apply is additive-only — apply this edit by hand`);
      continue;
    }
    if (target === "segments") {
      for (const [sid, iap] of Object.entries(value)) {
        const seg = (ctx.model.segments ?? []).find((s) => s.id === sid);
        if (seg) seg.iap = deepClone(iap);
        else ctx.suggestions.push(`patch segment ${sid} not found`);
      }
    } else {
      ctx.model[target] = deepMerge(ctx.model[target] ?? {}, value);
    }
  }
}

// Run one feature's delta into ctx: resolve params, substitute $param, then currencies -> needsRoles
// -> faucets/drains (deferring ifRolePresent) -> gacha -> monetization -> patches (own currency binds first).
export function processFeature(ctx, featureId, genreId, kb) {
  const feature = kb.features?.[featureId];
  if (!feature) return void ctx.report.unmatched.push(featureId);
  const params = resolveParams({ featureId, genreId, kb });
  const adds = substituteParams(deepClone(feature.adds ?? {}), params);
  const patches = substituteParams(deepClone(feature.patches ?? {}), params);
  for (const c of adds.currencies ?? []) {
    if (c.fromRoleDefault) ensureRole(ctx, c.role, genreId, kb);
    else addCurrency(ctx, c);
  }
  for (const role of feature.needsRoles ?? []) ensureRole(ctx, role, genreId, kb);
  for (const table of ["faucets", "drains"])
    for (const row of adds[table] ?? []) {
      if (row.ifRolePresent && !ctx.roleTo[row.ifRolePresent])
        ctx.deferred.push({ table, row, featureId });
      else placeRow(ctx, table, row, genreId, kb, featureId);
    }
  for (const g of adds.gacha ?? []) placeGacha(ctx, g, genreId, kb);
  if (adds.monetization) applyMonetization(ctx, adds.monetization, genreId, kb);
  if (patches && Object.keys(patches).length) applyPatches(ctx, patches);
}

// After every feature: re-check deferred ifRolePresent rows (boosters' premium variant needs iap-shop's hard-primary). Present now -> place; still absent -> drop.
export function flushDeferred(ctx, genreId, kb) {
  for (const d of ctx.deferred) {
    if (ctx.roleTo[d.row.ifRolePresent]) placeRow(ctx, d.table, d.row, genreId, kb, d.featureId);
    else ctx.report.skipped.push(`${d.table} ${d.row.id} (role ${d.row.ifRolePresent} absent)`);
  }
}

export { resolveGenre };
