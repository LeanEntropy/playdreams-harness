#!/usr/bin/env node
// balancing-validate — the hard gate over docs/balancing.csv (the committed source of truth for a
// game's tuned parameter VALUES; the GDD holds the systems, this holds the numbers). Decidable rules
// only (doctrine Non-negotiable #8): the file exists and parses, the base header is present, every
// row keys uniquely on system+parameter, and numeric/bool cells obey the SAME number discipline the
// economy CSV surface enforces — dot-decimal only, no comma-decimals, no date-like autoformatted
// cells (reused verbatim from economy-cell-codec.mjs via decodeCell, so the two surfaces never drift).
// Pure validateBalancing(text) -> { ok, errors[], warnings[], rows }; the thin CLI reads the file,
// reports through verdict.mjs (absent file => absent, empty sheet => unverifiable — never a vacuous
// pass), and degrades gracefully when the sheet is not there.
//   node .playdreams/scripts/balancing-validate.mjs [--file docs/balancing.csv] [--json <out>]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCsv } from "./csv-codec.mjs";
import { decodeCell, T } from "./economy-cell-codec.mjs";
import { absent, nonEmpty, report, verdict } from "./verdict.mjs";

// The BASE header, keyed by system+parameter. `notes` is part of the base template (the seeder
// always writes the column) even though a row may leave its cell empty; min/max/source/feature are
// optional and never required by the gate. Exported so balancing-seed.mjs writes the same header —
// one definition, no drift.
export const BASE_HEADER = ["system", "parameter", "value", "unit", "type", "notes"];
export const OPTIONAL_COLUMNS = ["min", "max", "source", "feature"];
export const ROW_TYPES = ["int", "float", "bool", "enum", "string"];
export const SOURCES = ["design", "genre-guide", "assumption", "observed"];

const KNOWN = new Set([...BASE_HEADER, ...OPTIONAL_COLUMNS]);

// A numeric cell must pass the economy surface's dot-decimal / no-dates discipline; an int must also
// be whole. `at` is the "row 'key' col X" locator decodeCell puts in its thrown message.
function checkNumeric({ raw, type, at, errors }) {
  try {
    const n = decodeCell(raw, T.NUM, at); // throws on comma-decimal, date-like, or non-number
    if (n === undefined) return; // empty cell — required-ness is enforced separately
    if (type === "int" && !Number.isInteger(n))
      errors.push(`${at}: "${raw}" is typed int but is not a whole number.`);
  } catch (e) {
    errors.push(e.message);
  }
}

// Pure: validate the CSV text of a balancing sheet. Returns { ok, errors, warnings, rows }.
export function validateBalancing(text) {
  const errors = [];
  const warnings = [];
  const { rows } = parseCsv(text);
  if (!rows.length)
    return { ok: false, errors: ["the sheet is empty (no header row)."], warnings, rows: [] };

  const header = rows[0].map((h) => h.trim());
  const missing = BASE_HEADER.filter((h) => !header.includes(h));
  if (missing.length)
    errors.push(
      `missing required header column(s): ${missing.join(", ")} (base header is ${BASE_HEADER.join(",")}).`,
    );
  for (const h of header)
    if (h && !KNOWN.has(h)) warnings.push(`unknown column "${h}" (ignored by the gate).`);

  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const seen = new Set();
  const records = [];
  rows.slice(1).forEach((r, i) => {
    // Skip a fully-blank line (parseCsv already drops single-empty rows; a wider blank is tolerated).
    if (r.every((c) => String(c ?? "").trim() === "")) return;
    const cell = (name) => (idx[name] != null ? String(r[idx[name]] ?? "").trim() : "");
    const system = cell("system");
    const parameter = cell("parameter");
    const rowNo = i + 2; // 1-based, +1 for the header row
    const where = parameter || system ? `${system}.${parameter}` : `row ${rowNo}`;
    if (!system) errors.push(`row ${rowNo}: empty "system" (required).`);
    if (!parameter) errors.push(`row ${rowNo}: empty "parameter" (required).`);
    if (system && parameter) {
      const key = `${system}\u0000${parameter}`;
      if (seen.has(key))
        errors.push(`duplicate key "${system}+${parameter}" — system+parameter must be unique.`);
      seen.add(key);
    }
    const value = cell("value");
    const type = cell("type");
    if (value === "") errors.push(`${where}: empty "value" (required).`);
    if (type === "") errors.push(`${where}: empty "type" (required).`);
    else if (!ROW_TYPES.includes(type))
      errors.push(`${where}: unknown type "${type}" (allowed: ${ROW_TYPES.join(", ")}).`);
    if (cell("unit") === "" && idx.unit == null) {
      /* unit column absent already reported by the header check */
    }
    if (type === "int" || type === "float") {
      checkNumeric({ raw: value, type, at: `${where} col value`, errors });
      if (cell("min")) checkNumeric({ raw: cell("min"), type, at: `${where} col min`, errors });
      if (cell("max")) checkNumeric({ raw: cell("max"), type, at: `${where} col max`, errors });
    } else if (type === "bool") {
      try {
        decodeCell(value, T.BOOL, `${where} col value`);
      } catch (e) {
        errors.push(e.message);
      }
    }
    const source = cell("source");
    if (source && !SOURCES.includes(source))
      warnings.push(`${where}: unknown source "${source}" (allowed: ${SOURCES.join(", ")}).`);
    records.push({ system, parameter, value, type });
  });

  return { ok: errors.length === 0, errors, warnings, rows: records };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const file = flag("file") ?? "docs/balancing.csv";
  const jsonOut = flag("json");
  let v;
  let payload;
  if (!existsSync(file)) {
    v = absent(`no balancing sheet at ${file} — seed it with balancing-seed.mjs`, {
      of: 0,
      unit: "balancing sheet(s)",
      subject: file,
    });
    payload = { ok: false, errors: [`${file} not found`], warnings: [], rows: [] };
  } else {
    const r = validateBalancing(readFileSync(file, "utf8"));
    payload = r;
    const empty = nonEmpty(r.rows.length, "balancing row(s)", `${file} has a header but no rows`);
    if (empty) v = empty;
    else if (r.ok)
      v = verdict({
        status: "pass",
        checked: r.rows.length,
        of: r.rows.length,
        unit: "balancing row(s)",
        subject: file,
        detail: r.warnings.length ? `${r.warnings.length} warning(s)` : undefined,
      });
    else
      v = verdict({
        status: "fail",
        checked: r.rows.length,
        of: r.rows.length,
        unit: "balancing row(s)",
        subject: file,
        detail: `${r.errors.length} error(s): ${r.errors.slice(0, 6).join("; ")}${r.errors.length > 6 ? " …" : ""}`,
      });
  }
  if (jsonOut) {
    mkdirSync(dirname(jsonOut), { recursive: true });
    writeFileSync(jsonOut, JSON.stringify({ status: v.status, ...payload }, null, 2) + "\n");
  }
  process.exit(report("balancing-validate", v));
}
