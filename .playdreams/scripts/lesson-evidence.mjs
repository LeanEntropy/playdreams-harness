// WHAT COUNTS AS EVIDENCE for a lesson candidate — four shapes, each VERIFIED against the thing it
// names, never taken as a claim. A candidate is only as trustworthy as what it rests on, and "any
// non-empty string" let a distiller cite a file that does not exist, a line in a transcript nobody
// can open, or a bare assertion. Every accepted shape here points at something on disk or in a
// ledger, and `validateEvidence` refuses everything else with the accepted shapes listed.
//
//   <path>:<line>                 a file under the project root (or an absolute .jsonl transcript)
//   scope-state gate <g> notes    the gate's stamped notes in the scope-state ledger
//   feature <id>                  the current feature, or one the event ledger recorded
//   <edge-id>                     a lesson-events ledger edge (gate:…, feature:…)
//   telemetry:<kind>:<ts>         one telemetry row, by kind and timestamp
//   DL-<n>                        a numbered entry of Civi's design log
//   <path>#<heading>              a heading in a project markdown file (a log's dated heading, a
//                                 staged doc's section) — lib/evidence-anchor.mjs
//
// A field-knowledge NOMINATION (the harness owner's tool) takes a narrower set (resolveKnowledgeEvidence): DL-<n>,
// <path>#<heading> and a relative <path>:<line>, each turned into a TYPED FACT — relative ref + a
// content hash, never the text — because a nomination leaves the project.
import nodeFs from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readScopeState } from "./game-dir.mjs";
import { readLedger } from "./lesson-events.mjs";
import { contentHash, LOG_PATHS, locateAnchor, relFile } from "./lib/evidence-anchor.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";

export const EVIDENCE_SHAPES = [
  "<path>:<line> (a file under the project root, or an absolute .jsonl transcript)",
  "scope-state gate <gate> notes",
  "feature <id>",
  "<edge-id> from lesson-events (gate:…, feature:…)",
  "telemetry:<kind>:<ts>",
  "DL-<n> (a numbered design-log entry)",
  "<path>#<heading> (a heading in a project markdown file: a log's dated heading, a staged doc section)",
];

const shapesLine = () => `accepted evidence shapes: ${EVIDENCE_SHAPES.join(" | ")}`;

function refuse(item, why) {
  throw new Error(`--evidence "${item}" refused: ${why}. ${shapesLine()}`);
}

/** `<path>:<line>` — the path exists (under root, or an absolute .jsonl), the line is positive. */
function checkPathLine(item, root, fsLike) {
  const m = /^(.+):(\d+)$/.exec(item);
  if (!m) return false;
  const [, path, line] = m;
  if (Number(line) < 1) refuse(item, "line must be >= 1");
  const norm = path.replace(/\\/g, "/");
  if (isAbsolute(path) || /^[A-Za-z]:\//.test(norm)) {
    if (!/\.jsonl$/i.test(norm)) refuse(item, "an absolute path must be a .jsonl transcript");
    if (!fsLike.existsSync(path)) refuse(item, "that transcript does not exist");
    return true;
  }
  const abs = resolve(root, path);
  const rel = relative(resolve(root), abs).replace(/\\/g, "/");
  if (!rel || rel.startsWith("../") || rel === "..")
    refuse(item, "a relative path must stay under the project root");
  if (!fsLike.existsSync(abs)) refuse(item, `${norm} does not exist under the project root`);
  return true;
}

function checkGateNotes(item, root, fsLike) {
  const m = /^scope-state gate (\S+) notes$/.exec(item);
  if (!m) return false;
  const state = readScopeState(root, fsLike.readFileSync);
  const g = state?.gates?.[m[1]];
  if (!g) refuse(item, `gate "${m[1]}" is not in the scope-state ledger`);
  if (!String(g.notes ?? "").trim()) refuse(item, `gate "${m[1]}" has no stamped notes`);
  return true;
}

function checkFeature(item, root, fsLike, ledger) {
  const m = /^feature (\S+)$/.exec(item);
  if (!m) return false;
  const state = readScopeState(root, fsLike.readFileSync);
  const known =
    state?.feature?.id === m[1] || ledger.some((e) => e.kind === "feature" && e.name === m[1]);
  if (!known)
    refuse(item, `feature "${m[1]}" is neither the current feature nor in the event ledger`);
  return true;
}

