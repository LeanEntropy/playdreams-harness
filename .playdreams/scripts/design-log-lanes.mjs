#!/usr/bin/env node
// design-log-lanes — per-lane design-log append + Civi's merge step (3.3).
//
// Parallel lanes (sessions, dispatches, worktrees) that each edited `.playdreams/var/civi/design-log.md`
// collided: two picked the same entry number, or two worktrees appended at the file's end and
// conflicted on merge. Now a lane never touches the log. It appends one JSON line to ITS OWN inbox,
// `.playdreams/var/design-log-lanes/<lane>.jsonl` (locked, append-only), and Civi — the single writer
// of the merged log — folds every unmerged lane entry into it, numbered, under the log's EXCLUSIVE
// persona-log lock (lib/memory-lock.mjs — the same lock archival takes) and
// through guardedReplace. Merging is idempotent: each merged entry ends with a
// `<!-- lane-entry: <id> -->` marker, and an id already in the log is never merged again. Lane files
// are only ever appended, so a merge cannot race a lane's append into a lost entry.
//
// A lesson is not log content: an entry an older harness queued for one (`lessonId`) is never merged.
// Wired in: Civi's merge runs automatically when Civi starts (`ownership.mjs --set-track
// civi` / `--claim-track civi`) and when a dispatched Civi stops (hooks/ownership-grant.mjs).
//
//   node design-log-lanes.mjs append <lane> --title "<t>" (--body "<text>" | --body-file <p>) [--root <dir>]
//   node design-log-lanes.mjs pending [--root <dir>]     # unmerged entries, read-only
//   node design-log-lanes.mjs merge   [--root <dir>]     # Civi only: fold lanes into the design log
import "./lib/script-run.mjs";
import { randomBytes } from "node:crypto";
import nodeFs, { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { designLogNumbers } from "./design-verify.mjs";
import { withLock } from "./lib/memory-lock.mjs";
import { guardedReplace } from "./lib/persona-log-write.mjs";
import { migrateRelocated } from "./lib/relocated-file.mjs";
import { DESIGN_LOG, HARNESS_ROOT, VAR_DIR } from "./paths.mjs";
import { withFileLock } from "./sprint-status.mjs";

// Per-lane design-log inboxes: one append-only JSONL per lane, so parallel lanes (sessions,
// worktrees) never write the same file; Civi merges them into DESIGN_LOG. Outside var/civi/ (Civi's
// single-write class) and outside var/state/ (gitignored), so a worktree lane's entries arrive with
// a plain merge — each lane its own file, no conflict. Lives here, not in the pinned paths.mjs.
export const DESIGN_LOG_LANES = `${VAR_DIR}/design-log-lanes`;

export const LANE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MARKER_RE = /<!-- lane-entry: (\S+)/g;
const LOG_TITLE = "# Design Log";
// Appends must not be lost: wait well past the dev-failures default, then fail LOUD (exit 1)
// instead of failing open — a dropped design decision is worse than a retried call.
const LANE_LOCK = { retries: 400, backoffMs: 10 };

export { LESSON_LANE, mergeInto, retractLaneEntry } from "./lib/lesson-frozen.mjs";

export const laneFile = (root, lane) => join(root, DESIGN_LOG_LANES, `${lane}.jsonl`);

function assertLane(lane) {
  if (!LANE_RE.test(String(lane ?? "")))
    throw new Error(`[design-log-lanes] invalid lane "${lane}" (letters, digits, . _ -; max 64)`);
}

function appendRecord(root, lane, rec) {
  const file = laneFile(root, lane);
  const held = withFileLock(
    file,
    () => appendFileSync(file, `${JSON.stringify(rec)}\n`),
    LANE_LOCK,
  );
  if (!held.ok)
    throw new Error(`[design-log-lanes] lane ${lane} is locked (${held.reason}); retry`);
  return rec;
}

const newId = (lane, ts) => `${lane}.${Date.parse(ts)}.${randomBytes(4).toString("hex")}`;

/**
 * Append one entry to a lane's inbox. Returns the stored record. Throws on lock timeout.
 */
export function appendLaneEntry(
  lane,
  { title, body },
  { root = HARNESS_ROOT, now = () => new Date() } = {},
) {
  assertLane(lane);
  const t = String(title ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const b = String(body ?? "").trim();
  if (!t) throw new Error("[design-log-lanes] an entry needs a --title");
  if (!b) throw new Error("[design-log-lanes] an entry needs a --body");
  const ts = now().toISOString();
  const rec = { id: newId(lane, ts), lane, ts, title: t, body: b };
  return appendRecord(root, lane, rec);
}

/** Every well-formed record in one lane file. A torn/garbled line is skipped (picked up next merge). */
export function readLane(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.id === "string") out.push(r);
    } catch {
      /* a line still being written, or damaged — never marked merged, so never lost */
    }
  }
  return out;
}

