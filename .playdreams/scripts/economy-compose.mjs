#!/usr/bin/env node
// economy-compose — the deterministic genre x feature economy composer (W2-3). composeModel merges a
// genre archetype + feature deltas into a schema-valid model; applyFeature proposes ONE feature's
// additive delta without writing it (Civi single-writes economy-model.json). Report = incentive +
// genre-channel audits. Pure injectable core + CLI; the merge engine lives in economy-compose-core.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  auditChannel,
  auditIntent,
  canonicalModel,
  renderChannelAudit,
} from "./economy-compose-audit.mjs";
import {
  collapseSchedules,
  deepClone,
  flushDeferred,
  normalizeFeatures,
  processFeature,
  resolveGenre,
  stripKbFields,
} from "./economy-compose-core.mjs";
import { benchValue } from "./economy-invariants.mjs";
import { appliesUnder, loadKb } from "./economy-kb.mjs";
import { ECONOMY_SCHEMA, SCHEMA_VERSION, validateEconomyModel } from "./economy-validate.mjs";
import { ECONOMY_MODEL } from "./paths.mjs";

export { canonicalModel };

let SCHEMA_CACHE;
const economySchema = (fsLike = nodeFs) =>
  (SCHEMA_CACHE ??= JSON.parse(fsLike.readFileSync(ECONOMY_SCHEMA, "utf8")));

const freshReport = (extra = {}) => ({
  added: [],
  merged: [],
  skipped: [],
  unmatched: [],
  collapsed: [],
  suggestions: [],
  ...extra,
});

// A near-win continue-offer rider composed in, but the composer can't know the tier structure — nudge
// Civi to set nearWinRate on the spike tiers (only when no tier already carries one; the validator's
// dead-offer warning backs it).
function maybeSuggestNearWin(model, report) {
  if (!(model.drains ?? []).some((d) => d.continueOffer)) return;
  if ((model.progression?.tiers ?? []).some((t) => (benchValue(t.nearWinRate) ?? 0) > 0)) return;
  report.suggestions.push(
    "set nearWinRate on the spike tiers (the designed near-win walls) — the continue offer only fires where nearWinRate > 0",
  );
}

// Heuristic role registry for a hand-authored / already-composed model (incremental apply): first
// soft currency = soft-primary, first hard = hard-primary, a capped currency = energy.
function inferRoles(model) {
  const roleTo = {};
  const cur = model.currencies ?? [];
  const soft = cur.find((c) => c.kind === "soft");
  const hard = cur.find((c) => c.kind === "hard");
  const energy = cur.find((c) => c.max !== undefined);
  if (soft) roleTo["soft-primary"] = soft.id;
  if (hard) roleTo["hard-primary"] = hard.id;
  if (energy) roleTo["energy"] = energy.id;
  return roleTo;
}

// Assemble the base skeleton from an archetype: deep-copy `base`, keeping only the top-level keys the
// model schema allows (KB-only role tags are stripped at finalize).
function skeletonFromBase(base) {
  const model = {
    version: SCHEMA_VERSION,
    currencies: deepClone(base.currencies ?? []),
    faucets: deepClone(base.faucets ?? []),
    drains: deepClone(base.drains ?? []),
    segments: deepClone(base.segments ?? []),
    monetization: deepClone(base.monetization ?? {}),
    horizonDays: base.horizonDays ?? 30,
  };
  for (const k of ["progression", "churn", "thresholds", "gacha", "invariants", "sensitivity"])
    if (base[k] !== undefined) model[k] = deepClone(base[k]);
  if (base.rtp !== undefined) model.rtp = base.rtp;
  return model;
}

