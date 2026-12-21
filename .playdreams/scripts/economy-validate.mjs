#!/usr/bin/env node
// economy-validate — validate an economy-model.json against economy-model-schema.json plus the
// economy-specific rules the generic checker can't express: schemaVersion mismatch, duplicate ids,
// cross-references (currency ids, packIds, drain/gacha grant currencies, gacha price currency),
// v2 tier-schedule shape (non-empty byTier) + static invariant ratios, no-dates / no-localized-
// numbers, and unlabeled-provenance warnings (a bare number on a benchmark-class field defaults to
// "assumption" — flagged, never fatal). Reuses the draft-07-subset validateNode exported by
// vfx-validate.mjs (same deps-free posture). Pure validateEconomyModel(model, schema) ->
// { ok, errors[], warnings[] }; thin CLI prints a JSON verdict, exit 0/1, and degrades gracefully
// when the model (or schema) is absent.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { benchmarkEntries, benchValue, checkInvariants, getByPath } from "./economy-invariants.mjs";
import { ECONOMY_MODEL } from "./paths.mjs";
import { validateNode } from "./vfx-validate.mjs";

// Re-exported so downstream (economy-compose, solvency-report, W2-3) has one import surface for the
// addressing scheme (the field-path walk + resolvers live in economy-invariants.mjs).
export { benchmarkEntries, benchValue, checkInvariants, getByPath };

const HERE = dirname(fileURLToPath(import.meta.url));
export const ECONOMY_SCHEMA = join(HERE, "..", "ui-schemas", "economy-model-schema.json");
// The model schema version this harness build reads/writes. A mismatch means the bundle
// headers/tables may have changed shape — regenerate rather than guess. v2 adds tier schedules,
// currency caps + limiters, gacha, invariants, conversion-drain grants, meta, and faucet sourceCategory.
export const SCHEMA_VERSION = 2;

// -- no-dates / no-localized-numbers ------------------------------------------------------------
// Economy models carry rates and amounts — a comma-decimal or date-like STRING anywhere in the
// model is almost always a spreadsheet-locale artifact. Free-text fields are exempt, as is
// meta.composedAt (the one legitimate timestamp — the composer's write time).
const TEXT_FIELDS = new Set(["note", "text", "label", "unit", "composedAt"]);
const COMMA_DECIMAL = /^-?\d{1,3}(\.\d{3})*,\d+$/;
const DATE_LIKE = /^(\d{4}-\d{2}-\d{2}([T ].*)?|\d{1,2}[/.]\d{1,2}[/.]\d{2,4})$/;

export function scanStrings(node, path = "", errors = []) {
  if (typeof node === "string") {
    const field = path.split(".").pop() ?? "";
    if (TEXT_FIELDS.has(field.replace(/\[\d+\]$/, ""))) return errors;
    if (COMMA_DECIMAL.test(node))
      errors.push(
        `${path}: "${node}" is a comma-decimal number — numbers must be dot-decimal ("${node.replaceAll(".", "").replace(",", ".")}"). Export CSV with a dot-decimal locale or edit the value.`,
      );
    else if (DATE_LIKE.test(node))
      errors.push(
        `${path}: "${node}" looks like a date — economy models hold rates and amounts, never dates. A spreadsheet app has probably auto-formatted the cell; fix the source value.`,
      );
  } else if (Array.isArray(node)) {
    node.forEach((el, i) => {
      scanStrings(el, `${path}[${i}]`, errors);
    });
  } else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) scanStrings(v, path ? `${path}.${k}` : k, errors);
  }
  return errors;
}

// A tier schedule ({ byTier: [...] }) must carry at least one entry — "last entry extends" needs a
// value to extend. Recursive scan; `byTier` appears only inside schedules, so this is safe anywhere.
export function scanSchedules(node, path = "", errors = []) {
  if (Array.isArray(node)) {
    node.forEach((el, i) => {
      scanSchedules(el, `${path}[${i}]`, errors);
    });
  } else if (node && typeof node === "object") {
    if (Array.isArray(node.byTier) && node.byTier.length === 0)
      errors.push(
        `${path || "(root)"}: tier schedule "byTier" is empty — a schedule needs at least one entry.`,
      );
    for (const [k, v] of Object.entries(node)) scanSchedules(v, path ? `${path}.${k}` : k, errors);
  }
  return errors;
}

const dupErrors = (list, table, errors) => {
  const seen = new Set();
  for (const row of list ?? []) {
    if (seen.has(row.id))
      errors.push(
        `duplicate id "${row.id}" in ${table} — ids must be unique (CSV import keys on them).`,
      );
    seen.add(row.id);
  }
};

