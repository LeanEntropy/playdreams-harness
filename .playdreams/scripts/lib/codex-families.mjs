// codex-families — THE FAMILY RULE for Codex reviewers, the price bands and a SemVer compare. Pure.
// Every Codex model is approved for review, including ones not released yet (owner, 2026-12-13).
// Its CAPABILITY tier is its family's: the LAST `-` segment of its id (`gpt-7-sol-mini` is family
// `mini`, unknown: a variant suffix the owner has not named is never assumed to be its parent's
// tier). These are family TOKENS, not model ids. COST is a separate scale (low < standard < high).
// lib/codex-models.mjs re-exports everything here; the policy may extend families but never loosen
// a built-in guard (mergeFamilies).
import * as router from "../model-router.mjs";

export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const idOk = (m) => typeof m === "string" && MODEL_ID.test(m);
export const COST_CLASSES = ["low", "standard", "high"];
export const FAMILY_TOKEN = /^[a-z][a-z0-9]{0,31}$/;
const tierOk = (t) => typeof t === "string" && Object.hasOwn(router.TIER_RANK ?? {}, t);

// The Codex reasoning-effort scale, weakest first. `ultra` and `persistent` sit above `max` (the
// catalog lists both for some models). A family's [minEffort, maxEffort] window refuses anything
// outside it, and anything not on this scale, before a review spends (codex-resolve.mjs).
export const EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];
const effortOk = (e) => EFFORTS.includes(e);

// Capability (owner, 2026-12-13): sol = opus, terra = sonnet, astra = fable. Default cost classes
// from list prices per 1M input/output tokens checked 2026-12-13: Terra 6.1 $1/$5 (OpenAI launch
// post) -> low; Sol 6.2 $2/$10 (eesel.ai, compareaibots) -> standard; Astra 6.3 $8/$40 (OpenAI model
// page) -> high. A model's row in the policy `pricing` table overrides its family default. Effort
// windows (per model, checked 2026-12-13): Astra accepts `low`-`max`
// and is capped at `high` here (above it costs several times what its class assumes); Sol rejects
// `none`. Astra needs codex 0.177.1 or later.
export const DEFAULT_FAMILIES = Object.freeze({
  sol: Object.freeze({ tier: "opus", costClass: "standard", minEffort: "minimal" }),
  terra: Object.freeze({ tier: "sonnet", costClass: "low" }),
  astra: Object.freeze({
    tier: "fable",
    costClass: "high",
    minEffort: "low",
    maxEffort: "high",
    minCli: "0.177.1",
  }),
});
// An unknown family is approved and fails safe for the floor in BOTH directions (owner,
// 2026-12-13): as a reviewer it is sonnet (weak), as an author its work needs an opus reviewer.
export const UNKNOWN_FAMILY = Object.freeze({
  tier: "sonnet",
  authorTier: "opus",
  costClass: "standard",
});
// Every model is approved, so the default ceiling refuses nothing. Only an owner-stamped project
// ceiling (`models ceiling`) binds; the policy's own `costCeiling` field is legacy (older clients).
export const DEFAULT_COST_CEILING = "high";

// ── SemVer ──────────────────────────────────────────────────────────────────────────────────────
const SEMVER = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;
/** { nums:[maj,min,patch], pre:string[] } from the first x.y.z in `v`; null when there is none. */
export function parseVersion(v) {
  const m = typeof v === "string" ? v.match(SEMVER) : null;
  if (!m) return null;
  return { nums: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split(".") : [] };
}
function cmpPre(a, b) {
  if (!a.length || !b.length) return b.length - a.length; // a release sorts above its prerelease
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined || b[i] === undefined) return a[i] === undefined ? -1 : 1;
    const [na, nb] = [/^\d+$/.test(a[i]), /^\d+$/.test(b[i])];
    if (na && nb && Number(a[i]) !== Number(b[i])) return Number(a[i]) - Number(b[i]);
    if (na !== nb) return na ? -1 : 1;
    if (!na && a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}
/** SemVer order: -1, 0, 1. null when either side is unparseable. */
export function compareVersions(x, y) {
  const [a, b] = [parseVersion(x), parseVersion(y)];
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] < b.nums[i] ? -1 : 1;
  return Math.sign(cmpPre(a.pre, b.pre));
}
/** `v` is below `min`. An unparseable side counts as below: it fails closed. */
export const versionBelow = (v, min) => (compareVersions(v, min) ?? -1) < 0;
/** The higher of two versions (either may be null/unparseable; a parseable one wins). */
export function maxVersion(a, b) {
  if (!parseVersion(a)) return parseVersion(b) ? b : null;
  if (!parseVersion(b)) return a;
  return compareVersions(a, b) < 0 ? b : a;
}

