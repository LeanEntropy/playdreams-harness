#!/usr/bin/env node
// HARVEST STAGED KNOWLEDGE — list the passages a project has already written for the harness, each
// with a ready-to-cite evidence ref for a nomination (knowledge-nominate.mjs add --evidence …, or
// /learn's promote). WRITES NOTHING: the orchestrator reads the passage, writes a project-agnostic
// claim in its own words, and nominates — or does not.
//
// Sources: the persona learning logs (Civi's design log, Jen's art log, Dani's growth log — every
// entry heading) and any markdown file holding a heading marked "STAGED FOR THE HARNESS" or "Harness
// Feedback" (each sub-heading under the marker; the marker section itself when it has none). A file
// with neither yields nothing.
//
//   knowledge-harvest.mjs [--from <file> …] [--json] [--root <dir>]
//     no --from: the logs that exist + every docs/**/*.md (bounded walk)
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join, relative, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  entryNumber,
  headingSections,
  LOG_PATHS,
  locateAnchor,
  relFile,
} from "./lib/evidence-anchor.mjs";
import { DESIGN_LOG, RELOCATED_FILES } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "knowledge-harvest";
const UNIT = "candidate passage(s)";
export const MARKER = /STAGED FOR THE HARNESS|Harness Feedback/i;
export const MAX_DOCS = 500;

/** A ref locateAnchor resolves to exactly `section`; else the `<path>:<line>` shape. */
function citeRef(root, rel, section, fsLike) {
  const designLog = rel === DESIGN_LOG || rel === RELOCATED_FILES[DESIGN_LOG];
  const n = designLog ? entryNumber(section.title) : null;
  for (const ref of [n === null ? null : `DL-${n}`, `${rel}#${section.title}`]) {
    if (!ref) continue;
    try {
      const hit = locateAnchor(root, ref, fsLike);
      if (hit?.rel === rel && hit.section.start === section.start) return ref;
    } catch {
      /* ambiguous or not found under this shape — try the next */
    }
  }
  return `${rel}:${section.start}`;
}

/** Candidate passages in one file: `[{ heading, location, ref }]` (location = path:line). */
export function harvestFile(root, file, fsLike = nodeFs) {
  const rel = relFile(root, file, fsLike);
  const sections = headingSections(fsLike.readFileSync(join(root, rel), "utf8"));
  let picked;
  if (LOG_PATHS.includes(rel)) picked = sections.filter((s) => s.level >= 2);
  else {
    picked = [];
    for (const m of sections.filter((s) => MARKER.test(s.title))) {
      const subs = sections.filter((s) => s.start > m.start && s.start <= m.end);
      picked.push(...(subs.length ? subs : [m]));
    }
  }
  const seen = new Set();
  return picked
    .filter((s) => !seen.has(s.start) && seen.add(s.start))
    .map((s) => ({
      heading: s.title,
      location: `${rel}:${s.start}`,
      ref: citeRef(root, rel, s, fsLike),
    }));
}

/** The default sources: the logs that exist, then docs/**\/*.md (sorted, bounded). */
export function defaultSources(root, fsLike = nodeFs) {
  const out = LOG_PATHS.filter((p) => fsLike.existsSync(join(root, p)));
  const docs = [];
  const walk = (abs) => {
    if (docs.length >= MAX_DOCS) return;
    let entries = [];
    try {
      entries = fsLike.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(abs, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.md$/i.test(e.name) && docs.length < MAX_DOCS)
        docs.push(relative(resolve(root), p).replace(/\\/g, "/"));
    }
  };
  walk(join(root, "docs"));
  return [...out, ...docs];
}

function parseArgs(argv) {
  const flags = { from: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--from") flags.from.push(argv[++i]);
    else if (argv[i] === "--root") flags.root = argv[++i];
    else if (argv[i] === "--json") flags.json = true;
    else
      throw new Error(
        `unknown argument ${argv[i]} — usage: knowledge-harvest.mjs [--from <file> …] [--json] [--root <dir>]`,
      );
  }
  return flags;
}

/** `{ lines, verdict, candidates }`; throws on a bad --from. */
export function runCli(argv, cwd = process.cwd(), fsLike = nodeFs) {
  const flags = parseArgs(argv);
  const root = flags.root ?? cwd;
  const files = flags.from.length ? flags.from : defaultSources(root, fsLike);
  const candidates = files.flatMap((f) => harvestFile(root, f, fsLike));
  const lines = flags.json
    ? [JSON.stringify(candidates)]
    : candidates.map((c) => `${c.heading}\n    at ${c.location}   cite: --evidence "${c.ref}"`);
  if (!candidates.length)
    return {
      candidates,
      lines: flags.json ? lines : [`[knowledge] no staged passages in ${files.length} file(s)`],
      verdict: unverifiable(
        `no log entries or "STAGED FOR THE HARNESS" / "Harness Feedback" sections in ${files.length} file(s)`,
        { unit: UNIT },
      ),
    };
  if (!flags.json)
    lines.push(
      "Nothing was written. For each passage worth sharing, write a project-agnostic one-line claim and run knowledge-nominate.mjs add … --source harvest --evidence <cite>.",
    );
  const n = candidates.length;
  return {
    candidates,
    lines,
    verdict: verdict({
      status: "pass",
      checked: n,
      of: n,
      unit: UNIT,
      detail: `${files.length} file(s) read`,
    }),
  };
}

if (isEntrypoint(import.meta.url)) {
  let out;
  try {
    out = runCli(process.argv.slice(2));
  } catch (e) {
    process.exit(report(TOOL, verdict({ status: "fail", reason: e.message })));
  }
  if (out.lines.length) console.log(out.lines.join("\n"));
  process.exit(report(TOOL, out.verdict));
}