// Public: full validation. `errors` are fatal; `warnings` (unlabeled provenance) are not.
export function validateEconomyModel(model, schema) {
  if (model == null) return { ok: false, errors: ["no economy model (null/absent)"], warnings: [] };
  const errors = [];
  const warnings = [];
  if (model.version !== SCHEMA_VERSION)
    errors.push(
      `schemaVersion mismatch: model says ${model.version}, this harness expects ${SCHEMA_VERSION} — regenerate the bundle (node .playdreams/scripts/economy-review.mjs --export).`,
    );
  validateNode(model, schema, schema, "", errors);
  for (const table of ["currencies", "faucets", "drains", "segments"])
    dupErrors(model[table], table, errors);
  dupErrors(model.monetization?.iapCatalog, "monetization.iapCatalog", errors);
  dupErrors(model.gacha, "gacha", errors);
  dupErrors(model.invariants, "invariants", errors);
  // v2 tier schedules must be non-empty.
  scanSchedules(model, "", errors);
  // Cross-references: currency ids and packIds must resolve.
  const currencies = new Set((model.currencies ?? []).map((c) => c.id));
  for (const [table, rows] of [
    ["faucets", model.faucets],
    ["drains", model.drains],
  ])
    for (const row of rows ?? [])
      if (row.currency !== undefined && !currencies.has(row.currency))
        errors.push(
          `${table}.${row.id}: unknown currency "${row.currency}" (declared: ${[...currencies].join(", ")}).`,
        );
  const packs = new Set((model.monetization?.iapCatalog ?? []).map((p) => p.id));
  for (const p of model.monetization?.iapCatalog ?? [])
    for (const g of p.grants ?? [])
      if (!currencies.has(g.currency))
        errors.push(
          `monetization.iapCatalog.${p.id}: grant references unknown currency "${g.currency}".`,
        );
  // v2 conversion-drain grants: every granted currency must resolve.
  for (const d of model.drains ?? [])
    for (const g of d.grants ?? [])
      if (!currencies.has(g.currency))
        errors.push(`drains.${d.id}: grant references unknown currency "${g.currency}".`);
  // v2 gacha: price currency + every outcome (and per-tier table) grant currency must resolve; a
  // pity tier must be one of the declared outcome tiers (warned — an out-of-table pity is a mistake).
  for (const gc of model.gacha ?? []) {
    if (gc.price?.currency !== undefined && !currencies.has(gc.price.currency))
      errors.push(
        `gacha.${gc.id}: price currency "${gc.price.currency}" is not a declared currency.`,
      );
    const tiers = new Set();
    const scanOutcomes = (list) => {
      for (const o of list ?? []) {
        tiers.add(o.tier);
        for (const g of o.grants ?? [])
          if (!currencies.has(g.currency))
            errors.push(
              `gacha.${gc.id}: outcome "${o.tier}" grant references unknown currency "${g.currency}".`,
            );
      }
    };
    scanOutcomes(gc.outcomes);
    for (const table of gc.tablesByTier ?? []) scanOutcomes(table);
    if (gc.pity && !tiers.has(gc.pity.tier))
      warnings.push(
        `gacha.${gc.id}: pity.tier "${gc.pity.tier}" is not among its outcome tiers (${[...tiers].join(", ") || "none"}).`,
      );
  }
  const segmentIds = new Set((model.segments ?? []).map((s) => s.id));
  for (const s of model.segments ?? [])
    if (s.iap?.packId !== undefined && !packs.has(s.iap.packId))
      errors.push(`segments.${s.id}: iap.packId "${s.iap.packId}" not in monetization.iapCatalog.`);
  for (const f of model.faucets ?? [])
    for (const seg of Object.keys(f.adoption ?? {}))
      if (!segmentIds.has(seg))
        warnings.push(`faucets.${f.id}.adoption: unknown segment "${seg}" (ignored by the sim).`);
  // v2 invariants (learning 5): a/b must resolve (fatal); a resolved ratio outside tolerance is an
  // advisory drift warning. Held invariants are silent here — the report layer echoes them.
  for (const r of checkInvariants(model)) {
    if (!r.resolved)
      errors.push(
        `invariant ${r.id}: "${r.missing}" does not resolve to a non-zero benchmark value (a/b must be benchmarkEntries field paths).`,
      );
    else if (!r.held)
      warnings.push(
        `invariant ${r.id}: ratio ${r.actual.toFixed(3)} vs target ${r.target} ±${r.tolerancePct}% — drifted (${r.a} / ${r.b}).`,
      );
  }
  scanStrings(model, "", errors);
  // v3 monetization layer — near-win continue-offer applicability warnings (advisory; the §1
  // gating table). The rider (drains[].continueOffer) is consumed by the sim ONLY when
  // levelModel === "moves" AND some tier declares nearWinRate > 0 — surface the misconfigurations
  // rather than let a declared offer silently model nothing (no silently-dead fields).
  const levelModel = model.progression?.levelModel;
  const riderDrains = (model.drains ?? []).filter((d) => d.continueOffer);
  const nearWinTiers = (model.progression?.tiers ?? []).filter(
    (t) => (benchValue(t.nearWinRate) ?? 0) > 0,
  );
  // M1b — share-range ERROR: nearWinRate / winAfterContinue / adShare are fractions; a value outside
  // [0,1] is never meaningful and the fields are new (no existing model can break). The sim also
  // clamps at read (share01) so a hand-edited file can't produce negative pay branches or
  // converted > fails — but a bad number should still be caught at author time.
  const rangeError = (label, x) => {
    const n = benchValue(x);
    if (typeof n === "number" && (n < 0 || n > 1))
      errors.push(`${label}: ${n} is outside [0,1] — a share must be a fraction (0..1).`);
  };
  (model.progression?.tiers ?? []).forEach((t, i) => {
    if (t.nearWinRate !== undefined)
      rangeError(`progression.tiers[${i}].nearWinRate`, t.nearWinRate);
  });
  for (const d of riderDrains) {
    rangeError(`drains.${d.id}.continueOffer.winAfterContinue`, d.continueOffer.winAfterContinue);
    if (d.continueOffer.adShare !== undefined)
      rangeError(`drains.${d.id}.continueOffer.adShare`, d.continueOffer.adShare);
    if (levelModel !== "moves")
      warnings.push(
        `drains.${d.id}.continueOffer: rider ignored by the sim — declare progression.levelModel: "moves" or remove it (levelModel is ${levelModel ? `"${levelModel}"` : "undeclared"}).`,
      );
    // M1b — rider-shape warning: the sim's engage guard consumes a rider ONLY on an optional
    // level_fail drain (an offer is never mandatory, and only near-win fails show it). A rider on
    // any other shape is ignored entirely by the sim (fail closed) — warn so it isn't silently dead.
    if (d.per !== "level_fail" || d.optional !== true)
      warnings.push(
        `drains.${d.id}.continueOffer: rider engages only on an optional level_fail drain — fix the shape (per="${d.per}", optional=${d.optional ?? false}); the sim ignores the drain as shaped.`,
      );
    if (
      (benchValue(d.continueOffer.adShare) ?? 0) > 0 &&
      model.monetization?.ads?.rewardedEcpmUsd === undefined
    )
      warnings.push(
        `drains.${d.id}.continueOffer.adShare > 0 but monetization.ads.rewardedEcpmUsd is unset — rewarded continue impressions would earn $0.`,
      );
  }
  // M1b — no-retro-credit coexistence warning (the §3.5 contract): converted continues advance
  // progression but are NOT re-entered into the event counts, so a level_complete DRAIN sees only
  // raw completes — its volume is understated by convertedPerDay. Surface the coexistence so Civi
  // either accepts the bounded error or moves the drain to level_attempt/level_fail.
  if (riderDrains.length && (model.drains ?? []).some((d) => d.per === "level_complete"))
    warnings.push(
      "a continueOffer rider coexists with a level_complete drain — converted completions are not billed to level_complete drains (understated by convertedPerDay). Move that drain to level_attempt/level_fail if it must bill continues.",
    );
  if (riderDrains.length && nearWinTiers.length === 0)
    warnings.push(
      "a continueOffer rider is present but no tier has nearWinRate > 0 — the offer never fires. Set nearWinRate on the spike tiers.",
    );
  if (nearWinTiers.length && riderDrains.length === 0)
    warnings.push(
      `${nearWinTiers.length} tier(s) set nearWinRate > 0 but no drain carries a continueOffer rider — dead field (nothing consumes it).`,
    );
  // Provenance: bare numbers on benchmark-class fields default to "assumption" — warn, not fail.
  for (const { path, value } of benchmarkEntries(model))
    if (typeof value === "number")
      warnings.push(
        `${path}: unlabeled benchmark (bare number) — treated as source "assumption". Label it {value, source} ("genre-guide" when pulled from a guide, "direct" only for measured data).`,
      );
  return { ok: errors.length === 0, errors, warnings };
}