// ── families ────────────────────────────────────────────────────────────────────────────────────
const rank = (e) => EFFORTS.indexOf(e);
const capOf = (a, b) => (a && b ? EFFORTS[Math.min(rank(a), rank(b))] : (a ?? b ?? null));
const floorOf = (a, b) => (a && b ? EFFORTS[Math.max(rank(a), rank(b))] : (a ?? b ?? null));

/**
 * One policy family entry merged over `base` (the built-in entry, or null for a new family), field
 * by field: a missing or invalid field keeps the base value; `maxEffort` only TIGHTENS (the lower
 * cap), `minEffort` and `minCli` only RAISE. A new family needs a router tier; null otherwise.
 */
function mergeFamily(base, e) {
  const p = e && typeof e === "object" ? e : {};
  const tier = tierOk(p.tier) ? p.tier : base?.tier;
  if (!tier) return null;
  const out = {
    tier,
    costClass: COST_CLASSES.includes(p.costClass) ? p.costClass : (base?.costClass ?? "standard"),
  };
  const minEffort = floorOf(base?.minEffort, effortOk(p.minEffort) ? p.minEffort : null);
  const maxEffort = capOf(base?.maxEffort, effortOk(p.maxEffort) ? p.maxEffort : null);
  const minCli = maxVersion(base?.minCli ?? null, p.minCli ?? null);
  if (minEffort) out.minEffort = minEffort;
  if (maxEffort) out.maxEffort = maxEffort;
  if (minCli) out.minCli = minCli;
  return out;
}

/** The built-in families with the policy's `families` merged in (bad tokens and entries dropped). */
export function mergeFamilies(policyFamilies) {
  const out = {};
  for (const [f, e] of Object.entries(DEFAULT_FAMILIES)) out[f] = { ...e };
  const src = policyFamilies && typeof policyFamilies === "object" ? policyFamilies : {};
  for (const [f, e] of Object.entries(src)) {
    if (!FAMILY_TOKEN.test(f)) continue;
    const merged = mergeFamily(Object.hasOwn(out, f) ? out[f] : null, e);
    if (merged) out[f] = merged;
  }
  return out;
}

/**
 * The family rule for one model id: { model, family, known, tier, authorTier, costClass,
 * minEffort, maxEffort, minCli }; null when `model` is not a model id. `tier` is what it may REVIEW;
 * `authorTier` is the AUTHORED-BY tier of its own work (= tier when known, opus when not).
 */
export function familyTierOf(model, families = DEFAULT_FAMILIES) {
  if (!idOk(model)) return null;
  const family = model.split("-").pop();
  const hit = families && Object.hasOwn(families, family) ? families[family] : null;
  return {
    model,
    family,
    known: Boolean(hit),
    tier: hit ? hit.tier : UNKNOWN_FAMILY.tier,
    authorTier: hit ? hit.tier : UNKNOWN_FAMILY.authorTier,
    costClass: hit ? hit.costClass : UNKNOWN_FAMILY.costClass,
    minEffort: hit?.minEffort ?? null,
    maxEffort: hit?.maxEffort ?? null,
    minCli: hit?.minCli ?? null,
  };
}

/** The one-line notice for a model whose family is unknown. */
export const unknownFamilyNotice = (f) =>
  `${f.model}: no known family ("${f.family}"), so it reviews as ${f.tier} and its own work is reviewed as ${f.authorTier} (the conservative defaults). The owner adds the family in tool-compat.json models.codex.families, both copies.`;

// ── prices ──────────────────────────────────────────────────────────────────────────────────────
// Cost-class bands on output price per 1M tokens, anchored on Claude list prices checked
// 2026-12-13: Sonnet $10 and Opus $20 bound `standard`; Fable $40 is `high`; below Sonnet is `low`.
const priceOk = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** The cost class of one price row { inputPerMTok, outputPerMTok }. null on a non-number. */
export function costClassOfPrice(p) {
  const out = p?.outputPerMTok;
  if (!priceOk(out)) return null;
  if (out > 20) return "high";
  return out >= 10 ? "standard" : "low";
}

/** The owner's per-model price table, row by row: { asOf, models }. */
export function cleanPricing(p) {
  const out = { asOf: typeof p?.asOf === "string" ? p.asOf : null, models: {} };
  const rows = p?.models && typeof p.models === "object" ? p.models : {};
  for (const [m, r] of Object.entries(rows)) {
    if (!idOk(m) || !priceOk(r?.inputPerMTok) || !priceOk(r?.outputPerMTok)) continue;
    out.models[m] = {
      inputPerMTok: r.inputPerMTok,
      outputPerMTok: r.outputPerMTok,
      source: typeof r.source === "string" ? r.source : null,
    };
  }
  return out;
}
