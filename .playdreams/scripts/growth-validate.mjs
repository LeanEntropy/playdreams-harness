#!/usr/bin/env node
// growth-validate — validate Dani's growth-model.json against growth-model-schema.json (and the
// measured growth-observations.json against its own schema) plus the growth-specific rules the
// generic checker can't express: schemaVersion mismatch, paid installShare summing to 1, a positive
// CPI basis on every declared channel, organic share in [0,1], marginalRoas <= scalableRoas, ordered
// retention bands, evidence on every differentiator, storefront/locale/date scoping on every
// competitive-set entry, duplicate cohort ids, saturated differentiators (a claim the competitive
// set already makes is not a differentiator — warning), and unlabeled-provenance warnings (a bare number — or
// an object with no `source` — on a benchmark-class field defaults to "assumption", flagged, never
// fatal). Reuses the draft-07-subset validateNode exported by vfx-validate.mjs (same deps-free
// posture as economy-validate). Pure validateGrowthModel(model, schema) -> { ok, errors[],
// warnings[] }; thin CLI prints a JSON verdict, exit 0/1, and degrades gracefully when the model
// (or schema) is absent.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listingNotesWarnings, uncitedClaimWarnings } from "./growth-claims.mjs";
import { GROWTH_MODEL, LISTING_NOTES } from "./paths.mjs";
import { validateNode } from "./vfx-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// Both schemas ship under .playdreams/ui-schemas/ (the sibling family to economy/vfx/ui schemas).
export const GROWTH_MODEL_SCHEMA = join(HERE, "..", "ui-schemas", "growth-model-schema.json");
export const GROWTH_OBS_SCHEMA = join(HERE, "..", "ui-schemas", "growth-observations-schema.json");
// The model schema version this harness build reads/writes. A mismatch means the authored shape may
// have changed — re-author rather than guess.
export const SCHEMA_VERSION = 1;

const num = (x) => (x && typeof x === "object" ? x.value : x);

// Resolve a benchmark field's provenance source. A bare number OR a labeled object with no `source`
// both default to "assumption" (design §3a); absent field -> null (not counted). retentionBands
// carries its source at the object level, so this handles the {value,source} shape AND the
// {d1,d7,source} shape.
const sourceOf = (v) =>
  v == null ? null : typeof v === "number" ? "assumption" : (v.source ?? "assumption");

// The benchmark-class field paths whose provenance we track (assumptionShare + warnings). This set
// is the single source of truth the schema + authoring skill mirror: the researched benchmarks only
// — retentionBands is provenance-labeled in design §3a, so it IS here; killThresholds/budget are
// bare operational floors/caps, NOT here.
function benchFields(model) {
  const a = model.acquisition ?? {};
  const out = [
    ["acquisition.targetRoasAtEvaluationDay", a.targetRoasAtEvaluationDay],
    ["acquisition.netRevenueShare", a.netRevenueShare],
    ["acquisition.organicInstallShare", a.organicInstallShare],
    ["acquisition.retentionBands", a.retentionBands],
  ];
  for (const [i, c] of (a.channels ?? []).entries())
    out.push([`acquisition.channels[${i}].cpiUsd`, c.cpiUsd]);
  return out.filter(([, v]) => v !== undefined);
}

// Fraction of the benchmark-class fields whose resolved source is "assumption" (or bare/unlabeled).
// Feeds the maxAssumptionShare degrade: a model that is mostly guessing reviews as "unmeasured".
export function assumptionShare(model) {
  const fields = benchFields(model);
  if (!fields.length) return 0;
  const assumed = fields.filter(([, v]) => sourceOf(v) === "assumption").length;
  return assumed / fields.length;
}

// ── Differentiation saturation (a claim the whole category also makes is not a differentiator) ──
// The failure this exists for: a positioning pass built from the game's own GDD pillars produced
// the hook "no timers", which the competitive scan then showed 8 of 8 competitors also claim.
// Differentiation is a MARKET-RELATIVE property — it cannot be derived from the GDD alone — so it
// is checked against the competitiveSet the model already carries, deterministically, at validate
// time rather than by asking an agent to remember to look.
const CLAIM_STOPWORDS = new Set(
  (
    "the and for with that this your you our are but not all any can has have from its into more " +
    "most than then they them their there when what who why how new now one two get make made " +
    "game games gaming player players play playing app apps mobile free real just like also very " +
    "every only about over under out off per each"
  )
    .split(" ")
    .filter(Boolean),
);