// Fresh compose: genreId + feature ids -> { model, report }. Throws LOUDLY on an unknown genre,
// conflicting features, or an invalid composed model. `schema` is injectable for tests.
export function composeModel({ genreId, featureIds, kb, schema, levelModel, channel } = {}) {
  const resolved = resolveGenre({ genreId, kb });
  const { archetype, matchedKey } = resolved;
  const archObj = archetype ? kb.genres?.[archetype] : undefined;
  if (!archObj)
    throw new Error(`compose: no archetype for genre "${genreId}" (matchedKey=${matchedKey})`);
  const model = skeletonFromBase(archObj.base);
  // Resolve the level model (--level-model flag > matched genre-map entry > absent) and stamp both
  // declarations; absent = emit nothing (never guess). The resolved model gates the applicability filter.
  const resolvedLevelModel = levelModel ?? resolved.levelModel;
  if (resolvedLevelModel) {
    model.progression ??= {};
    model.progression.levelModel = resolvedLevelModel;
  }
  if (channel) {
    model.monetization ??= {};
    model.monetization.channel = channel;
  }
  const report = freshReport({ matchedKey, genreId, archetype });
  const ctx = {
    model,
    roleTo: {},
    deferred: [],
    report,
    archetype,
    mode: "compose",
    suggestions: report.suggestions,
  };
  // Register base currency roles, then bind base @-refs (base rows use @soft only).
  for (const c of model.currencies) if (c.role) ctx.roleTo[c.role] = c.id;
  for (const table of ["faucets", "drains"])
    for (const row of model[table]) {
      if (typeof row.currency === "string" && row.currency === "@soft")
        row.currency = ctx.roleTo["soft-primary"] ?? row.currency;
      for (const g of row.grants ?? [])
        if (g.currency === "@soft") g.currency = ctx.roleTo["soft-primary"] ?? g.currency;
    }
  const norm = normalizeFeatures(featureIds, kb, { levelModel: resolvedLevelModel });
  if (norm.conflicts.length)
    throw new Error(
      `compose: conflicting features ${norm.conflicts.map((c) => c.join(" x ")).join(", ")}`,
    );
  for (const s of norm.skipped) report.skipped.push(s);
  Object.assign(report, {
    features: norm.ordered,
    requiresAdded: norm.added,
    unmatched: norm.unmatched,
  });
  for (const fid of norm.ordered) processFeature(ctx, fid, genreId, kb);
  flushDeferred(ctx, genreId, kb);
  collapseSchedules(model, report);
  stripKbFields(model);
  maybeSuggestNearWin(model, report);
  model.meta = {
    archetype,
    genreId,
    features: norm.ordered,
    kbVersion: archObj.kbVersion,
    composedAt: new Date().toISOString(),
  };
  const v = validateEconomyModel(model, schema ?? economySchema());
  if (!v.ok)
    throw new Error(
      `compose produced an invalid model for "${genreId}":\n  ${v.errors.join("\n  ")}`,
    );
  report.warnings = v.warnings;
  report.audit = auditIntent(norm.ordered, kb);
  report.channelAudit = auditChannel(model, kb);
  return { model, report };
}

// Incremental, single-writer-safe: propose ONE feature's additive delta over `model` WITHOUT writing
// it. Returns { proposal, diff, suggestions, conflicts, applicable, report }; genreId falls back to
// model.meta.genreId.
export function applyFeature({ model, featureId, genreId, kb, schema } = {}) {
  const gid = genreId ?? model?.meta?.genreId;
  const archetype = model?.meta?.archetype ?? resolveGenre({ genreId: gid, kb }).archetype;
  const proposal = deepClone(model) ?? {};
  for (const t of ["currencies", "faucets", "drains", "segments"]) proposal[t] ??= [];
  const report = freshReport();
  const feature = kb.features?.[featureId];
  const conflicts = (feature?.conflicts ?? []).filter((c) =>
    (model?.meta?.features ?? []).includes(c),
  );
  // Applicability short-circuit: an unmet appliesWhen leaves the proposal unchanged (no rows/meta), a
  // skip line, report.applicable = false — so `add-feature --apply` can refuse it.
  const levelModel = model?.progression?.levelModel;
  const applicable = appliesUnder(feature, levelModel);
  report.applicable = applicable;
  if (!applicable) {
    report.skipped.push(
      `${featureId} (appliesWhen.levelModel=[${feature.appliesWhen.levelModel.join(",")}], resolved=${levelModel ?? "undeclared"})`,
    );
  } else {
    const ctx = {
      model: proposal,
      roleTo: inferRoles(proposal),
      deferred: [],
      report,
      archetype,
      mode: "apply",
      suggestions: report.suggestions,
    };
    processFeature(ctx, featureId, gid, kb);
    flushDeferred(ctx, gid, kb);
    collapseSchedules(proposal, report);
    stripKbFields(proposal);
    proposal.meta = {
      ...(model?.meta ?? {}),
      archetype,
      genreId: gid,
      features: [...new Set([...(model?.meta?.features ?? []), featureId])].sort(),
      composedAt: new Date().toISOString(),
    };
    maybeSuggestNearWin(proposal, report);
  }
  const v = validateEconomyModel(proposal, schema ?? economySchema());
  report.valid = v.ok;
  report.validationErrors = v.errors;
  report.audit = auditIntent(proposal.meta?.features ?? model?.meta?.features ?? [], kb);
  report.channelAudit = auditChannel(proposal, kb);
  return {
    proposal,
    diff: { added: report.added, merged: report.merged, collapsed: report.collapsed },
    suggestions: report.suggestions,
    conflicts,
    applicable,
    report,
  };
}

