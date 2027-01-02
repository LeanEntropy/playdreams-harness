// THE INDEX OF OLD LOGS. A role's log and its archive are read, never written: this keeps, per `## `
// section, its id, heading, place, date and words in `var/state/memory-index/<role>.json` (gitignored)
// and rebuilds that file only when a log's size or time changed. Selection reads the index; the text
// of a chosen section is cut from the log when it is shown.
//
// Never delivered: a section its own metadata retired (superseded, expired), an exact duplicate, and a
// `Source: lesson L-…` section (an older harness appended it; one with proof or the owner's
// approval came over as a memory entry, lib/memory-past.mjs). The lookup command still finds them, labelled.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { resolveRead, STATE_DIR } from "../paths.mjs";
import { sectionId } from "./agent-memory.mjs";
import { archivePathFor, logBaseOf } from "./memory-archive.mjs";
import {
  isValidYmd,
  normalizeNewlines,
  parseRecordMeta,
  splitRecords,
  stripMeta,
} from "./memory-records.mjs";
import { terms } from "./memory-select.mjs";
import { agentLogs } from "./roles-derive.mjs";

export const INDEX_DIR = `${STATE_DIR}/memory-index`;
const VERSION = 1;
const WORDS = 80;
const LESSON_RE = /^Source: lesson L-/m;
const LOGS = agentLogs();
const day = (iso) => String(iso ?? "").slice(0, 10);

/** The live records of one log, newest first: approved, not superseded, not expired, no repeats. */
export function selectRecords(records, { now } = {}) {
  const today = day(now);
  const superseded = new Set(records.map((r) => r.supersedes).filter(Boolean));
  const expired = (r) => r.expires != null && (!isValidYmd(r.expires) || today >= r.expires);
  const seen = new Set();
  return records
    .filter((r) => r.status === "approved" && !superseded.has(r.id) && !expired(r))
    .sort((a, b) => b.index - a.index)
    .filter((r) => {
      const key = String(r.body).replace(/\s+/g, " ").trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// The most frequent words of a section, so a long one is found by what it is about.
function topWords(text) {
  const n = new Map();
  for (const t of terms(text)) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .slice(0, WORDS)
    .map(([t]) => t);
}

const titleOf = (heading) => heading.replace(/^##\s+/, "").trim();
const titleKey = (title) =>
  title
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}|^\d+\.\s*/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Pure: the index rows of one log text, in file order. */
export function indexLog(role, rel, text, { archived = false } = {}) {
  const src = normalizeNewlines(text);
  const base = logBaseOf(rel);
  const { records } = splitRecords(src);
  const full = records.map((r) => ({
    ...r,
    ...parseRecordMeta(r, base),
    body: stripMeta(r.body),
  }));
  // Expiry is judged when the index is read (a rebuild would miss the day it falls on).
  const live = new Set(selectRecords(full, { now: "0000-00-00" }).map((r) => r.index));
  const newest = new Map(full.map((r) => [titleKey(titleOf(r.heading)), r.index]));
  let line = src.split("\n").findIndex((l) => /^## /.test(l)) + 1;
  return full.map((r) => {
    const title = titleOf(r.heading);
    const count = r.raw.split("\n").length;
    const last = newest.get(titleKey(title));
    const row = {
      id: sectionId(role, r.raw),
      title,
      rel,
      line,
      lines: count,
      date: /\d{4}-\d{2}-\d{2}/.exec(`${title}\n${r.body}`)?.[0] ?? "",
      words: topWords(r.body),
    };
    line += count;
    if (r.expires) row.expires = r.expires;
    if (archived || !live.has(r.index)) row.off = archived ? "archived" : "superseded";
    else if (LESSON_RE.test(r.raw)) row.off = "old lesson";
    if (last !== undefined && last > r.index && titleKey(title)) row.newer = true;
    return row;
  });
}

function stamp(fsLike, p) {
  try {
    const st = fsLike.statSync(p);
    return { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
  } catch {
    return null;
  }
}

/** The index of a role's log and archive: every section, with `off` naming why one is not delivered. */
export function logIndex(root, role, { fsLike = nodeFs, now = new Date().toISOString() } = {}) {
  const rel = LOGS[role];
  if (!rel) return [];
  const sources = [rel, archivePathFor(rel)]
    .map((r) => ({ rel: r, abs: resolveRead(join(root, r)) }))
    .map((s) => ({ ...s, at: stamp(fsLike, s.abs) }))
    .filter((s) => s.at);
  if (!sources.length) return [];
  const key = JSON.stringify([VERSION, ...sources.map((s) => [s.rel, s.at.size, s.at.mtimeMs])]);
  const file = join(root, INDEX_DIR, `${role}.json`);
  let rows = null;
  try {
    const saved = JSON.parse(fsLike.readFileSync(file, "utf8"));
    if (saved.key === key) rows = saved.rows;
  } catch {
    /* no index yet, or a torn one: build it */
  }
  if (!rows) {
    rows = sources.flatMap((s) => {
      try {
        const text = fsLike.readFileSync(s.abs, "utf8");
        return indexLog(role, s.rel, text, { archived: s.rel !== rel });
      } catch {
        return [];
      }
    });
    try {
      fsLike.mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fsLike.writeFileSync(tmp, JSON.stringify({ key, rows }));
      fsLike.renameSync(tmp, file);
    } catch {
      /* the index is a saving, never a need */
    }
  }
  return rows.map((r) =>
    !r.off && r.expires && (!isValidYmd(r.expires) || day(now) >= r.expires)
      ? { ...r, off: "expired" }
      : r,
  );
}

/** The text of one section (heading excluded, metadata removed), read from the log itself. */
export function sectionText(root, row, { fsLike = nodeFs } = {}) {
  try {
    const src = normalizeNewlines(fsLike.readFileSync(resolveRead(join(root, row.rel)), "utf8"));
    const part = src.split("\n").slice(row.line - 1, row.line - 1 + row.lines);
    return stripMeta(part.slice(1).join("\n"));
  } catch {
    return "";
  }
}
