// The auto-memory index, parsed only as far as it can be PROVED understood. Claude Code documents
// "one line per memory" in MEMORY.md and no grammar beyond that, so exactly one shape parses:
//   - [<title>](<target>) — <hook>
// with <target> a plain relative filename ending .md (no / \ .. % ? # ( )). A leading heading and
// blank lines are understood structure; anything else is UNPARSED and counted, and the checks run
// only on parsed lines. No case folding, no URL decoding: two spellings are two targets.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { escapesDir } from "./win-cmd.mjs";

const ENTRY = /^- \[([^\]\n]+)\]\(([^)\n]+)\) — (.+)$/;
const SAFE_TARGET = /^[^/\\%?#()]+\.md$/;
const HEADING = /^#{1,6} \S/;

export function splitLines(text) {
  return String(text).match(/[^\n]*\n|[^\n]+/g) ?? [];
}

export function parseEntry(body) {
  const m = ENTRY.exec(body);
  if (!m || !SAFE_TARGET.test(m[2]) || m[2].includes("..")) return null;
  return { title: m[1], target: m[2] };
}

export function classifyLines(buf) {
  let sawContent = false;
  return splitLines(buf.toString("utf8")).map((full, i) => {
    let body = full.replace(/\r?\n$/, "");
    if (i === 0) body = body.replace(/^\uFEFF/, "");
    const row = { n: i + 1, full, body, bytes: Buffer.byteLength(full, "utf8"), kind: "unparsed" };
    if (body.trim() === "") row.kind = "blank";
    else if (!sawContent && HEADING.test(body)) row.kind = "heading";
    else {
      const e = parseEntry(body);
      if (e) {
        row.kind = "parsed";
        row.target = e.target;
      }
    }
    if (row.kind !== "blank") sawContent = true;
    return row;
  });
}

export function insideDir(p, dir) {
  const rel = nodePath.relative(dir, p);
  return rel !== "" && !escapesDir(rel);
}

function targetState(dir, realDir, target, fsLike) {
  const p = nodePath.join(dir, target);
  let st;
  try {
    st = fsLike.lstatSync(p);
  } catch {
    return "missing";
  }
  if (st.isSymbolicLink() || !realDir) return "unverifiable";
  try {
    return insideDir(fsLike.realpathSync(p), realDir) ? "ok" : "unverifiable";
  } catch {
    return "unverifiable";
  }
}

export function indexChecks(rows, dir, { fsLike = nodeFs, maxLineBytes = 120 } = {}) {
  const c = {
    parsed: 0,
    unparsed: 0,
    blank: 0,
    heading: 0,
    overBudget: 0,
    exactDuplicate: 0,
    sameTarget: 0,
    missing: 0,
    unverifiable: 0,
    understoodBytes: 0,
    totalBytes: 0,
  };
  let realDir = null;
  try {
    realDir = fsLike.realpathSync(dir);
  } catch {
    realDir = null;
  }
  const bodies = new Set();
  const targets = new Set();
  for (const r of rows) {
    c.totalBytes += r.bytes;
    c[r.kind] += 1;
    if (r.kind !== "unparsed") c.understoodBytes += r.bytes;
    if (r.kind !== "parsed") continue;
    if (r.bytes > maxLineBytes) c.overBudget += 1;
    if (bodies.has(r.body)) {
      c.exactDuplicate += 1;
      r.flag = "exact-duplicate";
      continue;
    }
    bodies.add(r.body);
    if (targets.has(r.target)) {
      c.sameTarget += 1;
      r.flag = "same-target";
    }
    targets.add(r.target);
    const t = targetState(dir, realDir, r.target, fsLike);
    if (t !== "ok") {
      c[t] += 1;
      r.flag ??= t;
    }
  }
  c.coverage = c.totalBytes ? c.understoodBytes / c.totalBytes : 1;
  return c;
}
