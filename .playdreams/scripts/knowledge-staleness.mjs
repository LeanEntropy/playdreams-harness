#!/usr/bin/env node
// ADVISORY KNOWLEDGE STALENESS — arithmetic aging over the consumption log, and nothing else.
//   node .playdreams/scripts/knowledge-staleness.mjs --report [--all] [--json] [--root <dir>]
//
// Hermes Agent's cheap half (age a doc that nobody consults) is genuinely free; its expensive half
// (an LLM deciding what to consolidate) is off even for Hermes. This is the cheap half only:
// counting, subtracting dates, and printing a list. It ARCHIVES NOTHING, WARNS NOBODY, GATES ON
// NOTHING, and is deliberately not wired to a hook or the SessionStart banner — a line printed
// every session is a line people learn to skip.
//
// TWO THINGS KEEP IT HONEST:
//  1. THE COVERAGE GATE. "Never read since we started counting yesterday" and "never read in a
//     month of work" are different facts, and only the second is evidence. Coverage is the
//     OBSERVATION WINDOW — `lastAt - firstAt` — and it must also be RECENT: a log that stops a
//     month ago cannot say a doc went unread since. Below MIN_SESSIONS_OBSERVED distinct sessions,
//     MIN_WINDOW_DAYS of span, or with the newest row older than RECENT_WITHIN_DAYS, EVERY verdict
//     is `insufficient-data` and the report says what coverage is missing.
//  2. THE TWO PROTECTED CLASSES (`knowledge-classes.mjs`): `pinned` (episodic material — release,
//     security, migration) and `must-retain` (referenced by a hook, CLI, command, persona, skill
//     or the doctrine). Neither ever ages.
//
// KNOWN BLIND SPOT, stated rather than papered over: the instrument only sees TOOL-MEDIATED reads.
// A doc read with `cat` in a Bash call, or pasted into a dispatch prompt, records zero reads. That
// is the main reason must-retain is computed from references instead of trusted to the counter,
// and the main reason nothing here is allowed to become a gate.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { pinnedReason } from "./knowledge-classes.mjs";
import { knowledgeInventory, normalizeRel } from "./knowledge-paths.mjs";
import { knowledgeRows } from "./knowledge-report.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { HARNESS_ROOT, TELEMETRY_LOG } from "./paths.mjs";
import { canonicalToProjected } from "./projection-build.mjs";
import { report } from "./verdict.mjs";

// Ten sessions is roughly a working fortnight of harness use: below it the log describes one
// person's afternoon, and "unread" is a statement about the sample, not about the doc.
export const MIN_SESSIONS_OBSERVED = 10;
// Two weeks spans both a design phase and an implementation phase, so a doc that only one of the
// two ever opens still gets its chance to be read inside the window. Measured first-row to
// last-row: age since the first row is not a window — ten sessions in one afternoon a month ago
// would otherwise "cover" a month it observed nothing of.
export const MIN_WINDOW_DAYS = 14;
// ...and the window has to reach the present. The same two weeks that make a window wide enough
// make a gap that wide a blind spot: with nothing logged for longer, "unconsulted" is a statement
// about the instrument having stopped, not about the doc.
export const RECENT_WITHIN_DAYS = 14;
// Six weeks — longer than any single feature arc in this harness, so a doc that was neither read
// nor maintained across one was not merely between uses.
export const STALE_AFTER_DAYS = 45;

export const DAY_MS = 86_400_000;
export const VERDICTS = Object.freeze([
  "active",
  "unconsulted",
  "stale",
  "pinned",
  "must-retain",
  "insufficient-data",
]);

const days = (from, now) => (from ? (now - Date.parse(from)) / DAY_MS : Number.POSITIVE_INFINITY);

/**
 * Is the telemetry window wide enough for ANY staleness claim? Returns the two measurements plus
 * `sufficient` and, when it is not, the human list of what is missing.
 */
