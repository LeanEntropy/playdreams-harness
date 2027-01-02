#!/usr/bin/env node
// gdd-values-lint — "the GDD holds systems, not values" made decidable where it can be (doctrine
// Non-negotiable #8). The GDD (and docs/features/*.md) describes the parameters a mechanic exposes
// and how they relate; the tuned numbers live in docs/balancing.csv. A raw value TABLE in the GDD is
// exactly what belongs in the sheet, so it is a HARD fail. Prose "jump height 3 tiles" lines are a
// judgment call (illustrative example vs smuggled spec) so they are ADVISORY, left to review — the
// director's decision #2. Structured like gdd-provenance.mjs (section/line scan) and reports through
// verdict.mjs: no docs => absent, docs-but-no-tables is a clean pass over the files scanned.
//   node .playdreams/scripts/gdd-values-lint.mjs [--docs docs] [--json <out>]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { report, unverifiable, verdict } from "./verdict.mjs";

// A header cell that names a tuned value. Matched at the START of the trimmed cell so "cost (coins)"
// counts and "value proposition" does not.
const VALUE_COL_RE = /^(value|cost|price|hp|damage|amount)\b/i;
const NUM_RE = /^-?\d+(\.\d+)?$/;
const EXAMPLE_RE = /\b(example|illustrative|e\.g\.)\b/i;
const EXAMPLE_TAG_RE = /\(example\)/i;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const SEPARATOR_RE = /^\s*\|?[\s:|-]+\|?\s*$/;

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function markdownFiles(docsDir) {
  const out = [];
  const gdd = join(docsDir, "GDD.md");
  if (existsSync(gdd)) out.push(gdd);
  const featuresDir = join(docsDir, "features");
  if (existsSync(featuresDir) && statSync(featuresDir).isDirectory())
    for (const e of readdirSync(featuresDir).sort())
      if (e.toLowerCase().endsWith(".md")) out.push(join(featuresDir, e));
  return out;
}

// Scan ONE markdown file. Returns { hard: [...], advisory: [...] }.
export function scanMarkdown(md, file) {
  const hard = [];
  const advisory = [];
  const lines = md.split(/\r?\n/);
  let heading = "";
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      heading = h[1].trim();
      continue;
    }
    // A table: a header row, a separator row, then >=1 data rows.
    if (
      TABLE_ROW_RE.test(line) &&
      i + 1 < lines.length &&
      SEPARATOR_RE.test(lines[i + 1]) &&
      !SEPARATOR_RE.test(line)
    ) {
      const header = cells(line);
      const valueColIdx = header.findIndex((c) => VALUE_COL_RE.test(c));
      // Caption exemption: the heading, or one of the two lines above the table, names an example.
      const caption = [heading, lines[i - 1] ?? "", lines[i - 2] ?? ""].join(" ");
      const exempt = EXAMPLE_RE.test(caption);
      let j = i + 2;
      let numericRows = 0;
      let numericUnmarked = 0;
      while (j < lines.length && TABLE_ROW_RE.test(lines[j])) {
        const dataCells = cells(lines[j]);
        if (valueColIdx >= 0 && NUM_RE.test(dataCells[valueColIdx] ?? "")) {
          numericRows++;
          if (!EXAMPLE_TAG_RE.test(lines[j])) numericUnmarked++;
        }
        j++;
      }
      if (valueColIdx >= 0 && numericRows >= 3) {
        if (!exempt && numericUnmarked >= 3)
          hard.push(
            `${file}:${i + 1} — value TABLE under "${heading || "(top level)"}" with column "${header[valueColIdx]}" and ${numericUnmarked} numeric rows. A tuned value table belongs in docs/balancing.csv, not the GDD. Move it, or mark it as an illustrative example.`,
          );
      }
      i = j - 1;
      continue;
    }
    // Prose "<param> <number><unit>" bullet — ADVISORY only.
    const m =
      /^\s*[-*+]\s+([A-Za-z][A-Za-z0-9 _-]{2,40}?)[:\s]+(-?\d+(?:\.\d+)?)\s*([A-Za-z%]{1,12})?\s*$/.exec(
        line,
      );
    if (m && NUM_RE.test(m[2]) && !EXAMPLE_TAG_RE.test(line) && !EXAMPLE_RE.test(heading)) {
      advisory.push(
        `${file}:${i + 1} — prose value "${m[1].trim()} ${m[2]}${m[3] ? ` ${m[3]}` : ""}" reads like a spec number. If it is the source of truth, move it to docs/balancing.csv; if illustrative, mark it (example). (advisory)`,
      );
    }
  }
  return { hard, advisory };
}

export function lintDocs(docsDir = "docs") {
  const files = markdownFiles(docsDir);
  const hard = [];
  const advisory = [];
  for (const f of files) {
    const r = scanMarkdown(readFileSync(f, "utf8"), f);
    hard.push(...r.hard);
    advisory.push(...r.advisory);
  }
  return { files, hard, advisory, ok: hard.length === 0 };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const idx = argv.indexOf(`--${n}`);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const docsDir = flag("docs") ?? "docs";
  const r = lintDocs(docsDir);
  let v;
  if (!r.files.length)
    v = unverifiable(`no GDD or feature docs found under ${docsDir}/ — nothing to lint`, {
      of: 0,
      unit: "GDD/feature file(s)",
    });
  else if (r.ok)
    v = verdict({
      status: "pass",
      checked: r.files.length,
      of: r.files.length,
      unit: "GDD/feature file(s)",
      detail: r.advisory.length ? `${r.advisory.length} advisory prose value(s)` : undefined,
    });
  else
    v = verdict({
      status: "fail",
      checked: r.files.length,
      of: r.files.length,
      unit: "GDD/feature file(s)",
      detail: `${r.hard.length} value table(s) belong in docs/balancing.csv`,
    });
  const jsonOut = flag("json");
  if (jsonOut) {
    mkdirSync(dirname(jsonOut), { recursive: true });
    writeFileSync(jsonOut, JSON.stringify({ status: v.status, ...r }, null, 2) + "\n");
  }
  for (const p of r.hard) console.error(`  [X] ${p}`);
  for (const a of r.advisory) console.error(`  [?] ${a}`);
  process.exit(report("gdd-values-lint", v));
}