// -- report rendering (advisory text) -----------------------------------------------------------
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "0%");
function renderAudit(a) {
  const total = a.byStrength.soft + a.byStrength.hard || 1;
  const lines = [
    "Incentive audit (levers by KPI):",
    `  retention ${a.byKpi.retention} · monetization ${a.byKpi.monetization}`,
    `  framing: gain ${a.byFraming.gain} · loss ${a.byFraming.loss} · both ${a.byFraming.both}`,
    `  strength: soft ${a.byStrength.soft} (${pct(a.byStrength.soft, total)}) · hard ${a.byStrength.hard}`,
  ];
  if (a.flags.length) {
    lines.push("  design-gap flags:");
    for (const f of a.flags) lines.push(`    [!] ${f.code} — ${f.note}`);
  } else lines.push("  design-gap flags: none");
  return lines.join("\n");
}

export function renderComposeReport({ model, report }) {
  const out = [
    `Composed ${model.meta.archetype} (genre "${model.meta.genreId}", key "${report.matchedKey}") from ${report.features.length} feature(s): ${report.features.join(", ")}`,
    `  currencies ${model.currencies.length} · faucets ${model.faucets.length} · drains ${model.drains.length}` +
      (model.gacha ? ` · gacha ${model.gacha.length}` : ""),
  ];
  if (report.requiresAdded?.length)
    out.push(`  requires-closed: +${report.requiresAdded.join(", ")}`);
  if (report.unmatched?.length)
    out.push(`  unmatched (no KB delta): ${report.unmatched.join(", ")}`);
  if (report.merged.length) out.push(`  merged: ${report.merged.join("; ")}`);
  if (report.collapsed.length) out.push(`  EV-collapsed schedules: ${report.collapsed.join(", ")}`);
  if (report.skipped.length) out.push(`  skipped: ${report.skipped.join("; ")}`);
  if (report.suggestions.length) out.push(`  suggestions: ${report.suggestions.join("; ")}`);
  if (report.matchedKey === "default" && model.meta.genreId !== "default")
    out.push(
      `  [insight] genre "${model.meta.genreId}" fell back to the default archetype — author a genre-map key.`,
    );
  out.push(renderAudit(report.audit));
  out.push(renderChannelAudit(report.channelAudit));
  return out.join("\n");
}

function renderApplyReport(featureId, r) {
  const status = r.applicable === false ? "NOT APPLICABLE" : r.report.valid ? "valid" : "INVALID";
  const out = [`add-feature "${featureId}" — proposal ${status}:`];
  out.push(r.diff.added.length ? `  added: ${r.diff.added.join(", ")}` : "  added: (nothing new)");
  if (r.diff.collapsed.length) out.push(`  EV-collapsed: ${r.diff.collapsed.join(", ")}`);
  if (r.report.skipped.length) out.push(`  skipped: ${r.report.skipped.join("; ")}`);
  if (r.conflicts.length) out.push(`  CONFLICTS with present features: ${r.conflicts.join(", ")}`);
  if (r.suggestions.length) out.push(`  suggestions (not applied): ${r.suggestions.join("; ")}`);
  if (!r.report.valid) out.push(`  validation: ${r.report.validationErrors.join("; ")}`);
  out.push(renderAudit(r.report.audit));
  out.push(renderChannelAudit(r.report.channelAudit));
  return out.join("\n");
}