// Significant tokens of a claim: lowercase words of 3+ chars that are not generic filler.
export function claimTokens(text) {
  const words = String(text ?? "")
    .toLowerCase()
    .match(/[a-z0-9']+/g);
  return new Set((words ?? []).filter((w) => w.length >= 3 && !CLAIM_STOPWORDS.has(w)));
}

// How much of the competitive set already claims `claim`. A competitor claims it when EVERY
// significant token of the claim appears in that competitor's own text (name + note) — the
// conservative direction: it under-reports paraphrases rather than inventing overlap.
export function claimSaturation(claim, competitiveSet = []) {
  const toks = [...claimTokens(claim)];
  const total = competitiveSet.length;
  if (!toks.length || !total) return { tokens: toks, matched: [], total, share: 0 };
  const matched = competitiveSet
    .filter((c) => {
      const hay = claimTokens(`${c?.name ?? ""} ${c?.note ?? ""}`);
      return toks.every((t) => hay.has(t));
    })
    .map((c, i) => c?.name || `competitiveSet[${i}]`);
  return { tokens: toks, matched, total, share: matched.length / total };
}

// Warn (never fatal — differentiation is a judgment the director makes) when a claim is
// saturated: at least 2 competitors, and at least half the set, already make it.
export const SATURATION_MIN_COMPETITORS = 2;
export const SATURATION_SHARE = 0.5;

export function saturationWarnings(model) {
  const p = model?.positioning ?? {};
  const set = p.competitiveSet ?? [];
  const out = [];
  const claims = [
    ...(p.hook ? [["positioning.hook", p.hook]] : []),
    ...(p.differentiators ?? []).map((d, i) => [`positioning.differentiators[${i}]`, d?.claim]),
  ];
  for (const [path, claim] of claims) {
    if (!claim) continue;
    const s = claimSaturation(claim, set);
    if (s.matched.length >= SATURATION_MIN_COMPETITORS && s.share >= SATURATION_SHARE)
      out.push(
        `${path}: "${claim}" is already claimed by ${s.matched.length} of ${s.total} competitiveSet entries (${s.matched.join(", ")}) — a claim the category also makes is not a differentiator. Pick something UNCLAIMED, or add evidence that the competitors' version is materially different.`,
      );
  }
  return out;
}

// Public: full model validation. `errors` are fatal; `warnings` (unlabeled provenance, assumption
// share over budget, saturated differentiators) are not.
export function validateGrowthModel(model, schema) {
  if (model == null) return { ok: false, errors: ["no growth model (null/absent)"], warnings: [] };
  const errors = [];
  const warnings = [];
  if ((model.meta?.schemaVersion ?? SCHEMA_VERSION) !== SCHEMA_VERSION)
    errors.push(
      `schemaVersion mismatch: model says ${model.meta?.schemaVersion}, expected ${SCHEMA_VERSION}.`,
    );
  validateNode(model, schema, schema, "", errors);
  const a = model.acquisition ?? {};
  // Paid installShare sums to 1 (±ε); every declared channel needs a positive CPI basis — without
  // one there is no ROAS to judge, and "no paid CPI" must never masquerade as a measured loss.
  const channels = a.channels ?? [];
  const shareSum = channels.reduce((t, c) => t + (c.installShare ?? 0), 0);
  if (channels.length && Math.abs(shareSum - 1) > 1e-3)
    errors.push(
      `acquisition.channels installShare must sum to 1 (paid share), got ${shareSum.toFixed(3)}.`,
    );
  for (const [i, c] of channels.entries()) {
    const cpi = num(c.cpiUsd);
    if (!(cpi > 0))
      errors.push(
        `acquisition.channels[${i}].cpiUsd must be > 0 (a positive paid CPI basis), got ${cpi}.`,
      );
  }
  const org = num(a.organicInstallShare);
  if (org !== undefined && (org < 0 || org > 1))
    errors.push(`acquisition.organicInstallShare ${org} is outside [0,1].`);
  const vt = model.verdictThresholds ?? {};
  if (vt.marginalRoas != null && vt.scalableRoas != null && vt.marginalRoas > vt.scalableRoas)
    errors.push(
      `verdictThresholds: marginalRoas (${vt.marginalRoas}) must be <= scalableRoas (${vt.scalableRoas}).`,
    );
  for (const key of ["d1", "d7"]) {
    const band = a.retentionBands?.[key];
    if (Array.isArray(band) && !(band[0] < band[1]))
      errors.push(`acquisition.retentionBands.${key}: lo must be < hi ([${band}]).`);
  }
  if (a.evaluationDay != null && !(a.evaluationDay >= 1))
    errors.push(`acquisition.evaluationDay must be >= 1, got ${a.evaluationDay}.`);
  for (const [i, d] of (model.positioning?.differentiators ?? []).entries())
    if (!d.evidence)
      errors.push(`positioning.differentiators[${i}]: missing evidence (every claim must trace).`);
  for (const [i, c] of (model.positioning?.competitiveSet ?? []).entries())
    for (const f of ["sourceUrl", "storefront", "locale", "accessedAt"])
      if (!c[f])
        errors.push(
          `positioning.competitiveSet[${i}]: missing ${f} (evidence is storefront/locale/date-scoped).`,
        );
  // Provenance: a bare number, or a labeled object with no `source`, defaults to "assumption" — warn
  // (not fatal). Covers {value,source} fields AND the object-level source on retentionBands.
  for (const [path, v] of benchFields(model))
    if (typeof v === "number" || (v && typeof v === "object" && v.source === undefined))
      warnings.push(
        `${path}: unlabeled benchmark — treated as source "assumption". Label it {value, source, asOf} (retentionBands carries source/asOf at the object level).`,
      );
  const share = assumptionShare(model);
  if (vt.maxAssumptionShare != null && share > vt.maxAssumptionShare)
    warnings.push(
      `assumption share ${share.toFixed(2)} exceeds maxAssumptionShare ${vt.maxAssumptionShare} — the UA verdict will be "unmeasured".`,
    );
  warnings.push(...saturationWarnings(model), ...uncitedClaimWarnings(model)); // A33: growth-claims
  return { ok: errors.length === 0, errors, warnings, notes: [] };
}

// Public: measured-cohort validation. Schema shape plus unique cohort ids (the conquest gate reports
// qualifying cohorts by id — a duplicate makes the report ambiguous).
export function validateObservations(obs, schema) {
  if (obs == null) return { ok: false, errors: ["no observations (null/absent)"], warnings: [] };
  const errors = [];
  validateNode(obs, schema, schema, "", errors);
  const seen = new Set();
  for (const c of obs.cohorts ?? []) {
    if (seen.has(c.id)) errors.push(`duplicate cohort id "${c.id}".`);
    seen.add(c.id);
  }
  return { ok: errors.length === 0, errors, warnings: [] };
}

// I/O helper: load model + schema from disk and validate. Injectable fs for tests.
export function validateGrowthModelFile({
  modelPath,
  schemaPath = GROWTH_MODEL_SCHEMA,
  notesPath = null, // listing-notes.md: its Approved-claims rows must cite too (A33)
  fsLike = nodeFs,
} = {}) {
  const notes =
    notesPath && fsLike.existsSync(notesPath) ? fsLike.readFileSync(notesPath, "utf8") : null;
  const noteWarnings = notes === null ? [] : listingNotesWarnings(notes, notesPath);
  let schema;
  try {
    schema = JSON.parse(fsLike.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`cannot read schema ${schemaPath}: ${e.message}`],
      warnings: [],
      notes: [],
      modelPath,
      absent: false,
    };
  }
  // ABSENT IS A STATE, NOT AN ERROR (GROWTH_ETHOS draws the distinction explicitly): there is
  // no model yet, so there is nothing that failed validation. It returns ok:true with EMPTY
  // errors and the explanation in `notes` — a caller reading `.ok` or `.errors` first used to
  // see a validation failure where the honest answer is "not applicable yet". `absent:true`
  // stays the field that distinguishes it from a model that validated clean.
  if (!modelPath || !fsLike.existsSync(modelPath))
    return {
      ok: true,
      errors: [],
      warnings: noteWarnings,
      notes: [
        `no growth model at ${modelPath ?? "(unset)"} yet — run the growth-model-generation skill. Nothing to validate; this is not a failure.`,
      ],
      modelPath,
      absent: true,
    };
  let model;
  try {
    model = JSON.parse(fsLike.readFileSync(modelPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`growth model is not valid JSON: ${e.message}`],
      warnings: [],
      notes: [],
      modelPath,
      absent: false,
    };
  }
  const r = validateGrowthModel(model, schema);
  return { ...r, warnings: [...r.warnings, ...noteWarnings], modelPath, absent: false };
}

// CLI: node growth-validate.mjs [--model <path>] [--schema <path>] [--root <dir>]
// Defaults to <root>/.playdreams/var/dani/growth-model.json. JSON verdict to stdout; exit 0 ok /
// 1 fail. An absent model is reported (absent:true, ok:true, errors:[], the explanation in
// notes[]) and exits 0 — "nothing to validate" is a STATE, not a failure, all the way down to
// the return shape (same posture as economy-validate / vfx-validate).
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const modelPath = flag("model") ?? join(flag("root") ?? ".", GROWTH_MODEL);
  const res = validateGrowthModelFile({
    modelPath,
    schemaPath: flag("schema") ?? GROWTH_MODEL_SCHEMA,
    notesPath: join(flag("root") ?? ".", LISTING_NOTES),
  });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok || res.absent ? 0 : 1);
}
