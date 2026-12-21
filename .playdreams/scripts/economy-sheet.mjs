// economy-sheet — the keyed-table model between economy-model.json (canonical, Civi single-writes)
// and the CSV bundle docs/economy/csv/ (a regenerated, gitignored projection — the designer's edit
// surface in Excel/Sheets/LibreOffice). One CSV per input table, header row + a stable key column;
// import locates by table + header + key so row order/insertion never matters; unknown columns
// warn; duplicate ids hard-error; the assumptions table carries the schemaVersion stamp (mismatch
// hard-errors with the regenerate hint). Benchmark cells serialize as "<value>" or
// "<value> @genre-guide|direct|assumption" (bare = assumption); JSON-side notes survive value-only
// edits. Numbers are dot-decimal ONLY — comma-decimal or date-like cells hard-error with the exact
// fix. Table defs + cell codec + flattening live in economy-tables.mjs (T3 split); pure
// rows-in/rows-out here; file I/O lives in economy-review.mjs.
import { parseCsv } from "./csv-codec.mjs";
import {
  ASSUMPTION_PATHS,
  BYTIER,
  COLLECTIONS,
  carryNote,
  decodeCell,
  encodeCell,
  ensureCollection,
  entityToFlat,
  flatToEntity,
  getPath,
  INPUT_TABLES,
  isSchedule,
  setFlatField,
  setPath,
  T,
  TABLES,
} from "./economy-tables.mjs";
import { SCHEMA_VERSION } from "./economy-validate.mjs";

export { decodeCell, encodeCell, entityToFlat, flatToEntity, INPUT_TABLES, setFlatField, TABLES };

// -- model -> tables (export) ----------------------------------------------------------------------
export function modelToTables(model) {
  const out = {};
  const dyn = (model.segments ?? []).map((s) => `adoption.${s.id}`);
  for (const [name, def] of Object.entries(TABLES)) {
    if (name === "assumptions") continue;
    const cols = [...Object.keys(def.cols), ...(name === "faucets" ? dyn : [])];
    const rows = (COLLECTIONS[name](model) ?? []).map((e) => {
      const flat = entityToFlat(name, e, dyn);
      return cols.map((c) => encodeCell(flat[c]));
    });
    out[name] = { header: cols, rows };
  }
  const arows = [["schemaVersion", String(model.version ?? SCHEMA_VERSION)]];
  for (const [key, path] of Object.entries(ASSUMPTION_PATHS)) {
    const v = getPath(model, path);
    if (v !== undefined) arows.push([key, encodeCell(v)]);
  }
  out.assumptions = { header: ["key", "value"], rows: arows };
  return out;
}

// -- CSV text -> {header, records} -----------------------------------------------------------------
export function tableFromCsv(text) {
  const { rows } = parseCsv(text);
  if (!rows.length) return { header: [], records: [] };
  const header = rows[0].map((h) => h.trim());
  const records = rows
    .slice(1)
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
  return { header, records };
}

