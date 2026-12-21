// The art scan's persisted state (registry/scan-cache.json) and its batched event append.
//
// Version 2 holds a resumable state: `queue` (directories still to read in the current discovery
// round, unread children included), `dirs` ({ m: mtimeMs | null, sub: [child names], co?: true }
// per directory read), `retry` (directories with a failed probe), `verifyAfter` (the last path key
// the verify pass checked, null between cycles), `discovering`/`verifying` (which passes of the
// current generation are still running), `forced` (the current generation is a forced Rescan:
// no cached hash or directory listing is trusted until it ends), `policy` (the exclusion policy's
// hash, art-scan-policy.mjs: a change re-lists every folder) and the per-file size/mtime/sha cache. A cache of
// any other version keeps only its file hashes and failure cursors: every directory is read once
// more, which repairs what an older scanner lost (directories dropped by a partial pass, files
// whose first read failed).
//
// The cache is written tmp + rename. A busy rename (a concurrent session holding the file) is
// retried a few times, then the old cache is kept: the next scan redoes the work, nobody is told.
import { randomBytes } from "node:crypto";
import { newArtId, registryPaths, validateEvent } from "./art-registry.mjs";
import { withLock } from "./sprite-studio-lock.mjs";

export const CACHE_VERSION = 2;
const BUSY = new Set(["EPERM", "EBUSY", "EACCES", "EEXIST", "ENOTEMPTY"]);
const RENAME_TRIES = 5;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function readCache(path, fsLike, pathKey) {
  let raw = {};
  try {
    raw = JSON.parse(fsLike.readFileSync(path, "utf8")) ?? {};
  } catch {}
  const files = new Map();
  for (const [rel, f] of Object.entries(raw.files ?? {})) files.set(pathKey(rel), { rel, ...f });
  const current = raw.version === CACHE_VERSION;
  const dirs = {};
  if (current)
    for (const [d, v] of Object.entries(raw.dirs ?? {}))
      if (v && Array.isArray(v.sub))
        dirs[d] = { m: v.m ?? null, sub: v.sub, ...(v.co ? { co: true } : {}) };
  const strings = (a) =>
    current && Array.isArray(a) ? a.filter((x) => typeof x === "string") : [];
  return {
    dirs,
    checkouts: new Set(strings(raw.checkouts)),
    files,
    queue: strings(raw.queue),
    retry: new Set(strings(raw.retry)),
    verifyAfter: current && typeof raw.verifyAfter === "string" ? raw.verifyAfter : null,
    // The passes of the current generation still running. Both start together and the next
    // generation starts only when both have finished, so "complete" is reachable on any size.
    discovering: current && raw.discovering === true,
    verifying: current && raw.verifying === true,
    forced: current && raw.forced === true,
    policy: current && typeof raw.policy === "string" ? raw.policy : null,
    // The dirs git ignored at the last scan (art-git-paths.mjs): one no longer ignored relists.
    gitDirs: strings(raw.gitDirs),
    // Directories taken from the queue in the current discovery round (the progress numerator).
    dirsDone: current && Number.isInteger(raw.dirsDone) && raw.dirsDone >= 0 ? raw.dirsDone : 0,
    failuresCursor: { primary: 0, fallback: 0, ...(raw.failuresCursor ?? {}) },
  };
}

export function cacheBody(cache) {
  const files = {};
  for (const { rel, size, mtimeMs, sha256 } of cache.files.values())
    files[rel] = { size, mtimeMs, sha256 };
  return JSON.stringify({
    version: CACHE_VERSION,
    dirs: cache.dirs,
    checkouts: [...cache.checkouts].sort(),
    queue: cache.queue,
    retry: [...cache.retry].sort(),
    verifyAfter: cache.verifyAfter,
    discovering: cache.discovering,
    verifying: cache.verifying,
    forced: cache.forced === true,
    policy: cache.policy ?? null,
    ...(cache.gitDirs?.length ? { gitDirs: cache.gitDirs } : {}),
    dirsDone: cache.dirsDone,
    files,
    failuresCursor: cache.failuresCursor,
  });
}

/**
 * Start a generation when none is running. `full` forgets every stored directory mtime and starts
 * afresh; `force` (the manual Rescan) starts a FORCED generation unless one is already running, so
 * a continuation or a second click never resets its cursor. The scan clears `forced` when the
 * generation ends.
 */
export function beginGeneration(cache, { full = false, force = false } = {}) {
  if (full) for (const d of Object.values(cache.dirs)) d.m = null;
  if (full || (force && !cache.forced)) {
    cache.discovering = false;
    cache.verifying = false;
    if (force) cache.forced = true;
  }
  if (cache.discovering || cache.verifying) return;
  cache.discovering = true;
  cache.verifying = true;
  cache.queue = ["."];
  cache.verifyAfter = null;
  cache.dirsDone = 0;
}

/** How far the current generation is: folders taken / folders known (taken + still queued), and
 *  the verify pass's files checked / files to check. Each pair rises to N/N as the round ends. */
export const scanProgress = (cache, filesDone, filesKnown) => ({
  dirsDone: cache.dirsDone,
  dirsKnown: cache.dirsDone + cache.queue.length,
  filesDone,
  filesKnown,
});

/** tmp + rename with a short retry on a busy target. → true when written, false when kept. */
export function writeCacheBody(path, body, fsLike, { sleep = sleepSync } = {}) {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  fsLike.writeFileSync(tmp, body);
  for (let i = 1; ; i++) {
    try {
      fsLike.renameSync(tmp, path);
      return true;
    } catch (err) {
      if (i >= RENAME_TRIES || !BUSY.has(err?.code)) {
        try {
          fsLike.rmSync(tmp, { force: true });
        } catch {}
        return false;
      }
      sleep(15 * i);
    }
  }
}

/** Stamp, validate and append `events` under ONE lock and ONE append. Ids are unique in the batch
 *  and against `taken`; a preset `artId` that is free is kept, and so is a preset ISO `at` (an
 *  adopted worktree record keeps its original identity and time, plan 2026-11-18 §9.5.4).
 *  → the stamped events, in order. */
export function appendEvents(
  repoRoot,
  events,
  fsLike,
  { taken = new Set(), now = () => new Date() } = {},
) {
  if (!events.length) return [];
  const paths = registryPaths(repoRoot);
  const at = new Date(now()).toISOString();
  const out = events.map((ev) => {
    const e = { v: 1, ...ev };
    if (e.type === "created" || e.type === "observed") {
      while (!e.artId || taken.has(e.artId)) e.artId = newArtId();
      taken.add(e.artId);
    } // a relinked/enriched event names an existing record: its artId is never replaced
    if (e.type === "observed" && e.origin === undefined) e.origin = "unknown";
    e.at = typeof ev.at === "string" && ISO_RE.test(ev.at) ? ev.at : at;
    return validateEvent(e);
  });
  const lines = out.map((e) => `${JSON.stringify(e)}\n`).join("");
  fsLike.mkdirSync(paths.dir, { recursive: true });
  withLock(paths.lock, () => fsLike.appendFileSync(paths.events, lines));
  return out;
}

export function readPending(path, fsLike) {
  try {
    return fsLike
      .readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((l) => typeof l?.path === "string");
  } catch {
    return [];
  }
}
