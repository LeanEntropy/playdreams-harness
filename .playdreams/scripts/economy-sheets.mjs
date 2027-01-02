#!/usr/bin/env node
// economy-sheets — zero-dep glue for the Google Sheets round-trip (plan S1). The Drive MCP lives
// ONLY in the main interactive session, so this module NEVER talks to Google: it prepares
// everything up to that boundary and reconciles everything after it (the exact MCP call sequence
// lives in the economy-sheets-sync skill). Push: `plan-push` freshness-checks the CSV bundle and
// emits the per-table upload plan the skill turns into create_file calls (one Google Sheet per
// table, in a NEW versioned Drive folder — the MCP has no update/delete); `record-push` stamps the
// sync manifest (folder id, per-table file ids, per-table content hashes). Pull: `status` lists the
// tracked file ids + local drift; `pull-write` decodes a downloaded Sheet's CSV export (base64),
// sanity-checks the header, and lock-safe-writes it into the bundle — after which economy-review.mjs
// previews the field-level delta (--dry-run default) exactly as for hand edits. One optional config
// var in the single `.env`: ECONOMY_SHEETS_PARENT_ID — the Drive folder pushes land under.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCsv } from "./csv-codec.mjs";
import { csvEdited, readExportHashes } from "./economy-csv-hashes.mjs";
import { safeWrite } from "./economy-review.mjs";
import { INPUT_TABLES, TABLES } from "./economy-sheet.mjs";
import { SCHEMA_VERSION } from "./economy-validate.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import {
  ECONOMY_CSV_DIR,
  ECONOMY_MODEL,
  ECONOMY_RESULTS_DIR,
  ECONOMY_SHEETS_MANIFEST,
} from "./paths.mjs";

// Results tables travel on push as read-only context (titled results-*); they are NEVER pulled.
const RESULT_TABLES = ["verdict", "sensitivity", "timeline", "spend-pressure"];
// The two mime types the skill's create_file calls use (single-sourced here, asserted in tests).
export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const CSV_MIME = "text/csv";

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export function loadManifest(root = ".", fsLike = nodeFs) {
  const p = join(root, ECONOMY_SHEETS_MANIFEST);
  return fsLike.existsSync(p) ? JSON.parse(fsLike.readFileSync(p, "utf8")) : null;
}

// Push plan: requires a FRESH bundle — the model exists, every input CSV exists, and none is newer
// than the JSON (pending hand edits must be applied or discarded first, or the push would publish
// tables the model does not agree with). Results CSVs join as push-only extras when present.
export function planPush({
  root = ".",
  fsLike = nodeFs,
  env = process.env,
  now = new Date(),
} = {}) {
  const mPath = join(root, ECONOMY_MODEL);
  if (!fsLike.existsSync(mPath))
    return {
      ok: false,
      errors: [`no economy model at ${mPath} — author one first (economy-model-generation skill).`],
    };
  const modelMtime = fsLike.statSync(mPath).mtimeMs;
  const csvDir = join(root, ECONOMY_CSV_DIR);
  const hashes = readExportHashes(root, fsLike); // an edit is content vs the export, not mtime
  const errors = [];
  const tables = [];
  for (const name of INPUT_TABLES) {
    const p = join(csvDir, `${name}.csv`);
    if (!fsLike.existsSync(p)) {
      errors.push(
        `missing ${p} — regenerate the bundle first (node .playdreams/scripts/economy-review.mjs --export).`,
      );
      continue;
    }
    const text = fsLike.readFileSync(p, "utf8");
    const csvMtime = fsLike.statSync(p).mtimeMs;
    if (csvEdited({ table: name, text, hashes, csvMtime, modelMtime }))
      errors.push(
        `${name}.csv differs from the last export — pending edits; run economy-review.mjs (--apply or --export) before pushing.`,
      );
    tables.push({ name, title: name, csvPath: p });
  }
  if (errors.length) return { ok: false, errors };
  const extras = [];
  for (const name of RESULT_TABLES) {
    const p = join(root, ECONOMY_RESULTS_DIR, `${name}.csv`);
    if (fsLike.existsSync(p))
      extras.push({ name: `results-${name}`, title: `results-${name}`, csvPath: p });
  }
  const pushCount = (loadManifest(root, fsLike)?.pushCount ?? 0) + 1;
  return {
    ok: true,
    folderName: `economy-model v${pushCount} (${now.toISOString().slice(0, 10)})`,
    parentId: env.ECONOMY_SHEETS_PARENT_ID || null,
    folderMime: FOLDER_MIME,
    csvMime: CSV_MIME,
    schemaVersion: SCHEMA_VERSION,
    pushCount,
    tables,
    extras,
  };
}

