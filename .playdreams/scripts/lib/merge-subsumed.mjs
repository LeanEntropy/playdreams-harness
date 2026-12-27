// "Your file already contains every upstream change since your base" — a pure, location-anchored
// check, plus a duplication guard for clean merges. A false pass here silently drops an upstream
// change, so every ambiguity fails closed. Never calls `git merge-file`, never writes a file.

import { hunks, mapUnchangedLines, overCap } from "./line-diff.mjs";

const toLines = (x) =>
  Array.isArray(x)
    ? x
    : String(x ?? "")
        .replace(/\r\n/g, "\n")
        .split("\n");

// A line with no word character ("}", "", "});") says nothing about where it sits.
const trivial = (line) => !/[\p{L}\p{N}_$]/u.test(line);

/** For each `before` line, the `after` line it maps to unchanged, or -1. */
function invert(before, after) {
  const out = new Array(before.length).fill(-1);
  mapUnchangedLines(before, after).forEach((b, a) => {
    if (b !== -1) out[b] = a;
  });
  return out;
}

/**
 * An anchor is base line `i`, unchanged in ours and theirs. It is pinned when the run of base
 * lines from `i` outward (`step` = -1 before a hunk, +1 after) up to the first non-trivial line,
 * or to the file edge, maps contiguously into both ours and theirs. A trivial anchor ("}" or a
 * blank) that is not pinned could be any "}" or blank, so it does not locate the hunk.
 */
function pinned(i, step, base, toOurs, toTheirs, nOurs, nTheirs) {
  for (let k = i; ; k += step) {
    if (k < 0 || k >= base.length) {
      const edge = k - step; // the last base line walked: it must sit at the same file edge
      return step < 0
        ? toOurs[edge] === 0 && toTheirs[edge] === 0
        : toOurs[edge] === nOurs - 1 && toTheirs[edge] === nTheirs - 1;
    }
    if (toOurs[k] === -1 || toTheirs[k] === -1) return false;
    if (
      k !== i &&
      (toOurs[k] !== toOurs[k - step] + step || toTheirs[k] !== toTheirs[k - step] + step)
    )
      return false;
    if (!trivial(base[k])) return true;
  }
}

// A line upstream deleted that ours still holds, more often than theirs does: the project moved it, so
// the deletion never happened here.
function survivor(ours, theirs, hs) {
  const count = (lines, l) => lines.filter((x) => x.trim() === l).length;
  return hs
    .flatMap((h) => h.del)
    .filter((l) => !trivial(l))
    .find((l) => count(ours, l.trim()) > count(theirs, l.trim()));
}

const same = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);

/**
 * Does `ours` already hold every base->theirs hunk at its own location? Each hunk is located by
 * its anchors (the unchanged base lines on either side, or a file edge) mapped into ours; it
 * passes only when the lines of ours between the mapped anchors are exactly upstream's text.
 * @returns {{ ok: boolean, why: string, hunks?: number }}
 */
export function containsTheirs({ ours, base, theirs }) {
  const o = toLines(ours);
  const b = toLines(base);
  const t = toLines(theirs);
  if (overCap(b, t) || overCap(b, o)) return { ok: false, why: "over the diff cell cap" };
  const hs = hunks(b, t);
  if (!hs) return { ok: false, why: "over the diff cell cap" };
  if (hs.length === 0) return { ok: false, why: "no upstream change since the base" };
  const toOurs = invert(b, o);
  const toTheirs = invert(b, t);
  let prevHi = -1;
  let prevHiBase = -1;
  for (const [n, h] of hs.entries()) {
    const where = `hunk ${n + 1} (base line ${h.baseStart + 1})`;
    if ([...h.del, ...h.add].every(trivial))
      return { ok: false, why: `${where}: only punctuation or blank lines, too ambiguous` };
    const loBase = h.baseStart - 1;
    const hiBase = h.baseEnd;
    const lo = loBase < 0 ? -1 : toOurs[loBase];
    const hi = hiBase >= b.length ? o.length : toOurs[hiBase];
    if (lo === -1 && loBase >= 0)
      return { ok: false, why: `${where}: anchor line changed locally` };
    if (hi === -1) return { ok: false, why: `${where}: anchor line changed locally` };
    const pinLo = loBase < 0 || pinned(loBase, -1, b, toOurs, toTheirs, o.length, t.length);
    const pinHi = hiBase >= b.length || pinned(hiBase, 1, b, toOurs, toTheirs, o.length, t.length);
    if (!pinLo || !pinHi)
      return { ok: false, why: `${where}: anchor is not pinned to a real line` };
    if (hi <= lo || lo < prevHi || (lo === prevHi && loBase !== prevHiBase))
      return { ok: false, why: `${where}: anchors out of order` };
    if (!same(o.slice(lo + 1, hi), h.add))
      return { ok: false, why: `${where}: your file differs from upstream there` };
    prevHi = hi;
    prevHiBase = hiBase;
  }
  const moved = survivor(o, t, hs);
  if (moved)
    return { ok: false, why: `upstream deleted a line your file still has: ${moved.trim()}` };
  return { ok: true, why: `already contains all ${hs.length} upstream hunk(s)`, hunks: hs.length };
}

function windowCounts(lines, min) {
  const counts = new Map();
  for (let i = 0; i + min <= lines.length; i++) {
    const key = lines.slice(i, i + min).join("\n");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * For a CLEAN merge: the blocks of `min`+ lines that occur in `merged` more often than in either
 * input (a block both sides added, landed twice). Overlapping flagged windows are joined.
 * @returns {{ at: number, lines: string[], merged: number, ours: number, theirs: number }[]}
 */
export function duplicatedBlocks({ merged, ours, theirs, min = 8 }) {
  const m = toLines(merged);
  const cm = windowCounts(m, min);
  const co = windowCounts(toLines(ours), min);
  const ct = windowCounts(toLines(theirs), min);
  const out = [];
  const seen = new Set();
  for (let i = 0; i + min <= m.length; i++) {
    const key = m.slice(i, i + min).join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    const n = cm.get(key);
    const no = co.get(key) ?? 0;
    const nt = ct.get(key) ?? 0;
    if (n < 2 || n <= Math.max(no, nt)) continue;
    const last = out[out.length - 1];
    if (last && i <= last.at + last.lines.length - min + 1 && i > last.at) {
      last.lines = m.slice(last.at, i + min);
      last.merged = Math.max(last.merged, n);
      continue;
    }
    out.push({ at: i, lines: m.slice(i, i + min), merged: n, ours: no, theirs: nt });
  }
  return out;
}
