#!/usr/bin/env node
// THE BOUNDED MEMORY WRITE. One primitive every writer of MEMORY.md / session-notes.md /
// the daily session logs routes through, so the size of what SessionStart re-injects is
// enforced by CODE and not by the prose line "keep under 100 lines" (Non-negotiable #8).
//
// THE CONTRACT IS "ALWAYS LANDS". An over-budget write is never refused: the oldest,
// lowest-priority entries are dropped deterministically to fit, the pre-drop record is written
// to a recoverable overflow file (bounded to OVERFLOW_CAP_MULTIPLE budgets, trimmed at ENTRY
// boundaries oldest-first, and saying so when it had to), and a warning naming both is returned
// for the next session to see. Refusing would be right only if a live model were standing by to
// consolidate — PreCompact is an unattended hook, and the write it refused would be the only
// pre-compaction save there was.
//
// CLI: `--check` (report over-budget files and any pending overflow; exit 1 when either),
// `--enforce` (apply the budget to MEMORY.md / session-notes / today's log), `--prune-overflow`
// (delete overflow records git already holds, quarantined and audited first —
// lib/overflow-prune.mjs; exit 1 when the prune fails), and `--clear-overflow` (delete every
// overflow record unconditionally, once reviewed).
import "./lib/script-run.mjs";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { sleepSync, withLock } from "./lib/memory-lock.mjs";
import {
  markdownUnits,
  overflowHeader,
  overflowSummaryLine,
  trimOverflow,
} from "./lib/memory-units.mjs";
import { datedMemory, GAME_MEMORY, MEMORY_OVERFLOW_DIR, SESSION_NOTES } from "./paths.mjs";
import { report, verdict } from "./verdict.mjs";

// The unit model lives in lib/memory-units.mjs (300-line ceiling); re-exported here because this
// is the name every caller and test already imports.
export { markdownUnits, trimOverflow };

const nodeFs = {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
};

// Budgets are CHARACTERS, not lines: a 100-line cap says nothing when a line runs 400 chars.
// Measured on this tree (2026-09-03): the MEMORY.md template is 714 B (a filled one lands at
// 6-8 KB under the old prose cap), session-notes.md 669 B, the largest daily log 3.9 KB. The
// quantity actually being capped is the per-session CONTEXT TAX — session-banner.mjs injects
// MEMORY.md + session-notes + today + yesterday on EVERY session start — so 4 x 6000 chars
// (~6k tokens) is the ceiling, and one uniform number is easier to reason about than three.
export const MEMORY_BUDGET_CHARS = 6000;
// The overflow file is a RECOVERY buffer, never a second store: capped at 4x the budget, oldest
// ENTRIES trimmed first, so a runaway writer cannot quietly relocate memory into it.
export const OVERFLOW_CAP_MULTIPLE = 4;
export const OVERFLOW_HEADER = "<!-- memory-overflow:";

/**
 * Write via a sibling temp file + rename, so a reader never observes a half-written memory file
 * and a crash mid-write leaves the previous content intact. Windows throws a transient EPERM on
 * rename when a scanner or another process momentarily holds the target, hence the retries.
 */
export function atomicWrite(path, content, { fsLike = nodeFs, retries = 5 } = {}) {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fsLike.mkdirSync(dirname(path), { recursive: true });
  fsLike.writeFileSync(tmp, content);
  for (let attempt = 0; ; attempt++) {
    try {
      fsLike.renameSync(tmp, path);
      return path;
    } catch (err) {
      if (attempt >= retries) {
        // Never leave the temp file behind: a stray `<target>.<pid>.tmp` beside a memory file
        // looks like content and is read by nobody.
        try {
          fsLike.rmSync(tmp, { force: true });
        } catch {
          /* best effort */
        }
        throw err;
      }
      sleepSync(10 * 2 ** attempt);
    }
  }
}

