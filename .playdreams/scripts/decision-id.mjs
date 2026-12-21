// decision-id — allocate the next free decision ID (D-<n>, or DL-<n> where the log numbers so) and
// report collisions. Scans .playdreams/var/civi/design-log.md (and its legacy var/state/ home),
// docs/design-decisions.md and every docs/**/OPEN_QUESTIONS*.md. The prefix is the one most IDs are
// DEFINED with (D- when none); the next ID is one past the highest of that prefix mentioned anywhere
// (references included, so a cited ID is never reused), zero-padded like the widest padded one.
// A collision is the same ID DEFINED in more than one file; a definition is an ID that opens a line
// (heading, list item, table cell, bold label), a mention mid-sentence is only a reference.
// Usage: node .playdreams/scripts/decision-id.mjs [--root <dir>] [--json]
import "./lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { DESIGN_LOG, legacyChain } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

// The current log and every legacy home (an un-migrated project, or one where both exist): an ID
// defined in the old copy must never be reused. docs/design-decisions.md is a project-side home.
const LOG_RELS = [DESIGN_LOG, ...legacyChain(DESIGN_LOG), "docs/design-decisions.md"];
const OQ_RE = /^OPEN_QUESTIONS.*\.md$/i;
const ANY_RE = /\b(DL|D)-(\d+)\b/g;
const DEF_RE = /^[\s>#*|\-+\d.)[]*?\**\[?(DL|D)-(\d+)\b/;

const toPosix = (p) => p.split(sep).join("/");

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && OQ_RE.test(e.name)) out.push(p);
  }
}

/** Root-relative posix paths of every file that holds decision IDs, sorted. */
export function decisionFiles(root) {
  const found = [];
  for (const rel of LOG_RELS) if (existsSync(join(root, rel))) found.push(join(root, rel));
  walk(join(root, "docs"), found);
  return found.map((p) => toPosix(relative(root, p))).sort();
}

/** { next, prefix, highest, files, collisions: [{ id, files }] } for the project at `root`. */
export function scanDecisionIds(root) {
  const files = decisionFiles(root);
  const definedIn = new Map();
  const top = { D: 0, DL: 0 };
  const width = { D: 0, DL: 0 }; // the widest zero-padded spelling (DL-086 -> 3)
  const defs = { D: 0, DL: 0 };
  const texts = [];
  for (const rel of files) {
    try {
      texts.push([rel, readFileSync(join(root, ...rel.split("/")), "utf8")]);
    } catch {
      /* unreadable: skipped */
    }
  }
  for (const [, text] of texts)
    for (const m of text.matchAll(ANY_RE)) {
      top[m[1]] = Math.max(top[m[1]], Number(m[2]));
      if (m[2].startsWith("0")) width[m[1]] = Math.max(width[m[1]], m[2].length);
    }
  for (const [rel, text] of texts)
    for (const line of text.split(/\r?\n/)) {
      const d = DEF_RE.exec(line);
      if (!d) continue;
      defs[d[1]]++;
      const id = `${d[1]}-${String(Number(d[2])).padStart(width[d[1]], "0")}`;
      if (!definedIn.has(id)) definedIn.set(id, new Set());
      definedIn.get(id).add(rel);
    }
  const collisions = [...definedIn]
    .filter(([, set]) => set.size > 1)
    .map(([id, set]) => ({ id, files: [...set].sort() }))
    .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  const prefix = defs.DL > defs.D ? "DL" : "D";
  const highest = top[prefix];
  const next = `${prefix}-${String(highest + 1).padStart(width[prefix], "0")}`;
  return { next, prefix, highest, files, collisions };
}

function main(argv = process.argv.slice(2)) {
  const i = argv.indexOf("--root");
  const root = i >= 0 && argv[i + 1] ? argv[i + 1] : process.cwd();
  const r = scanDecisionIds(root);
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return EXIT.pass;
  }
  const lines = [`next: ${r.next}`];
  if (!r.files.length) lines.push("(no design-log.md or OPEN_QUESTIONS*.md found)");
  for (const c of r.collisions) lines.push(`collision: ${c.id} defined in ${c.files.join(", ")}`);
  process.stdout.write(`${lines.join("\n")}\n`);
  return EXIT.pass;
}

if (isEntrypoint(import.meta.url)) process.exit(main());