// Stamp the sync manifest right after the main session's create_file calls. `files` maps every
// input-table name to its created Drive file id; `extras` (results-*) are recorded but never pulled.
export function recordPush({
  root = ".",
  fsLike = nodeFs,
  folderId,
  folderName = null,
  files = {},
  extras = {},
  now = new Date(),
} = {}) {
  if (!folderId)
    return { ok: false, errors: ["--folder-id is required (the created Drive folder's id)."] };
  const csvDir = join(root, ECONOMY_CSV_DIR);
  const errors = [];
  const tables = {};
  for (const name of INPUT_TABLES) {
    if (!files[name]) {
      errors.push(`missing --file ${name}=<fileId> (every input table must be pushed).`);
      continue;
    }
    const p = join(csvDir, `${name}.csv`);
    if (!fsLike.existsSync(p)) {
      errors.push(`missing ${p} — record-push must run against the bundle that was pushed.`);
      continue;
    }
    tables[name] = { fileId: files[name], sha256: sha256(fsLike.readFileSync(p, "utf8")) };
  }
  if (errors.length) return { ok: false, errors };
  const manifest = {
    version: 1,
    schemaVersion: SCHEMA_VERSION,
    folderId,
    folderName,
    pushedAt: now.toISOString(),
    pushCount: (loadManifest(root, fsLike)?.pushCount ?? 0) + 1,
    tables,
    extras,
  };
  const p = join(root, ECONOMY_SHEETS_MANIFEST);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, manifest, path: p };
}

// Manifest + drift: which local CSVs changed since the push (their Sheet is stale — re-push before
// asking the designer to edit; pulling over them is safe but shown loudly).
export function sheetsStatus({ root = ".", fsLike = nodeFs } = {}) {
  const manifest = loadManifest(root, fsLike);
  if (!manifest)
    return {
      pushed: false,
      messages: ["no sync manifest — nothing pushed yet (economy-sheets-sync skill, push flow)."],
    };
  const csvDir = join(root, ECONOMY_CSV_DIR);
  const tables = Object.entries(manifest.tables).map(([name, t]) => {
    const p = join(csvDir, `${name}.csv`);
    const drift = !fsLike.existsSync(p)
      ? "missing-local"
      : sha256(fsLike.readFileSync(p, "utf8")) === t.sha256
        ? "clean"
        : "local-changed";
    return { name, fileId: t.fileId, drift };
  });
  const { folderId, folderName, pushedAt, schemaVersion } = manifest;
  return { pushed: true, folderId, folderName, pushedAt, schemaVersion, tables };
}