export function coverage(events, { now = Date.now() } = {}) {
  const sessions = new Set();
  let first = null;
  let last = null;
  for (const e of events) {
    if (e?.kind !== "knowledge") continue;
    if (e.session) sessions.add(e.session);
    const ts = e.ts ? String(e.ts) : null;
    if (!ts) continue;
    if (!first || ts < first) first = ts;
    if (!last || ts > last) last = ts;
  }
  // The SPAN the log actually observed, not its age.
  const windowDays =
    first && last ? Math.max(0, (Date.parse(last) - Date.parse(first)) / DAY_MS) : 0;
  const staleByDays = last
    ? Math.max(0, (now - Date.parse(last)) / DAY_MS)
    : Number.POSITIVE_INFINITY;
  const missing = [];
  if (sessions.size < MIN_SESSIONS_OBSERVED)
    missing.push(`${sessions.size} of ${MIN_SESSIONS_OBSERVED} distinct sessions observed`);
  if (windowDays < MIN_WINDOW_DAYS)
    missing.push(
      `${windowDays.toFixed(1)} of ${MIN_WINDOW_DAYS} days observed (first row to last)`,
    );
  if (staleByDays > RECENT_WITHIN_DAYS)
    missing.push(
      Number.isFinite(staleByDays)
        ? `newest row is ${staleByDays.toFixed(1)} days old, over the ${RECENT_WITHIN_DAYS}-day recency limit`
        : "no dated rows at all",
    );
  return {
    sessions: sessions.size,
    windowDays: Number(windowDays.toFixed(1)),
    staleByDays: Number.isFinite(staleByDays) ? Number(staleByDays.toFixed(1)) : null,
    firstAt: first,
    lastAt: last,
    sufficient: missing.length === 0,
    missing,
  };
}

/** `Map<projectedPath, canonicalPath>` — every generated `.claude/**` file's source of truth. */
export function canonicalMap(inventory) {
  const m = new Map();
  for (const e of inventory) {
    const proj = canonicalToProjected(e.rel);
    if (proj) m.set(normalizeRel(proj), e.rel);
  }
  return m;
}