function checkEdge(item, ledger) {
  if (!/^(gate|feature):/.test(item)) return false;
  if (!ledger.some((e) => e.id === item))
    refuse(item, "that edge is not in the lesson-events ledger");
  return true;
}

function checkTelemetry(item, root, fsLike) {
  const m = /^telemetry:([^:]+):(.+)$/.exec(item);
  if (!m) return false;
  const p = join(root, TELEMETRY_LOG);
  let hit = false;
  try {
    if (fsLike.existsSync(p))
      for (const line of fsLike.readFileSync(p, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row.kind === m[1] && row.ts === m[2]) hit = true;
        } catch {
          /* a torn row is not the cited row */
        }
      }
  } catch {
    hit = false;
  }
  if (!hit) refuse(item, `no telemetry row of kind "${m[1]}" at ${m[2]}`);
  return true;
}

function checkAnchor(item, root, fsLike) {
  try {
    return Boolean(locateAnchor(root, item, fsLike));
  } catch (e) {
    refuse(item, e.message);
  }
}

/**
 * Validate every evidence string; returns the cleaned list. Throws with the accepted shapes on
 * the first item that matches no shape or names something that is not there.
 */
export function validateEvidence(root, items, { fsLike = nodeFs } = {}) {
  const list = []
    .concat(items ?? [])
    .map((s) => String(s ?? "").trim())
    .filter(Boolean);
  if (!list.length) throw new Error(`--evidence is required (at least one). ${shapesLine()}`);
  const ledger = readLedger(root, { fsLike });
  for (const item of list) {
    const ok =
      checkGateNotes(item, root, fsLike) ||
      checkFeature(item, root, fsLike, ledger) ||
      checkEdge(item, ledger) ||
      checkTelemetry(item, root, fsLike) ||
      checkAnchor(item, root, fsLike) ||
      checkPathLine(item, root, fsLike);
    if (!ok) refuse(item, "it matches none of the accepted shapes");
  }
  return list;
}

export const KNOWLEDGE_EVIDENCE_SHAPES = [
  "DL-<n> (a numbered design-log entry)",
  "<path>#<heading> (a heading in a project markdown file: a log's dated heading, a staged doc section)",
  "<path>:<line> (a line of a project file, relative)",
];

/**
 * One NOMINATION evidence item as a typed fact `{ type, outcome, ref, hash }`: the relative ref and a
 * content hash of the cited entry / section / line, never its text. `project-log` for a persona
 * learning log, `project-doc` otherwise. A transcript or any `.jsonl` stream is refused, as is an
 * absolute path. Throws with the accepted shapes listed.
 */
export function resolveKnowledgeEvidence(
  root,
  item,
  { outcome = "accepted", fsLike = nodeFs } = {},
) {
  const s = String(item ?? "").trim();
  const fail = (why) => {
    throw new Error(
      `--evidence "${s}" refused: ${why}. accepted nomination evidence: ${KNOWLEDGE_EVIDENCE_SHAPES.join(" | ")}`,
    );
  };
  if (/\.jsonl(?:$|[:#])/i.test(s)) fail("a transcript or log stream is never nomination evidence");
  const typeOf = (rel) => (LOG_PATHS.includes(rel) ? "project-log" : "project-doc");
  let found;
  try {
    found = locateAnchor(root, s, fsLike);
  } catch (e) {
    fail(e.message);
  }
  if (found)
    return {
      type: typeOf(found.rel),
      outcome,
      ref: `${found.rel}#${found.anchor}`,
      hash: contentHash(found.section.text),
    };
  const m = /^(.+):(\d+)$/.exec(s);
  if (!m) fail("it matches none of the accepted shapes");
  let rel;
  try {
    rel = relFile(root, m[1], fsLike);
  } catch (e) {
    fail(e.message);
  }
  const lines = String(fsLike.readFileSync(join(root, rel), "utf8")).split(/\r?\n/);
  const n = Number(m[2]);
  if (n < 1 || n > lines.length) fail(`${rel} has no line ${n}`);
  return { type: typeOf(rel), outcome, ref: `${rel}:${n}`, hash: contentHash(lines[n - 1]) };
}