// Land one downloaded Sheet export into the bundle. `content` is the base64 string
// download_file_content returns (pass text:true for raw CSV). Header sanity runs BEFORE any write;
// the full keyed import (duplicate ids, dot-decimal, schemaVersion) happens in economy-review.mjs.
export function pullWrite({ root = ".", fsLike = nodeFs, table, content, text = false } = {}) {
  if (!INPUT_TABLES.includes(table))
    return {
      ok: false,
      errors: [
        `unknown table "${table}" — pullable tables: ${INPUT_TABLES.join(", ")} (results-* sheets are push-only).`,
      ],
    };
  const csv = text
    ? String(content)
    : Buffer.from(String(content).replace(/\s+/g, ""), "base64").toString("utf8");
  const header = (parseCsv(csv).rows[0] ?? []).map((h) => h.trim());
  const key = TABLES[table].key;
  if (!header.includes(key))
    return {
      ok: false,
      errors: [
        `${table}: pulled CSV has no "${key}" column (header: ${header.join(", ") || "(empty)"}) — wrong file id, or the Sheet's header row was edited away.`,
      ],
    };
  const warnings = [];
  const p = join(root, ECONOMY_CSV_DIR, `${table}.csv`);
  const pushedSha = loadManifest(root, fsLike)?.tables?.[table]?.sha256;
  if (pushedSha && fsLike.existsSync(p) && sha256(fsLike.readFileSync(p, "utf8")) !== pushedSha)
    warnings.push(
      `${table}.csv changed locally since the push — overwriting with the Sheet version (the CSV is a regenerated projection; the JSON stays canonical until --apply).`,
    );
  fsLike.mkdirSync(dirname(p), { recursive: true });
  const w = safeWrite(fsLike, p, csv);
  return {
    ok: true,
    path: w.path,
    locked: w.locked,
    warnings,
    next: "node .playdreams/scripts/economy-review.mjs   # preview the delta; --apply to accept",
  };
}

// CLI: node .playdreams/scripts/economy-sheets.mjs <verb> [--root <dir>] [--json]
//   plan-push                                — the upload plan for the sync skill
//   record-push --folder-id <id> [--folder-name "…"] --file <table>=<fileId>… [--extra <name>=<id>…]
//   status                                   — manifest + local drift
//   pull-write --table <t> --in <file> [--text]  — land one downloaded Sheet export
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [verb, ...rest] = process.argv.slice(2);
  const flag = (n) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const root = flag("root") ?? ".";
  loadEnvOrExit(root);
  const json = rest.includes("--json");
  const finish = (r, lines) => {
    if (json) console.log(JSON.stringify(r, null, 2));
    else for (const l of [...lines(r), ...(r.errors ?? []), ...(r.warnings ?? [])]) console.log(l);
    process.exit(r.ok === false ? 1 : 0);
  };
  if (verb === "plan-push")
    finish(planPush({ root }), (r) =>
      r.ok
        ? [
            `push plan: folder "${r.folderName}"${r.parentId ? ` under ${r.parentId}` : " (Drive root)"}`,
            ...[...r.tables, ...r.extras].map((t) => `  ${t.title}  <- ${t.csvPath}`),
            "next: follow the economy-sheets-sync skill (main session — Drive MCP).",
          ]
        : [],
    );
  else if (verb === "record-push") {
    const files = {};
    const extras = {};
    for (let i = 0; i < rest.length; i++) {
      const bag = rest[i] === "--file" ? files : rest[i] === "--extra" ? extras : null;
      if (!bag) continue;
      const [name, id] = String(rest[i + 1]).split("=");
      bag[name] = id;
    }
    finish(
      recordPush({
        root,
        folderId: flag("folder-id"),
        folderName: flag("folder-name"),
        files,
        extras,
      }),
      (r) => (r.ok ? [`manifest written: ${r.path} (folder ${r.manifest.folderId})`] : []),
    );
  } else if (verb === "status")
    finish(sheetsStatus({ root }), (r) =>
      r.pushed
        ? [
            `pushed ${r.pushedAt} -> "${r.folderName}" (${r.folderId})`,
            ...r.tables.map((t) => `  ${t.name}  ${t.fileId}  ${t.drift}`),
          ]
        : r.messages,
    );
  else if (verb === "pull-write") {
    const inFile = flag("in");
    if (!flag("table") || !inFile) {
      console.error("usage: economy-sheets.mjs pull-write --table <t> --in <file> [--text]");
      process.exit(2);
    }
    finish(
      pullWrite({
        root,
        table: flag("table"),
        content: nodeFs.readFileSync(inFile, "utf8"),
        text: rest.includes("--text"),
      }),
      (r) =>
        r.ok ? [`wrote ${r.path}${r.locked ? " (target locked — .new sibling)" : ""}`, r.next] : [],
    );
  } else {
    console.error("usage: economy-sheets.mjs plan-push|record-push|status|pull-write [--json] …");
    process.exit(2);
  }
}
