// codex-models — the external Codex reviewer's model data, kept as three separate things:
//   accepted selection  .playdreams/var/state/codex-models.json — what RUNS. Changed only by
//                       `models accept` (from: "user") or the one-time migration (from: "migration").
//   recommended         the policy's per-role target. It feeds a banner offer and never runs by itself.
//   families            family token -> capability tier + cost class (+ effort window, minCli): the
//                       owner's rule (lib/codex-families.mjs), built in and extendable in the policy.
//                       Every Codex model is approved and reviews at its family's tier. A priced
//                       model's cost class comes from the policy price table. A project file may pin
//                       one model (lower tier / raise cost freely; the other way needs owner provenance).
// No model id is written in code: every id comes from the policy block (`models.codex` in the
// signed remote policy or .playdreams/tool-compat.json) or the project file. Pure apart from the small file reads/writes.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import * as router from "../model-router.mjs";
import { RUN_LOG, STATE_DIR } from "../paths.mjs";
import {
  COST_CLASSES,
  cleanPricing,
  costClassOfPrice,
  DEFAULT_COST_CEILING,
  DEFAULT_FAMILIES,
  familyTierOf,
  idOk,
  maxVersion,
  mergeFamilies,
  unknownFamilyNotice,
} from "./codex-families.mjs";
import { effectivePolicyDoc } from "./compat-policy.mjs";

export { COST_CLASSES, idOk, MODEL_ID } from "./codex-families.mjs";
export const SELECTION_FILE = `${STATE_DIR}/codex-models.json`;
export const POLICY_FILE = ".playdreams/tool-compat.json";
export const ROLES = ["reviewer-strong", "reviewer-standard", "reviewer-frontier"];
export const DEFAULT_ROLE = "reviewer-strong";
export const ACCEPT_NOTICE =
  "This changes which model reviews your work and what it can spend. The harness recommends; you decide.";
const BUNDLED = fileURLToPath(new URL("../../tool-compat.json", import.meta.url));

const str = (v) => typeof v === "string" && v.trim() !== "";
const tierOk = (t) => typeof t === "string" && Object.hasOwn(router.TIER_RANK ?? {}, t);
const costRank = (c) => COST_CLASSES.indexOf(c);
const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
const entries = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.entries(o) : []);

/** One attestation, field by field. null when its tier is not a router tier. */
function cleanAttestation(a) {
  if (!a || typeof a !== "object" || !tierOk(a.tier)) return null;
  const out = { tier: a.tier };
  if (COST_CLASSES.includes(a.costClass)) out.costClass = a.costClass;
  for (const k of ["attestedBy", "basis", "reason", "at"]) if (str(a[k])) out[k] = a[k];
  return out;
}

/**
 * The `models.codex` block, sanitized: unknown roles, fields and malformed entries are dropped.
 * `families` = the built-ins with the policy's merged in (never loosening a built-in guard).
 * Legacy fields are NOT read: `attestations` (older clients' tier source) and `costCeiling` (the
 * ceiling is always DEFAULT_COST_CEILING here; only an owner-stamped project ceiling binds).
 */
export function sanitizeModelsPolicy(doc) {
  const c = doc?.models?.codex;
  const out = {
    recommended: {},
    families: mergeFamilies(null),
    pricing: cleanPricing(null),
    minCli: {},
    evaluations: [],
    costCeiling: DEFAULT_COST_CEILING,
    priorDefault: null,
  };
  if (!c || typeof c !== "object") return out;
  for (const [role, m] of entries(c.recommended))
    if (ROLES.includes(role) && idOk(m)) out.recommended[role] = m;
  out.families = mergeFamilies(c.families);
  out.pricing = cleanPricing(c.pricing);
  for (const [m, v] of entries(c.minCli))
    if (idOk(m) && /^\d+\.\d+\.\d+/.test(String(v))) out.minCli[m] = v;
  out.evaluations = (Array.isArray(c.evaluations) ? c.evaluations : [])
    .filter((e) => idOk(e?.model) && ["smoke", "protocol"].includes(e?.type) && str(e?.at))
    .map(({ model, type, checks, settings, effort, cliVersion, os, judgment, at }) => ({
      model,
      type,
      checks: Array.isArray(checks) ? checks.filter(str) : [],
      settings: settings && typeof settings === "object" ? settings : null,
      effort: str(effort) ? effort : null,
      cliVersion: str(cliVersion) ? cliVersion : null,
      os: str(os) ? os : null,
      judgment: str(judgment) ? judgment : null,
      at,
    }));
  if (idOk(c.priorDefault)) out.priorDefault = c.priorDefault;
  return out;
}

