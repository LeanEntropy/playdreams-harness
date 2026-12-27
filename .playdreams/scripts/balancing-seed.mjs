#!/usr/bin/env node
// balancing-seed — create or extend docs/balancing.csv, the committed source of truth for a game's
// tuned parameter VALUES. Every route that creates a GDD also creates this base sheet: the GDD names
// the parameters a mechanic exposes and how they relate, the sheet holds the numbers. This is a
// WRITER, not a gate — it never clobbers existing rows (merge by system+parameter key) and is safe to
// re-run. On write it also records, best-effort, that this project is "under the balancing rule"
// (scope-state balancing.required) so the turn-end gate enforces emission for NEW GDDs while leaving
// grandfathered projects untouched.
//   node .playdreams/scripts/balancing-seed.mjs                       # ensure the base header exists
//   node .playdreams/scripts/balancing-seed.mjs --param "movement:player_jump_height:3:tiles:float:must exceed enemy_dash_range"
//   node .playdreams/scripts/balancing-seed.mjs --from-gdd            # OPT-IN: extract seed rows from docs/GDD.md + docs/features/*.md
//   node .playdreams/scripts/balancing-seed.mjs [--file docs/balancing.csv] [--json <out>]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BASE_HEADER, OPTIONAL_COLUMNS } from "./balancing-validate.mjs";
import { parseCsv, toCsv } from "./csv-codec.mjs";

const ALL_COLUMNS = [...BASE_HEADER, ...OPTIONAL_COLUMNS];

// Parse "system:parameter:value:unit:type[:notes]" — notes (the 6th field) keeps any trailing colons.
export function parseParamSpec(spec) {
  const parts = String(spec).split(":");
  if (parts.length < 5)
    throw new Error(`--param needs at least system:parameter:value:unit:type (got "${spec}")`);
  const [system, parameter, value, unit, type, ...rest] = parts;
  const row = {
    system: system.trim(),
    parameter: parameter.trim(),
    value: value.trim(),
    unit: unit.trim(),
    type: type.trim(),
  };
  if (rest.length) row.notes = rest.join(":").trim();
  return row;
}

// Read the sheet at `file` into { header, rows: [{col: val}] }. Missing file => base header, no rows.
function readSheet(file) {
  if (!existsSync(file)) return { header: [...BASE_HEADER], records: [] };
  const { rows } = parseCsv(readFileSync(file, "utf8"));
  if (!rows.length) return { header: [...BASE_HEADER], records: [] };
  const header = rows[0].map((h) => h.trim());
  const records = rows
    .slice(1)
    .filter((r) => !r.every((c) => String(c ?? "").trim() === ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, String(r[i] ?? "")])));
  return { header, records };
}

// Merge new rows into the sheet by system+parameter — existing rows are never overwritten. Returns
// { header, records, added, skipped }.
export function mergeRows(sheet, newRows) {
  const header = sheet.header.length ? [...sheet.header] : [...BASE_HEADER];
  // Ensure the base columns are all present (a legacy sheet may pre-date one).
  for (const c of BASE_HEADER) if (!header.includes(c)) header.push(c);
  const key = (row) => `${(row.system ?? "").trim()}\u0000${(row.parameter ?? "").trim()}`;
  const have = new Set(sheet.records.map(key));
  const records = [...sheet.records];
  let added = 0;
  const skipped = [];
  for (const row of newRows) {
    const k = key(row);
    if (!row.system || !row.parameter || have.has(k)) {
      if (row.system && row.parameter && have.has(k))
        skipped.push(`${row.system}+${row.parameter}`);
      continue;
    }
    // Add any non-base column this row introduces (e.g. source) to the header.
    for (const c of Object.keys(row))
      if (!header.includes(c) && ALL_COLUMNS.includes(c)) header.push(c);
    records.push(row);
    have.add(k);
    added++;
  }
  return { header, records, added, skipped };
}

function serialize({ header, records }) {
  const rows = [header, ...records.map((rec) => header.map((h) => rec[h] ?? ""))];
  return toCsv(rows);
}

// OPT-IN extraction: pull candidate seed rows out of docs/GDD.md + docs/features/*.md. Best-effort —
// value TABLES (a numeric column) become one row per data row; prose "<param> <number><unit>" lines
// become one row each. Everything extracted is source=assumption for the designer to correct; the
// point is that no number is silently lost when it leaves the prose.
export function extractFromDocs(docsDir = "docs") {
  const files = [];
  const gdd = join(docsDir, "GDD.md");
  if (existsSync(gdd)) files.push(gdd);
  const featuresDir = join(docsDir, "features");
  if (existsSync(featuresDir))
    for (const e of readdirSync(featuresDir))
      if (e.toLowerCase().endsWith(".md")) files.push(join(featuresDir, e));
  const rows = [];
  const slug = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
  const numRe = /^-?\d+(\.\d+)?$/;
  for (const f of files) {
    const system = slug(f.replace(/^.*[/\\]/, "").replace(/\.md$/i, "")) || "misc";
    for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
      // prose "jump height 3 tiles" / "coyote time: 6 frames"
      const m =
        /^[-*+]?\s*([A-Za-z][A-Za-z0-9 _-]{2,40}?)[:\s]+(-?\d+(?:\.\d+)?)\s*([A-Za-z%]{1,12})?\s*$/.exec(
          line.trim(),
        );
      if (m && numRe.test(m[2])) {
        rows.push({
          system,
          parameter: slug(m[1]),
          value: m[2],
          unit: (m[3] ?? "").trim(),
          type: m[2].includes(".") ? "float" : "int",
          source: "assumption",
        });
      }
    }
  }
  return rows;
}

async function stampRequired(file) {
  // Best-effort: mark the project "under the rule" so the turn-end gate enforces emission going
  // forward, and record an alternate sheet path when --file names one. Never fails the seed.
  try {
    const s = await import("./scope-state.mjs");
    const state = s.loadState();
    if (!state) return;
    const rel = file.replace(/\\/g, "/");
    const sheet = rel === "docs/balancing.csv" ? null : rel;
    s.saveState(s.setBalancingRequired(state, { sheet }));
  } catch {
    /* no ledger / not a harness project — the CSV still stands */
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flagAll = (n) =>
    argv.reduce((acc, a, i) => (a === `--${n}` ? [...acc, argv[i + 1]] : acc), []);
  const flag = (n) => flagAll(n)[0];
  const file = flag("file") ?? "docs/balancing.csv";
  const newRows = [];
  try {
    for (const spec of flagAll("param")) if (spec) newRows.push(parseParamSpec(spec));
  } catch (e) {
    console.error(`[balancing-seed] ${e.message}`);
    process.exit(2);
  }
  if (argv.includes("--from-gdd")) newRows.push(...extractFromDocs("docs"));

  const sheet = readSheet(file);
  const merged = mergeRows(sheet, newRows);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, serialize(merged));
  await stampRequired(file);

  const summary = {
    file,
    added: merged.added,
    skipped: merged.skipped,
    total: merged.records.length,
  };
  const jsonOut = flag("json");
  if (jsonOut) {
    mkdirSync(dirname(jsonOut), { recursive: true });
    writeFileSync(jsonOut, JSON.stringify(summary, null, 2) + "\n");
  }
  console.log(
    `[balancing-seed] ${file}: +${merged.added} row(s), ${merged.records.length} total` +
      (merged.skipped.length ? ` (${merged.skipped.length} already present)` : ""),
  );
  process.exit(0);
}