const gitRunner = (root) => (args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * Last commit date per path, from ONE `git log --name-only` walk rather than N spawns (a process
 * costs ~0.5 s on Windows; 200 of them is a minute). Anything git has never seen — an untracked
 * or brand-new file — falls back to its mtime, so the map is always total.
 */
export function lastChangedMap(paths, root = ".", { runGit, fsLike = nodeFs } = {}) {
  const out = new Map();
  const run = runGit || gitRunner(root);
  const wanted = paths.map(normalizeRel);
  for (let i = 0; i < wanted.length; i += 150) {
    const chunk = wanted.slice(i, i + 150);
    let text = "";
    try {
      text = run(["log", "--format=%x00%cI", "--name-only", "--no-renames", "--", ...chunk]);
    } catch {
      text = ""; // not a repo, or git absent — every path falls through to mtime
    }
    let ts = null;
    for (const raw of String(text).split("\n")) {
      const l = raw.replace(/\r$/, "");
      if (l.startsWith("\0")) {
        ts = l.slice(1);
        continue;
      }
      if (!l || !ts) continue;
      const rel = normalizeRel(l);
      if (!out.has(rel)) out.set(rel, ts); // git log is newest-first
    }
  }
  for (const rel of wanted) {
    if (out.has(rel)) continue;
    try {
      out.set(rel, new Date(fsLike.statSync(nodePath.join(root, rel)).mtimeMs).toISOString());
    } catch {
      out.set(rel, null);
    }
  }
  return out;
}

/**
 * The verdict for ONE file. Pure arithmetic and two lookups — no text judgement anywhere.
 * Order matters: the protected classes are decided BEFORE the coverage gate, because they are
 * true regardless of how much telemetry exists.
 */
export function classifyRow(row, { sufficient, now, windowDays }) {
  const pin = pinnedReason(row.path);
  if (pin) return { verdict: "pinned", reason: pin };
  if (row.reference)
    return {
      verdict: "must-retain",
      reason: `referenced by ${row.reference.sourceClass} ${row.reference.source}`,
    };
  if (!sufficient)
    return { verdict: "insufficient-data", reason: "telemetry window too narrow to decide" };
  const never = row.readCount === 0;
  const readAge = never ? windowDays : days(row.lastReadAt, now);
  const changeAge = days(row.lastChangedAt, now);
  if (readAge < STALE_AFTER_DAYS)
    return never
      ? { verdict: "unconsulted", reason: `zero reads in ${readAge.toFixed(0)}d of log` }
      : { verdict: "active", reason: `last read ${readAge.toFixed(0)}d ago` };
  if (changeAge < STALE_AFTER_DAYS)
    return {
      verdict: never ? "unconsulted" : "active",
      reason: `edited ${changeAge.toFixed(0)}d ago — maintained, not abandoned`,
    };
  return {
    verdict: "stale",
    reason: never
      ? `never read in ${readAge.toFixed(0)}d, unchanged for ${changeAge.toFixed(0)}d`
      : `last read ${readAge.toFixed(0)}d ago, unchanged for ${changeAge.toFixed(0)}d`,
  };
}

/**
 * One row per CANONICAL knowledge file. Reads of a generated `.claude/**` projection are folded
 * onto its canonical source before aggregation, and the projections themselves never appear —
 * flagging a generated file would be advice to edit a file a hook forbids editing.
 */
export function stalenessRows({
  inventory,
  events,
  lastChanged = new Map(),
  references = new Map(),
  now = Date.now(),
}) {
  const cmap = canonicalMap(inventory);
  const folded = events.map((e) =>
    e?.kind === "knowledge" && cmap.has(normalizeRel(e.path ?? ""))
      ? { ...e, path: cmap.get(normalizeRel(e.path)) }
      : e,
  );
  const byPath = new Map(knowledgeRows(folded).map((r) => [r.path, r]));
  const cov = coverage(events, { now });
  return inventory
    .filter((e) => !normalizeRel(e.rel).startsWith(".claude/"))
    .map((e) => {
      const r = byPath.get(e.rel);
      const row = {
        path: e.rel,
        docKind: e.kind,
        readCount: r?.reads ?? 0,
        distinctSessions: r?.sessions ?? 0,
        lastReadAt: r?.lastRead ?? null,
        lastChangedAt: lastChanged.get(e.rel) ?? null,
        reference: references.get(e.rel) ?? null,
      };
      const c = classifyRow(row, {
        sufficient: cov.sufficient,
        now,
        windowDays: cov.windowDays,
      });
      const cls = c.verdict === "pinned" || c.verdict === "must-retain" ? c.verdict : "unprotected";
      return { ...row, class: cls, verdict: c.verdict, reason: c.reason };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** The one line `telemetry-report.mjs --knowledge` appends — only once the gate is met. */
export function pointerLine(events, { now = Date.now() } = {}) {
  const cov = coverage(events, { now });
  if (!cov.sufficient) return null;
  return `staleness: ${cov.sessions} sessions over ${cov.windowDays}d of log — advisory aging is decidable; run \`node .playdreams/scripts/knowledge-staleness.mjs --report\``;
}

// NO top-level await here. The report module imports this one back, so awaiting a dynamic import
// of it at module scope deadlocks the cycle: this module never finishes evaluating, and the import
// it is waiting on never resolves. An unawaited async main() finishes evaluation first.
async function main() {
  const argv = process.argv.slice(2);
  const flag = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
  };
  const root = flag("root", HARNESS_ROOT);
  const { readEvents } = await import("./telemetry.mjs");
  const { runReport } = await import("./knowledge-staleness-report.mjs");
  const out = runReport({
    inventory: knowledgeInventory(root),
    events: readEvents(nodePath.join(root, TELEMETRY_LOG)),
    root,
    all: argv.includes("--all"),
    json: argv.includes("--json"),
  });
  console.log(out.text);
  process.exit(report("knowledge-staleness", out.verdict));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) main();
