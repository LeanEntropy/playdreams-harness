// Claude Code's auto-memory index, measured the way Claude Code bounds it: it loads "the first 200
// lines of MEMORY.md, or the first 25KB, whichever comes first" (code.claude.com/docs/en/memory).
// Units are UTF-8 BYTES and LINES, measured on the raw file (BOM and CRLF included). 25000 is the
// calibrated lower reading of "25KB" (one observed cut-off ~24.4 KiB), not a documented value, so
// no line here ever names an exact drop point. Read-only and spawn-free (SessionStart).
import nodeFs from "node:fs";
import { homedir as osHomedir } from "node:os";
import nodePath from "node:path";
import { classifyLines, indexChecks } from "./auto-memory-index.mjs";
import { CONFIRMED_ENV, resolveAutoMemory } from "./auto-memory-resolve.mjs";

export const AUTO_MEMORY_DEFAULTS = Object.freeze({
  maxBytes: 25000,
  maxLines: 200,
  warnAt: 0.8,
  maxLineBytes: 120,
});
export const INDEX_NAME = "MEMORY.md";
export const AUDIT_CMD = "node .playdreams/scripts/auto-memory.mjs --audit";
export const WHERE_CMD = "node .playdreams/scripts/auto-memory.mjs --where";

/**
 * The operator SET the confirmed directory and it is unusable: failing closed must not hide that.
 * Names the reason label and the fix, never the value (it is a machine path).
 */
export function misconfiguredLine(why) {
  return `[auto-memory] unverifiable — ${CONFIRMED_ENV} is set but ${why}; the auto-memory index is not being measured. Fix it, then check: ${WHERE_CMD}`;
}

/** Limits from `.playdreams/config.json` → memory.autoMemory; only finite positive numbers apply. */
export function autoMemoryLimits(root = ".", fsLike = nodeFs) {
  let cfg = {};
  try {
    const p = nodePath.join(root, ".playdreams", "config.json");
    cfg = JSON.parse(fsLike.readFileSync(p, "utf8"))?.memory?.autoMemory ?? {};
  } catch {
    cfg = {};
  }
  const out = { ...AUTO_MEMORY_DEFAULTS };
  for (const k of Object.keys(out)) {
    const v = cfg[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
  }
  if (out.warnAt > 1) out.warnAt = AUTO_MEMORY_DEFAULTS.warnAt;
  return out;
}

export function countLines(text) {
  if (text === "") return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

export function measureIndex(buf) {
  return { bytes: buf.length, lines: countLines(buf.toString("utf8")) };
}

const kb = (b) => `${(b / 1000).toFixed(1)}KB`;
const ratioOf = (m, limits) => Math.max(m.bytes / limits.maxBytes, m.lines / limits.maxLines);

function checkCounts(c, limits) {
  const parts = [];
  if (c.overBudget) parts.push(`${c.overBudget} >${limits.maxLineBytes}B`);
  if (c.exactDuplicate) parts.push(`${c.exactDuplicate} duplicate`);
  if (c.sameTarget) parts.push(`${c.sameTarget} same-target`);
  if (c.missing) parts.push(`${c.missing} missing`);
  if (c.unverifiable) parts.push(`${c.unverifiable} unverifiable`);
  if (c.unparsed) parts.push(`${c.unparsed} unparsed`);
  return parts.length ? `; ${parts.join(", ")}` : "";
}

/**
 * The one banner line, or null. It prints at warnAt (the load limit is near), or below it when an
 * integrity check fires (duplicate, same-target, missing, unverifiable) — long lines alone never
 * print below warnAt. Below warnAt it shows the headroom left before warnAt.
 */
export function formatStatusLine(state, m, limits, checks = null) {
  const ratio = ratioOf(m, limits);
  const integrity = checks
    ? checks.exactDuplicate + checks.sameTarget + checks.missing + checks.unverifiable
    : 0;
  const warn = ratio >= limits.warnAt;
  if (!warn && integrity === 0) return null;
  const over = m.bytes >= limits.maxBytes || m.lines >= limits.maxLines;
  let why = "the index has broken or duplicate entries";
  if (over) why = "entries near the end are NOT loaded";
  else if (warn) why = "newest entries stop loading past the limit";
  const headroom = warn
    ? ""
    : `, headroom ${kb(Math.max(0, limits.maxBytes * limits.warnAt - m.bytes))}/${Math.max(0, Math.floor(limits.maxLines * limits.warnAt) - m.lines)} lines`;
  const counts = checks ? checkCounts(checks, limits) : "";
  return `[auto-memory] ${state} index ${kb(m.bytes)}/${limits.maxBytes / 1000}KB, ${m.lines}/${limits.maxLines} lines (${Math.round(ratio * 100)}%)${headroom}${counts} — ${why}; run: ${AUDIT_CMD} (rule: _memory-budget.md)`;
}

export function autoMemoryStatus({
  root = ".",
  env = process.env,
  homedir = osHomedir(),
  fsLike = nodeFs,
} = {}) {
  const r = resolveAutoMemory({ root, env, homedir, fsLike });
  const base = { state: r.state, dir: r.dir, notes: r.notes, line: null, metrics: null, pct: null };
  if (!r.dir) return r.misconfigured ? { ...base, line: misconfiguredLine(r.misconfigured) } : base;
  let buf;
  try {
    buf = fsLike.readFileSync(nodePath.join(r.dir, INDEX_NAME));
  } catch {
    return base;
  }
  const limits = autoMemoryLimits(root, fsLike);
  const metrics = measureIndex(buf);
  const pct = Math.round(ratioOf(metrics, limits) * 100);
  const checks = indexChecks(classifyLines(buf), r.dir, {
    fsLike,
    maxLineBytes: limits.maxLineBytes,
  });
  const line = formatStatusLine(r.state, metrics, limits, checks);
  return { ...base, metrics, limits, pct, checks, line };
}