/**
 * The primitive. Writes `content` to `path` within `budgetChars`, atomically, always.
 * Returns { written, dropped, overflowPath, warning }.
 *
 * The derive-and-write is held under an exclusive `<path>.lock` (lib/memory-lock.mjs) so two
 * sessions compacting at the same moment cannot each write from the same pre-image — and, in
 * particular, cannot each REPLACE the other's overflow record. The lock never refuses the write:
 * after `lockWaitMs` it proceeds anyway and says so in the warning.
 */
export function boundedWrite(args) {
  const { path, fsLike = nodeFs, lockWaitMs, lockStaleMs, sleep } = args;
  const lockOpts = { fsLike, sleep };
  if (lockWaitMs !== undefined) lockOpts.waitMs = lockWaitMs;
  if (lockStaleMs !== undefined) lockOpts.staleMs = lockStaleMs;
  const { value, warning: lockWarning } = withLock(path, () => writeBounded(args), lockOpts);
  if (!lockWarning) return value;
  return { ...value, warning: value.warning ? `${value.warning} ${lockWarning}` : lockWarning };
}

function writeBounded({
  path,
  content,
  budgetChars = MEMORY_BUDGET_CHARS,
  splitEntries = markdownUnits,
  priority,
  overflowPath = null,
  overflowCapChars = budgetChars * OVERFLOW_CAP_MULTIPLE,
  label = basename(String(path)),
  fsLike = nodeFs,
  now = () => new Date().toISOString(),
}) {
  const full = String(content);
  if (full.length <= budgetChars) {
    atomicWrite(path, full, { fsLike });
    return { written: true, dropped: [], overflowPath: null, warning: null };
  }

  let units = splitEntries(full);
  // A splitter that does not reconstruct the input exactly cannot be trusted to reassemble it;
  // degrade to "everything is pinned" rather than corrupt the file.
  if (units.map((u) => u.text).join("") !== full) units = [{ text: full, pinned: true }];

  const rank = (u, i) => (priority ? priority(u) : (u.priority ?? 1)) * 1e9 + i;
  const order = units
    .map((u, i) => ({ i, u }))
    .filter(({ u }) => !u.pinned)
    .sort((a, b) => rank(a.u, a.i) - rank(b.u, b.i));

  const drop = new Set();
  const dropped = [];
  let size = full.length;
  for (const { i, u } of order) {
    if (size <= budgetChars) break;
    drop.add(i);
    dropped.push(u.text.trim());
    size -= u.text.length;
  }

  const kept = units
    .filter((_, i) => !drop.has(i))
    .map((u) => u.text)
    .join("");
  const over = kept.length > budgetChars;

  let writtenOverflow = null;
  let discarded = 0;
  if (overflowPath) {
    // REPLACE, never append: the pre-drop content already holds everything this write was about
    // to say, so appending would only grow a second, unbounded store. Its mere existence is the
    // next session's warning.
    const trimmed = trimOverflow(full, overflowCapChars);
    discarded = trimmed.discarded;
    // The header is written ABOVE the trim so it survives it — it is the line the SessionStart
    // banner reads, and a recovery record whose own description was trimmed away says nothing.
    const header = overflowHeader(label, dropped.length, now(), budgetChars, discarded);
    atomicWrite(overflowPath, header + trimmed.text, { fsLike });
    writtenOverflow = overflowPath;
  }
  atomicWrite(path, kept, { fsLike });

  const where = writtenOverflow ? ` Full record: ${writtenOverflow}.` : "";
  // Honesty about the SECOND loss: the overflow itself had to drop entries to fit its own cap,
  // so "recoverable" is no longer true of those and the warning has to say which.
  const lost = discarded
    ? ` Overflow is full; ${discarded} oldest entr${discarded === 1 ? "y" : "ies"} discarded.`
    : "";
  const warning = over
    ? `[memory] ${label} is ${kept.length} chars and its pinned content alone exceeds the ${budgetChars}-char budget — written anyway.${where}${lost}`
    : `[memory] ${label} exceeded its ${budgetChars}-char budget — ${dropped.length} oldest low-priority entr${dropped.length === 1 ? "y" : "ies"} dropped.${where}${lost} Review, then: node .playdreams/scripts/memory-write.mjs --clear-overflow`;
  return { written: true, dropped, overflowPath: writtenOverflow, warning, discarded };
}