/**
 * The block from the policy the project applies (lib/compat-policy.mjs effectivePolicyDoc: the
 * accepted signed remote copy, else the project's bundled copy), sanitized; the copy beside the
 * scripts when that document has no block. A remote block only ever feeds offers and the
 * attestations it carries: what RUNS stays the project's accepted selection.
 */
export function loadModelsPolicy(root, { fs = nodeFs } = {}) {
  const { doc } = effectivePolicyDoc(root, { fs });
  return sanitizeModelsPolicy(doc?.models?.codex ? doc : readJson(fs, BUNDLED));
}

/** The project file, sanitized. Unknown roles and malformed entries are dropped. */
export function sanitizeSelection(doc) {
  const out = { accepted: {}, attestations: {}, costCeiling: null };
  for (const [role, a] of entries(doc?.accepted))
    if (ROLES.includes(role) && idOk(a?.model))
      out.accepted[role] = {
        model: a.model,
        acceptedAt: a.acceptedAt ?? null,
        from: a.from ?? null,
      };
  for (const [m, a] of entries(doc?.attestations)) {
    const e = cleanAttestation(a);
    if (idOk(m) && e) out.attestations[m] = e;
  }
  // Only an owner-set ceiling binds (`models ceiling` stamps costCeilingSet.by "owner"). A copy the
  // old migration seeded from the old policy default ("standard") is ignored; no file is rewritten.
  if (COST_CLASSES.includes(doc?.costCeiling) && doc?.costCeilingSet?.by === "owner")
    out.costCeiling = doc.costCeiling;
  return out;
}

/** The model of this project's last logged external review, or null. */
export function lastLoggedModel(root, { fs = nodeFs } = {}) {
  let text = "";
  try {
    text = fs.readFileSync(nodePath.join(root, RUN_LOG), "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n").reverse()) {
    try {
      const e = JSON.parse(line);
      if (e?.role === "external-reviewer" && idOk(e.model)) return e.model;
    } catch {
      /* a torn line */
    }
  }
  return null;
}

/** What the migration would seed: the model this project used before (last run, else the old default). */
export function migrationSeed(root, policy, { fs = nodeFs } = {}) {
  const model = lastLoggedModel(root, { fs }) ?? policy.priorDefault;
  return model ? { [DEFAULT_ROLE]: { model, acceptedAt: null, from: "migration" } } : {};
}

function writeSelection(root, doc, fs = nodeFs) {
  const p = nodePath.join(root, SELECTION_FILE);
  fs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, p);
}

/**
 * The selection as it stands, never writing: the file when it exists, else the migration seed
 * (`pending: true`). The banner and `models show` read this.
 */
export function currentSelection(root, policy, { fs = nodeFs } = {}) {
  const raw = readJson(fs, nodePath.join(root, SELECTION_FILE));
  if (raw) return { ...sanitizeSelection(raw), pending: false };
  return { ...sanitizeSelection({}), accepted: migrationSeed(root, policy, { fs }), pending: true };
}

/** The selection, seeding the file once (from: "migration") when it does not exist yet. */
export function ensureSelection(root, policy, { fs = nodeFs, now = Date.now() } = {}) {
  const cur = currentSelection(root, policy, { fs });
  if (!cur.pending) return { selection: cur, migrated: false };
  const at = new Date(now).toISOString();
  const accepted = {};
  for (const [role, a] of Object.entries(cur.accepted)) accepted[role] = { ...a, acceptedAt: at };
  writeSelection(root, { accepted, attestations: {} }, fs);
  return { selection: { ...cur, accepted, pending: false }, migrated: true };
}

/** `models accept <role> <model>` — the ONLY path that changes what runs. Throws on bad input. */
export function acceptModel(root, role, model, { fs = nodeFs, now = Date.now(), policy } = {}) {
  if (!ROLES.includes(role))
    throw new TypeError(`unknown role: ${JSON.stringify(role)} (valid: ${ROLES.join(", ")})`);
  if (!idOk(model)) throw new TypeError(`not a model id: ${JSON.stringify(model)}`);
  const pol = policy ?? loadModelsPolicy(root, { fs });
  ensureSelection(root, pol, { fs, now });
  const raw = readJson(fs, nodePath.join(root, SELECTION_FILE)) ?? {};
  const prev = raw.accepted?.[role]?.model ?? null;
  const accepted = { ...(raw.accepted ?? {}) };
  accepted[role] = { model, acceptedAt: new Date(now).toISOString(), from: "user" };
  writeSelection(root, { ...raw, accepted }, fs);
  return { role, prev, model };
}