// I/O helper: load model + schema from disk and validate. Injectable fs for tests.
export function validateEconomyModelFile({
  modelPath,
  schemaPath = ECONOMY_SCHEMA,
  fsLike = nodeFs,
} = {}) {
  let schema;
  try {
    schema = JSON.parse(fsLike.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`cannot read schema ${schemaPath}: ${e.message}`],
      warnings: [],
      modelPath,
      absent: false,
    };
  }
  if (!modelPath || !fsLike.existsSync(modelPath))
    return {
      ok: false,
      errors: [`economy model not found at ${modelPath ?? "(unset)"}`],
      warnings: [],
      modelPath,
      absent: true,
    };
  let model;
  try {
    model = JSON.parse(fsLike.readFileSync(modelPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`economy model is not valid JSON: ${e.message}`],
      warnings: [],
      modelPath,
      absent: false,
    };
  }
  return { ...validateEconomyModel(model, schema), modelPath, absent: false };
}

// CLI: node economy-validate.mjs [--model <path>] [--schema <path>] [--root <dir>]
// Defaults to <root>/.playdreams/var/state/economy-model.json. JSON verdict to stdout; exit 0 ok /
// 1 fail. An absent model is reported (absent:true) and exits 0 — "nothing to validate" is not a
// failure (same posture as vfx-validate).
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? ".";
  const modelPath = flag("model") ?? join(root, ECONOMY_MODEL);
  const res = validateEconomyModelFile({ modelPath, schemaPath: flag("schema") ?? ECONOMY_SCHEMA });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok || res.absent ? 0 : 1);
}