/** Where the full pre-drop record of a memory file lives. One directory, so the banner can scan it. */
export function overflowPathFor(relTarget) {
  return `${MEMORY_OVERFLOW_DIR}/${basename(relTarget)}.overflow.md`;
}

// overflowSummaryLine lives in lib/memory-units.mjs beside the other overflow formatters
// (overflowHeader/overflowNotice), re-exported here for callers that import it from this module.
export { overflowSummaryLine };

/** Apply the budget to a memory file that has no programmatic writer (MEMORY.md, mainly). */
export function enforceFile(root, relTarget, opts = {}) {
  const path = join(root, relTarget);
  const fsLike = opts.fsLike ?? nodeFs;
  if (!fsLike.existsSync(path)) return null;
  return boundedWrite({
    path,
    content: fsLike.readFileSync(path, "utf8"),
    label: relTarget,
    overflowPath: join(root, overflowPathFor(relTarget)),
    ...opts,
  });
}

export function clearOverflow(root = ".", { fsLike = nodeFs } = {}) {
  const dir = join(root, MEMORY_OVERFLOW_DIR);
  if (!fsLike.existsSync(dir)) return [];
  const names = fsLike.readdirSync(dir).filter((n) => n.endsWith(".md"));
  for (const n of names) fsLike.rmSync(join(dir, n), { force: true });
  return names;
}

// The CLI runs only once this module has finished evaluating: memory-status.mjs and
// lib/overflow-prune.mjs import this module, so a top-level await of their dynamic import would
// deadlock on the cycle (Node exits 13, "unsettled top-level await").
async function cli(root, mode) {
  if (mode === "--clear-overflow") {
    const cleared = clearOverflow(root);
    console.log(
      cleared.length ? `Cleared ${cleared.length} overflow file(s).` : "No overflow files.",
    );
  } else if (mode === "--prune-overflow") {
    // Dynamic: lib/overflow-prune.mjs imports this module.
    const { formatPruneReport, pruneOverflow } = await import("./lib/overflow-prune.mjs");
    const r = pruneOverflow(root);
    for (const l of formatPruneReport(r)) console.log(l);
    if (r.checked) {
      const v = verdict({
        status: r.error ? "fail" : "pass",
        checked: r.checked,
        of: r.checked,
        unit: "overflow file(s)",
        ...(r.error ? { reason: r.error } : {}),
      });
      process.exit(report("memory-write", v));
    }
  } else if (mode === "--enforce") {
    const today = new Date().toISOString().slice(0, 10);
    for (const rel of [GAME_MEMORY, SESSION_NOTES, datedMemory(today)]) {
      const r = enforceFile(root, rel);
      if (r?.warning) console.log(r.warning);
    }
    console.log("Memory budget enforced.");
  } else {
    // Dynamic: memory-status.mjs imports this module, so a static import would be a cycle.
    const { memoryWarnings } = await import("./memory-status.mjs");
    const lines = memoryWarnings(root);
    console.log(lines.length ? lines.join("\n") : "Memory files are within budget; no overflow.");
    // The population is the three files SessionStart re-injects, so the answer can never be a pass
    // over nothing: an overflow record for any of them is a FAIL (something was dropped and is
    // waiting to be reviewed), and no overflow is a pass over a real denominator.
    const tracked = [
      GAME_MEMORY,
      SESSION_NOTES,
      datedMemory(new Date().toISOString().slice(0, 10)),
    ];
    const v = verdict({
      status: lines.length ? "fail" : "pass",
      checked: tracked.length,
      of: tracked.length,
      unit: "memory file(s)",
      ...(lines.length
        ? { reason: `${lines.length} overflow record(s) awaiting review in ${MEMORY_OVERFLOW_DIR}` }
        : {}),
    });
    process.exit(report("memory-write", v));
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  cli(process.cwd(), process.argv[2] ?? "--check");