// -- delta (import preview) -------------------------------------------------------------------------
// csvTables: { tableName: {header, records} } for the files present on disk (a missing file skips
// its table — it never mass-deletes). Returns { changes, warnings, errors }; additions and deletions
// are explicit ops, shown in the preview, and land only under --apply — never inferred silently.
export function computeDelta(model, csvTables) {
  const changes = [];
  const warnings = [];
  const errors = [];
  for (const [name, tab] of Object.entries(csvTables)) {
    const def = TABLES[name];
    const file = `${name}.csv`;
    if (!def) {
      warnings.push(`${file}: unknown table (ignored)`);
      continue;
    }
    if (name === "assumptions") {
      assumptionsDelta(model, tab, { changes, warnings, errors });
      continue;
    }
    const dynamicCols = def.dynamicPrefix
      ? tab.header.filter((h) => h.startsWith(def.dynamicPrefix))
      : [];
    const known = new Set([...Object.keys(def.cols), ...dynamicCols]);
    for (const h of tab.header)
      if (!known.has(h)) warnings.push(`${file}: unknown column "${h}" (ignored)`);
    if (!tab.header.includes(def.key)) {
      errors.push(`${file}: missing key column "${def.key}"`);
      continue;
    }
    const colsInFile = tab.header.filter((h) => known.has(h));
    const decoded = new Map();
    for (const rec of tab.records) {
      const key = String(rec[def.key] ?? "").trim();
      if (!key) {
        errors.push(`${file}: a row has an empty "${def.key}" (the key column)`);
        continue;
      }
      if (decoded.has(key)) {
        errors.push(`${file}: duplicate id "${key}" — keyed import requires unique ids.`);
        continue;
      }
      const flat = {};
      for (const col of colsInFile) {
        const type = def.cols[col] ?? T.BM; // dynamic adoption columns are benchmarks
        try {
          flat[col] = decodeCell(rec[col], type, `${file} row "${key}" col ${col}`);
        } catch (e) {
          errors.push(e.message);
        }
      }
      decoded.set(key, flat);
    }
    const modelByKey = new Map(
      (COLLECTIONS[name](model) ?? []).map((e) => [
        encodeCell(entityToFlat(name, e, dynamicCols)[def.key]),
        e,
      ]),
    );
    for (const [key, flat] of decoded) {
      const old = modelByKey.get(key);
      if (!old) {
        changes.push({ op: "add", table: name, key, entity: flatToEntity(name, flat) });
        continue;
      }
      const oldFlat = entityToFlat(name, old, dynamicCols);
      for (const col of colsInFile) {
        if (col === def.key) continue;
        const from = oldFlat[col];
        const to = flat[col];
        // A {byTier:[...]} schedule is JSON-authored: its cell is the (byTier) sentinel. Ignore-and-
        // preserve — a schedule model value (or a sentinel cell) is never touched by a CSV edit, so a
        // hand-edit of that cell can't strip or corrupt the schedule (warned when a real edit is seen).
        if (isSchedule(from) || to === BYTIER) {
          if (isSchedule(from) && to !== BYTIER)
            warnings.push(
              `${file} row "${key}" col ${col}: a (byTier) schedule is edited in the JSON — cell change ignored (schedule preserved).`,
            );
          continue;
        }
        if (encodeCell(from) === encodeCell(to)) continue;
        changes.push({ op: "modify", table: name, key, field: col, from, to: carryNote(from, to) });
      }
    }
    for (const key of modelByKey.keys())
      if (!decoded.has(key)) changes.push({ op: "delete", table: name, key });
  }
  return { changes, warnings, errors };
}

function assumptionsDelta(model, tab, { changes, warnings, errors }) {
  const file = "assumptions.csv";
  const seen = new Set();
  for (const rec of tab.records) {
    const key = String(rec.key ?? "").trim();
    if (!key) continue;
    if (seen.has(key)) {
      errors.push(`${file}: duplicate key "${key}" — keyed import requires unique keys.`);
      continue;
    }
    seen.add(key);
    if (key === "schemaVersion") {
      if (Number(rec.value) !== SCHEMA_VERSION)
        errors.push(
          `${file}: schemaVersion mismatch (bundle says ${rec.value}, this harness expects ${SCHEMA_VERSION}) — regenerate the bundle (node .playdreams/scripts/economy-review.mjs --export).`,
        );
      continue;
    }
    const path = ASSUMPTION_PATHS[key];
    if (!path) {
      warnings.push(`${file}: unknown key "${key}" (ignored)`);
      continue;
    }
    let to;
    try {
      to = decodeCell(rec.value, T.ANY, `${file} row "${key}" col value`);
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    const from = getPath(model, path);
    if (encodeCell(from) !== encodeCell(to))
      changes.push({
        op: "modify",
        table: "assumptions",
        key,
        field: "value",
        from,
        to: carryNote(from, to),
      });
  }
}

// -- apply + preview --------------------------------------------------------------------------------
export function applyDelta(model, changes) {
  const next = structuredClone(model);
  for (const ch of changes) {
    if (ch.table === "assumptions") {
      setPath(next, ASSUMPTION_PATHS[ch.key], ch.to);
      continue;
    }
    const def = TABLES[ch.table];
    const collection = ensureCollection(next, ch.table);
    const idx = collection.findIndex(
      (e) => encodeCell(entityToFlat(ch.table, e)[def.key]) === ch.key,
    );
    if (ch.op === "add") collection.push(ch.entity);
    else if (ch.op === "delete") {
      if (idx >= 0) collection.splice(idx, 1);
    } else if (idx >= 0) setFlatField(ch.table, collection[idx], ch.field, ch.to);
  }
  return next;
}

export function formatDelta({ changes, warnings }) {
  const lines = [];
  const cell = (v) => encodeCell(v) || "(unset)";
  for (const ch of changes) {
    if (ch.op === "add") lines.push(`+ ${ch.table}.${ch.key}`);
    else if (ch.op === "delete") lines.push(`- ${ch.table}.${ch.key}`);
    else lines.push(`~ ${ch.table}.${ch.key}.${ch.field} ${cell(ch.from)} -> ${cell(ch.to)}`);
  }
  for (const w of warnings) lines.push(`! ${w}`);
  return lines;
}