/**
 * `models ceiling <class>` — OWNER-RUN ONLY (hooks/codex-exec-guard.mjs denies it to agents): the
 * highest cost class a review may run in this project. Throws on an unknown class.
 */
export function setCostCeiling(root, ceiling, { fs = nodeFs, now = Date.now(), policy } = {}) {
  if (!COST_CLASSES.includes(ceiling))
    throw new TypeError(
      `unknown cost class: ${JSON.stringify(ceiling)} (valid: ${COST_CLASSES.join(", ")})`,
    );
  const pol = policy ?? loadModelsPolicy(root, { fs });
  ensureSelection(root, pol, { fs, now });
  const raw = readJson(fs, nodePath.join(root, SELECTION_FILE)) ?? {};
  const prev = sanitizeSelection(raw).costCeiling ?? pol.costCeiling;
  const at = new Date(now).toISOString();
  writeSelection(root, { ...raw, costCeiling: ceiling, costCeilingSet: { at, by: "owner" } }, fs);
  return { prev, ceiling };
}

/**
 * The tier and cost the floor uses for `model`; never null for a model id. Base: its family's
 * (familyTierOf over policy.families). Cost class: costClassOfPrice(price) when the policy prices
 * the model, else the family default. A project pin (the owner-written selection file) then applies
 * ON TOP: it may lower the tier or raise the cost class freely; raising the tier or lowering the cost
 * needs owner provenance (attestedBy "owner", reason, at) and is labelled owner-pinned (project).
 * Anything else is ignored and reported in `notes`. A pin never changes minEffort, maxEffort or
 * minCli. minCli is the effective one: the higher of policy.minCli[model] and the family's.
 */
export function attestationFor(model, policy, selection = {}) {
  const fam = familyTierOf(model, policy?.families ?? DEFAULT_FAMILIES);
  if (!fam) return null;
  const notes = fam.known ? [] : [unknownFamilyNotice(fam)];
  const row = policy?.pricing?.models?.[model];
  const price = row ? { ...row, asOf: policy.pricing.asOf ?? null } : null;
  const base = {
    tier: fam.tier,
    costClass: (price && costClassOfPrice(price)) || fam.costClass,
    price,
    minEffort: fam.minEffort,
    maxEffort: fam.maxEffort,
    minCli: maxVersion(policy?.minCli?.[model] ?? null, fam.minCli),
    family: fam.family,
    known: fam.known,
    source: "family",
    label: fam.known ? `family ${fam.family}` : "no known family",
    notes,
  };
  const proj = cleanAttestation(selection?.attestations?.[model]);
  if (!proj) return base;
  const owner = Boolean(proj.attestedBy === "owner" && str(proj.reason) && str(proj.at));
  const out = { ...base };
  const up = router.TIER_RANK[proj.tier] > router.TIER_RANK[base.tier];
  if (router.TIER_RANK[proj.tier] < router.TIER_RANK[base.tier] || (up && owner)) {
    Object.assign(out, {
      tier: proj.tier,
      source: "project",
      label: up ? "owner-pinned (project)" : "project-lowered",
    });
  } else if (up)
    notes.push(`a project tier raise to ${proj.tier} without owner provenance: ignored`);
  if (proj.costClass && proj.costClass !== base.costClass) {
    const down = costRank(proj.costClass) < costRank(base.costClass);
    if (!down || owner) out.costClass = proj.costClass;
    else
      notes.push(
        `a project cost-class drop to ${proj.costClass} without owner provenance: ignored`,
      );
  }
  if (out.source === "project")
    out.provenance = {
      attestedBy: proj.attestedBy ?? null,
      reason: proj.reason ?? null,
      at: proj.at ?? null,
    };
  return out;
}

export {
  costClassOfPrice,
  DEFAULT_COST_CEILING,
  DEFAULT_FAMILIES,
  EFFORTS,
  familyTierOf,
  parseVersion,
  UNKNOWN_FAMILY,
  unknownFamilyNotice,
} from "./codex-families.mjs";
export { resolveReviewer, versionBelow } from "./codex-resolve.mjs";