// -- CLI ----------------------------------------------------------------------------------------

export function cli(argv, fsLike = nodeFs, kbOverride) {
  const [verb, ...rest] = argv;
  const flag = (n) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const has = (n) => rest.includes(`--${n}`);
  let kb = kbOverride;
  if (!kb) {
    const kbRes = loadKb({ fsLike });
    if (!kbRes.ok && !kbRes.absent) {
      console.error(`economy KB failed to load:\n  ${kbRes.errors.join("\n  ")}`);
      return 1;
    }
    kb = kbRes.kb;
  }

  if (verb === "resolve") {
    const r = resolveGenre({ genreId: flag("genre"), kb });
    console.log(JSON.stringify(r, null, 2));
    return 0;
  }
  if (verb === "compose") {
    const genre = flag("genre");
    const features = (flag("features") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const feats = features.length
      ? features
      : resolveGenre({ genreId: genre, kb }).canonicalFeatures;
    let composed;
    try {
      composed = composeModel({
        genreId: genre,
        featureIds: feats,
        kb,
        levelModel: flag("level-model"),
        channel: flag("channel"),
      });
    } catch (e) {
      console.error(`[compose] ${e.message}`);
      return 1;
    }
    console.log(renderComposeReport(composed));
    const dest = flag("out") ?? join(flag("root") ?? ".", ECONOMY_MODEL);
    if (fsLike.existsSync(dest) && !has("force")) {
      console.error(
        `\n${dest} already exists — Civi single-writes it. Re-run with --force to replace it, or --out <path>.`,
      );
      return 1;
    }
    fsLike.mkdirSync(dirname(dest), { recursive: true });
    fsLike.writeFileSync(dest, `${JSON.stringify(composed.model, null, 2)}\n`);
    console.log(`\nwrote ${dest}`);
    console.log(
      "next: node .playdreams/scripts/economy-review.mjs --export   # validate + simulate + export",
    );
    return 0;
  }
  if (verb === "add-feature") {
    const feature = flag("feature");
    const root = flag("root") ?? ".";
    const modelPath = flag("model") ?? join(root, ECONOMY_MODEL);
    if (!fsLike.existsSync(modelPath)) {
      console.error(`no economy model at ${modelPath} — compose one first.`);
      return 1;
    }
    const model = JSON.parse(fsLike.readFileSync(modelPath, "utf8"));
    const r = applyFeature({ model, featureId: feature, genreId: flag("genre"), kb });
    console.log(renderApplyReport(feature, r));
    const proposed = modelPath.replace(/\.json$/, ".proposed.json");
    fsLike.writeFileSync(proposed, `${JSON.stringify(r.proposal, null, 2)}\n`);
    console.log(
      `\nwrote proposal ${proposed} (economy-model.json untouched — Civi single-writes it)`,
    );
    if (has("apply")) {
      // Refuse a conflicting / non-applicable proposal: model untouched, proposal kept for inspection, exit 1 (§1).
      if (r.conflicts.length || r.applicable === false) {
        const why = r.conflicts.length
          ? `conflicts with present feature(s): ${r.conflicts.join(", ")}`
          : "not applicable to the model's level model";
        console.error(
          `\nREFUSED --apply: ${why}. ${modelPath} left untouched — inspect ${proposed}.`,
        );
        return 1;
      }
      fsLike.writeFileSync(modelPath, `${JSON.stringify(r.proposal, null, 2)}\n`);
      console.log(`applied to ${modelPath}`);
      console.log("next: node .playdreams/scripts/economy-review.mjs --export");
    }
    return 0;
  }
  console.error(
    "usage: economy-compose.mjs compose --genre <id> [--features a,b,c] [--level-model <m>] [--channel <c>] [--out <p>] [--force]\n" +
      "       economy-compose.mjs add-feature --feature <id> [--genre <id>] [--apply]\n" +
      "       economy-compose.mjs resolve --genre <id>",
  );
  return 2;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(cli(process.argv.slice(2)));
