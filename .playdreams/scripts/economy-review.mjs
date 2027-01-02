#!/usr/bin/env node
// economy-review — the round-trip loop over the economy artifacts (plan §2 steps 1-6):
//   detect+preview CSV edits (per-file content vs the last export's hash; field-level delta; --dry-run is the
//   DEFAULT — nothing is written; additions/deletions are always shown, never inferred silently)
//   -> apply (--apply required) -> validate (economy-validate; errors exit 1 before simulation)
//   -> simulate (solvencyVerdict, pure) -> export, ONLY under --export (input CSVs + results
//   CSVs + SVG charts; a Windows-locked target — Excel holds exclusive locks on open CSVs — falls back to a `.new.*`
//   sibling with a warning) -> print the verdict. Exit 0 = findings, not failures (offer semantics,
//   motion-verdict shape) · 1 = real error · 2 = usage. Telemetry + ledger updates are best-effort.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { toCsv } from "./csv-codec.mjs";
import { auditChannel, renderChannelAudit } from "./economy-compose-audit.mjs";
import { csvEdited, csvHash, readExportHashes, recordExportHashes } from "./economy-csv-hashes.mjs";
import { loadKb } from "./economy-kb.mjs";
import { chartFiles, resultsTables } from "./economy-results.mjs";
import {
  applyDelta,
  computeDelta,
  formatDelta,
  INPUT_TABLES,
  modelToTables,
  tableFromCsv,
} from "./economy-sheet.mjs";
import { ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";
import {
  ECONOMY_CHARTS_DIR,
  ECONOMY_CSV_DIR,
  ECONOMY_MODEL,
  ECONOMY_RESULTS_DIR,
  HARNESS_ROOT,
} from "./paths.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

// Write with the Windows-open-handle fallback: a locked target gets a `.new.*` sibling instead of
// failing the run (Excel holds an exclusive lock on open CSVs and workbooks alike).
export function safeWrite(fsLike, path, content) {
  try {
    fsLike.writeFileSync(path, content);
    return { path, locked: false };
  } catch (err) {
    if (!["EBUSY", "EPERM", "EACCES", "ETXTBSY"].includes(err?.code)) throw err;
    const fallback = /\.[^./\\]+$/.test(path)
      ? path.replace(/(\.[^./\\]+)$/, ".new$1")
      : `${path}.new`;
    fsLike.writeFileSync(fallback, content);
    return { path: fallback, locked: true };
  }
}

// Best-effort side channels — never fail the review run.
async function recordRun(verdict, deps) {
  try {
    const t = deps.telemetry ?? (await import("./telemetry.mjs")).appendEvent;
    t("economy", {
      verdict: verdict.verdict,
      segments: Object.keys(verdict.perSegment).length,
      horizon: verdict.assumptions.horizonDays,
    });
  } catch {
    /* telemetry is optional */
  }
  try {
    const ss = deps.scopeState ?? (await import("./scope-state.mjs"));
    const state = ss.loadState?.();
    if (state && ss.setEconomyVerdict) {
      const worst = verdict.findings[0];
      ss.saveState(
        ss.setEconomyVerdict(state, {
          verdict: verdict.verdict,
          segment: worst?.segment,
          day: worst?.at?.day,
        }),
      );
    }
  } catch {
    /* ledger update is optional */
  }
}

// The full loop. Pure-ish: fsLike/telemetry/scope-state injectable; returns a structured result.
// The bundle is written only under `exportBundle` (--export); the telemetry row and the ledger
// verdict only when `root` IS the project and the model is ITS model (a scratch --root or a
// what-if --model never stamps the real ledger).
export async function runReview({
  root = ".",
  modelPath,
  apply = false,
  exportBundle = false,
  projectRoot = HARNESS_ROOT,
  horizon,
  fsLike = nodeFs,
  deps = {},
} = {}) {
  const mPath = modelPath ?? join(root, ECONOMY_MODEL);
  if (!fsLike.existsSync(mPath))
    return {
      status: "absent",
      messages: [
        `no economy model at ${mPath} — author one via the economy-model-generation skill (Civi owns it).`,
      ],
    };
  let model = JSON.parse(fsLike.readFileSync(mPath, "utf8"));
  const csvDir = join(root, ECONOMY_CSV_DIR);
  const modelMtime = fsLike.statSync(mPath).mtimeMs;

  // 1. Detect: parse only the input CSVs whose CONTENT differs from what the last export wrote
  // (economy-csv-hashes.mjs; per-file, so a stale file — even one a checkout made newer than the
  // JSON — can never silently revert a direct JSON edit). No recorded hash: the mtime rule.
  const csvTables = {};
  const absorbed = {};
  const hashes = readExportHashes(root, fsLike);
  for (const name of INPUT_TABLES) {
    const p = join(csvDir, `${name}.csv`);
    if (!fsLike.existsSync(p)) continue;
    const text = fsLike.readFileSync(p, "utf8");
    const csvMtime = fsLike.statSync(p).mtimeMs;
    if (!csvEdited({ table: name, text, hashes, csvMtime, modelMtime })) continue;
    csvTables[name] = tableFromCsv(text);
    absorbed[name] = csvHash(text);
  }
  const delta = computeDelta(model, csvTables);
  if (delta.errors.length) return { status: "error", messages: delta.errors, delta };
  const pending = delta.changes.length > 0;
  const messages = [];
  if (pending) {
    messages.push(`CSV edits detected (${delta.changes.length} change(s)):`, ...formatDelta(delta));
  } else if (delta.warnings.length) messages.push(...formatDelta(delta));

  // 2. Apply — only under --apply. A pending delta without --apply is a DRY RUN: the proposed
  // model is simulated (so the preview shows what the edits would do) but NOTHING is written.
  const dryRun = pending && !apply;
  if (pending && apply) {
    model = applyDelta(model, delta.changes);
    fsLike.writeFileSync(mPath, `${JSON.stringify(model, null, 2)}\n`);
    recordExportHashes(root, absorbed, fsLike); // applied: these CSVs now match the model
    messages.push(`applied ${delta.changes.length} change(s) to ${mPath}`);
  } else if (dryRun) {
    messages.push("DRY RUN (default): nothing written — re-run with --apply to accept the delta.");
  }
  const simModel = dryRun ? applyDelta(model, delta.changes) : model;

  // 3. Validate — field-level errors exit before simulation.
  const schema = JSON.parse(fsLike.readFileSync(ECONOMY_SCHEMA, "utf8"));
  const v = validateEconomyModel(simModel, schema);
  for (const w of v.warnings) messages.push(`warn: ${w}`);
  if (!v.ok) return { status: "invalid", messages: [...messages, ...v.errors], delta };

  // 3b. Genre-aware channel audit — static over the model, KB loaded fail-open (absent KB →
  // classification-only, no genre flags). Advisory; never gates the run.
  const channelAudit = auditChannel(simModel, loadKb({ fsLike }).kb);
  messages.push(renderChannelAudit(channelAudit));

  // 4. Simulate (pure, deterministic; includes the sensitivity pass).
  const verdict = solvencyVerdict(simModel, horizon !== undefined ? { horizonDays: horizon } : {});

  // 5. Export — regenerate the bundle + results + charts, only when asked (--export). Skipped
  // entirely on a dry run so the designer's edited CSVs are never clobbered before --apply.
  const written = [];
  const locked = [];
  if (exportBundle && !dryRun) {
    const track = (r) => {
      written.push(r.path);
      if (r.locked) locked.push(r.path);
    };
    fsLike.mkdirSync(join(root, ECONOMY_RESULTS_DIR), { recursive: true });
    fsLike.mkdirSync(join(root, ECONOMY_CHARTS_DIR), { recursive: true });
    const tables = modelToTables(model);
    const exported = {};
    for (const [name, t] of Object.entries(tables)) {
      const csv = toCsv([t.header, ...t.rows]);
      const w = safeWrite(fsLike, join(csvDir, `${name}.csv`), csv);
      track(w);
      if (!w.locked) exported[name] = csvHash(csv); // a locked target kept its old content
    }
    recordExportHashes(root, exported, fsLike);
    for (const [name, rows] of Object.entries(resultsTables(verdict, model)))
      track(safeWrite(fsLike, join(root, ECONOMY_RESULTS_DIR, `${name}.csv`), toCsv(rows)));
    for (const c of chartFiles(verdict, model))
      track(safeWrite(fsLike, join(root, ECONOMY_CHARTS_DIR, c.name), c.svg));
    // Rewrite the canonical JSON LAST so it is newest on disk (a freshly regenerated bundle never
    // reads as "pending edits" on the next run).
    fsLike.writeFileSync(mPath, `${JSON.stringify(model, null, 2)}\n`);
    messages.push(`exported ${written.length} file(s) under ${join(root, "docs", "economy")}`);
    for (const p of locked)
      messages.push(
        `! locked (open in a spreadsheet app?): wrote ${p} — close the file and re-run.`,
      );
  } else if (!dryRun)
    messages.push("bundle not exported (add --export to regenerate docs/economy)");
  const projectModel = resolve(mPath) === resolve(projectRoot, ECONOMY_MODEL);
  if (!dryRun && resolve(root) === resolve(projectRoot) && projectModel)
    await recordRun(verdict, deps);
  return { status: "ok", dryRun, pending, delta, verdict, channelAudit, written, locked, messages };
}

// CLI: node .playdreams/scripts/economy-review.mjs [--root <dir>] [--model <path>] [--apply]
//        [--dry-run] [--export] [--horizon N] [--json]
// --dry-run is the DEFAULT when CSV edits are pending; only --export writes the docs/economy bundle.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const horizon = flag("horizon");
  if (horizon !== undefined && !(Number(horizon) >= 1)) {
    console.error(
      "usage: economy-review.mjs [--root <dir>] [--model <path>] [--apply] [--export] [--horizon N>=1] [--json]",
    );
    process.exit(2);
  }
  runReview({
    root: flag("root") ?? ".",
    modelPath: flag("model"),
    apply: argv.includes("--apply"),
    exportBundle: argv.includes("--export"),
    horizon: horizon !== undefined ? Number(horizon) : undefined,
  }).then(
    (r) => {
      for (const m of r.messages) console.log(m);
      if (r.status === "ok") {
        if (argv.includes("--json")) console.log(JSON.stringify(r.verdict, null, 2));
        else {
          console.log(`verdict: ${r.verdict.verdict}`);
          console.log(r.verdict.summary);
        }
        process.exit(0);
      }
      process.exit(r.status === "absent" ? 0 : 1);
    },
    (err) => {
      console.error(`[economy-review] ${err?.message ?? err}`);
      process.exit(1);
    },
  );
}
