// Commit dates for the Art Studio's date rule 2 "Committed" (plan 2026-11-20 §6.8, task I3): the
// committer date of the last commit that changed each art path, as of the canonical head.
//
// commitDates — async, off the read path: run through the git job queue (art-index-jobs.mjs, as a
//   `{ key, run }` question from commitDateQuestions). One `git log --name-only -z` over the art
//   scope, cached per (canonical head, scope) in `commit-dates.json` and extended incrementally:
//   when the head moves, one `git log --boundary old..new` (no pathspec, so `old` shows as a
//   boundary commit exactly when it is an ancestor of `new`); a rewritten history (old is no
//   ancestor) re-reads the whole log once. Merges count only for bytes the merge itself made
//   (dense combined diff), so merged-in work keeps the date of the commit that made it. A failed
//   or timed-out call yields the empty answer (gitFailed() says so) and caches nothing: file time
//   (rule 3) applies until the dates land.
// readCommitDates / commitDateQuestions — filesystem reads only, never git.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import nodePath, { join } from "node:path";
import {
  checkoutsDir,
  failedAnswer,
  GIT_TIMEOUT_MS,
  publish,
  readJson,
  runTimed,
} from "./art-checkout-git-io.mjs";
import { pathKey } from "./art-registry.mjs";
import { isMediaPath } from "./art-registry-media.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const COMMIT_DATES_FILE = "commit-dates.json";
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const isCommit = (s) => typeof s === "string" && COMMIT.test(s);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const FORMAT = "--format=%x01%m%H%x09%ct";
const LOG = ["log", FORMAT, "--name-only", "-z", "--no-renames", "--diff-merges=dense-combined"];
// The first full read walks the whole history: allow it a few call budgets (the queue bounds a
// question at four).
const FULL_LOG_CALLS = 3;
const memo = new Map(); // file path → { sig, head, key, map }

const safeRel = (rel) =>
  typeof rel === "string" && rel !== "" && !escapesDir(nodePath.normalize(rel));
const scopeOf = (scopeDirs) => [...new Set(scopeDirs ?? [])].filter(safeRel).sort();
/** The key commit-dates.json is stored under: the art scope (the head is stored beside it). */
export const commitDatesKey = (scopeDirs) => sha256(scopeOf(scopeDirs).join("\n"));
const fileOf = (home) => join(checkoutsDir(home), COMMIT_DATES_FILE);

const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
};

const validStore = (s, key) =>
  s?.v === 1 &&
  s.key === key &&
  isCommit(s.head) &&
  s.dates !== null &&
  typeof s.dates === "object";

/** Parse the log: Map<pathKey, newest ms> over in-scope media paths; boundary commit ids. */
function parseLog(text, dirs) {
  const dates = new Map();
  const boundary = new Set();
  const inScope = dirs.length ? new Set(dirs) : null;
  let atMs = null;
  for (const raw of text.split("\0")) {
    const t = raw.replace(/^\n/, "");
    if (t.startsWith("\x01")) {
      const [id, unix] = t.slice(2).split("\t");
      if (t[1] === "-") {
        boundary.add(id);
        atMs = null; // a boundary commit is outside the range: its paths do not count
      } else atMs = Number(unix) * 1000 || null;
      continue;
    }
    if (!t || atMs === null || !safeRel(t) || !isMediaPath(t)) continue;
    if (inScope && !inScope.has(t.split("/")[0])) continue;
    const k = pathKey(t);
    if (atMs > (dates.get(k) ?? -1)) dates.set(k, atMs);
  }
  return { dates, boundary };
}

const toMap = (dates) => new Map(Object.entries(dates ?? {}).filter(([, v]) => Number.isFinite(v)));

/**
 * The stored dates for `canonicalHead` and `scopeDirs`, or an empty Map when they have not landed
 * (or are for another head). Filesystem only.
 * @returns {Map<string, number>} pathKey → committer time (ms)
 */
export function readCommitDates(home, canonicalHead, scopeDirs, { fsLike = nodeFs } = {}) {
  if (!isCommit(canonicalHead)) return new Map();
  const key = commitDatesKey(scopeDirs);
  const path = fileOf(home);
  const sig = statSig(fsLike, path);
  const m = memo.get(path);
  if (m && m.sig === sig && m.head === canonicalHead && m.key === key) return m.map;
  const s = readJson(path, fsLike);
  const map = validStore(s, key) && s.head === canonicalHead ? toMap(s.dates) : new Map();
  memo.set(path, { sig, head: canonicalHead, key, map });
  return map;
}

/**
 * Questions for the git job queue: one when the stored dates are not for this head and scope,
 * none otherwise. `nb` = the fold's `needs.branches` ({ canonicalHead, scopeDirs }).
 */
export function commitDateQuestions(home, nb, { fsLike = nodeFs } = {}) {
  const head = nb?.canonicalHead;
  if (!isCommit(head)) return [];
  const scopeDirs = scopeOf(nb.scopeDirs);
  const key = commitDatesKey(scopeDirs);
  const s = readJson(fileOf(home), fsLike);
  if (validStore(s, key) && s.head === head) return [];
  return [
    {
      key: `commit-dates:${home}:${key}:${head}`,
      run: (o) => commitDates(home, head, scopeDirs, o),
    },
  ];
}

/**
 * Committer date of the last commit that changed each art path, as of `head`.
 * @param {{ runGit?: Function, timeoutMs?: number, fsLike?: object }} opts
 * @returns {Promise<Map<string, number>>} pathKey → ms; failedAnswer(empty) on a git failure
 */
export async function commitDates(home, head, scopeDirs, opts = {}) {
  if (!isCommit(head)) return failedAnswer(new Map());
  const fsLike = opts.fsLike ?? nodeFs;
  const dirs = scopeOf(scopeDirs);
  const key = commitDatesKey(dirs);
  const stored = readJson(fileOf(home), fsLike);
  const ok = validStore(stored, key);
  if (ok && stored.head === head) return toMap(stored.dates);
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
  let dates = null;
  try {
    if (ok) {
      const args = [...LOG, "--boundary", `${stored.head}..${head}`];
      const r = parseLog(await runTimed(opts.runGit, args, { cwd: home, timeoutMs }), dirs);
      if (r.boundary.has(stored.head)) dates = { ...stored.dates, ...Object.fromEntries(r.dates) };
    }
    if (!dates) {
      const args = [...LOG, head, ...(dirs.length ? ["--", ...dirs] : [])];
      const text = await runTimed(opts.runGit, args, {
        cwd: home,
        timeoutMs: timeoutMs * FULL_LOG_CALLS,
      });
      dates = Object.fromEntries(parseLog(text, dirs).dates);
    }
  } catch {
    return failedAnswer(new Map());
  }
  publish(home, COMMIT_DATES_FILE, () => ({ v: 1, key, head, dates }), { fsLike });
  return toMap(dates);
}