function allRecords(root) {
  const dir = join(root, DESIGN_LOG_LANES);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl") && LANE_RE.test(f.slice(0, -6)))
    .sort()
    .flatMap((f) => readLane(join(dir, f)));
}

const isEntry = (r) => typeof r.title === "string" && typeof r.body === "string" && !r.lessonId;

/** Every entry record across all lanes (an older harness's lesson records excluded). */
export const allLaneEntries = (root = HARNESS_ROOT) => allRecords(root).filter(isEntry);

export const mergedIds = (logText = "") =>
  new Set([...logText.matchAll(MARKER_RE)].map((m) => m[1]));

const byTime = (a, b) =>
  String(a.ts).localeCompare(String(b.ts)) ||
  String(a.lane).localeCompare(String(b.lane)) ||
  a.id.localeCompare(b.id);

/** Unmerged lane entries, oldest first (deduped by id). */
export function pendingEntries(root = HARNESS_ROOT, log = readLog(join(root, DESIGN_LOG))) {
  const logText = log ?? "";
  const done = mergedIds(logText);
  const seen = new Set();
  return allLaneEntries(root)
    .sort(byTime)
    .filter((r) => {
      if (done.has(r.id) || seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
}

function readLog(p, fsLike = nodeFs) {
  return fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : null;
}

export function renderEntry(n, r) {
  const body = r.body
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  return `## ${n}. ${r.title}\n\n${body}\n\n<!-- lane-entry: ${r.id} lane=${r.lane} ts=${r.ts} -->\n`;
}

/** Pure: the log text with `entries` appended, numbered after the log's highest entry. */
export function mergeText(logText, entries) {
  let text = logText || `${LOG_TITLE}\n`;
  let n = Math.max(0, ...designLogNumbers(text));
  const numbers = [];
  for (const r of entries) {
    n += 1;
    numbers.push(n);
    text = `${text.replace(/\n*$/, "\n")}\n${renderEntry(n, r)}`;
  }
  return { text, numbers };
}

// `before` is the log as the caller read it (null = absent); the write goes through guardedReplace,
// so a log that changed since is a retriable LogConflictError, never a lost entry.
function foldInto(root, before, fsLike) {
  const pending = pendingEntries(root, before ?? "");
  if (!pending.length) return { merged: 0, numbers: [], ids: [] };
  const { text, numbers } = mergeText(before ?? "", pending);
  guardedReplace(join(root, DESIGN_LOG), before, text, { fsLike });
  return { merged: pending.length, numbers, ids: pending.map((r) => r.id) };
}

/** Civi's merge: fold every unmerged lane entry into the design log, under the log's lock. */
export function mergeLanes({ root = HARNESS_ROOT, fsLike = nodeFs, lockOpts = {} } = {}) {
  const logPath = join(root, DESIGN_LOG);
  return withLock(
    logPath,
    () => {
      migrateRelocated(root, DESIGN_LOG, fsLike); // a legacy log moves, never gets shadowed
      return foldInto(root, readLog(logPath, fsLike), fsLike);
    },
    { fsLike, ...lockOpts, exclusive: true },
  ).value;
}

/** The automatic merge at Civi's start/stop hook points: cheap when there is nothing, never throws. */
export function autoMerge(root = HARNESS_ROOT) {
  try {
    if (!existsSync(join(root, DESIGN_LOG_LANES))) return null;
    const r = mergeLanes({ root });
    return r.merged
      ? `[design-log] merged ${r.merged} lane entr${r.merged === 1 ? "y" : "ies"}`
      : null;
  } catch (e) {
    return `[design-log] lane merge skipped: ${e.message} — run: node .playdreams/scripts/design-log-lanes.mjs merge`;
  }
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? HARNESS_ROOT;
  const [cmd, lane] = argv;
  try {
    let res;
    if (cmd === "append") {
      const bodyFile = flag("body-file");
      const body = bodyFile ? readFileSync(bodyFile, "utf8") : flag("body");
      res = appendLaneEntry(lane, { title: flag("title"), body }, { root });
    } else if (cmd === "pending") res = pendingEntries(root);
    else if (cmd === "merge") res = mergeLanes({ root });
    else {
      console.error(
        "usage: node design-log-lanes.mjs append <lane> --title <t> (--body <b> | --body-file <p>) | pending | merge [--root <dir>]",
      );
      process.exit(1);
    }
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
