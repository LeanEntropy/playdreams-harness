// THE MEMORY WRITE LOCK. `boundedWrite` is a read -> derive -> write transaction (read the
// existing file, decide what to drop, replace it atomically). The rename is atomic; the
// TRANSACTION was not, so two sessions compacting at the same second could each derive from the
// same pre-image and the later one would silently erase the earlier one's entries — and, worse,
// REPLACE its overflow record, which is the copy that made a drop recoverable.
//
// THE CONTRACT IS STILL "ALWAYS LANDS" (memory-write.mjs). A lock that can refuse a write is a
// lock that can lose the only pre-compaction save there was, so this one never refuses: it waits
// briefly, then proceeds WITHOUT the lock and says so in the returned warning.
//
// EXCLUSIVE MODE (`{ exclusive: true }`) is the other contract, for a DESTRUCTIVE read -> derive
// -> replace of a persona log (the /learn append, the archival rewrite): it waits the same bound,
// then runs NOTHING and throws LockBusyError (retriable). The lock records `<pid> <host> <token>`;
// a stale one is broken when it is older than staleMs AND its owner is provably dead (same host,
// process.kill(pid, 0) -> ESRCH; EPERM counts as alive), OR — whatever the pid says — when it is
// older than LOCK_HARD_CEILING_MS (these writes take milliseconds; a reused pid or a foreign host
// must not wedge a log forever). Either way only after re-reading the very token that was judged.
// Release deletes only a lock that still carries our token. `breakLock` is the operator override
// (memory-archive.mjs --break-lock). Shared/network filesystems are UNSUPPORTED: the hostname is
// not a reliable identity there, and neither is `wx`/rename atomicity.
//
// RESIDUAL RISK, stated plainly: strict exclusivity is not achievable portably without native
// locks. Between a token check and its unlink (takeover or release) another writer can replace
// the lock, so two writers can briefly both believe they hold it. The persona-log writers
// (lib/persona-log-write.mjs) re-read the log right before replacing it, which catches most such
// overlaps as a retriable conflict — but a read followed by a rename is NOT an atomic
// compare-and-swap: if this double-owner race happens AND one writer's compare-to-rename window
// overlaps the other's whole cycle, the later rename silently drops the earlier write. That loss
// is detected after every approve and recovered by `lesson-propose.mjs reconcile` (the approved
// candidates are the journal).

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

/** How long a caller waits for a held lock before proceeding without it. */
export const LOCK_WAIT_MS = 2000;
/** A lock file older than this belonged to a process that died holding it. */
export const LOCK_STALE_MS = 60_000;
/** An exclusive lock older than this is broken whatever its pid/host say (reuse, foreign host). */
export const LOCK_HARD_CEILING_MS = 10 * 60_000;

const defaultFs = { mkdirSync, readFileSync, rmSync, statSync, writeFileSync };

/** An exclusive acquisition that timed out: nothing ran, nothing was written — retry. */
export class LockBusyError extends Error {
  constructor(lock, why) {
    super(
      `[memory] the write lock ${lock} is held by another writer (${why}) — nothing was written; retry`,
    );
    this.name = "LockBusyError";
    this.code = "ELOCKBUSY";
    this.retriable = true;
    this.unverifiable = true; // the write could not run: verdict.mjs `unverifiable`, not a refusal
    this.lock = lock;
  }
}

/** Windows-safe synchronous pause. */
export function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export const lockPathFor = (path) => `${path}.lock`;

/**
 * Run `fn` holding an exclusive `<path>.lock`. Returns `{ value, held, warning }` — `held` is
 * false when the lock could not be taken and `fn` ran anyway, with `warning` saying why. With
 * `exclusive: true` a lock that cannot be taken throws LockBusyError and `fn` never runs.
 */
export function withLock(path, fn, opts = {}) {
  const {
    fsLike = defaultFs,
    waitMs = LOCK_WAIT_MS,
    staleMs = LOCK_STALE_MS,
    now = Date.now,
    sleep = sleepSync,
    exclusive = false,
  } = opts;
  const lock = lockPathFor(path);
  const token = `${process.pid} ${hostname()} ${Date.now().toString(36)}${Math.random().toString(36).slice(2)}\n`;
  const ctx = { fsLike, waitMs, staleMs, now, sleep, exclusive, token };
  const { held, warning } = acquire(lock, ctx);
  if (exclusive && !held) throw new LockBusyError(lock, warning);
  try {
    return { value: fn(), held, warning };
  } finally {
    if (held) release(lock, ctx);
  }
}

function release(lock, { fsLike, exclusive, token }) {
  try {
    // Exclusive: remove only OUR lock — a dead-owner breaker may have replaced it meanwhile. The
    // check-then-unlink window is the documented residual (header: detected + reconciled).
    if (exclusive && fsLike.readFileSync(lock, "utf8") !== token) return;
    fsLike.rmSync(lock, { force: true });
  } catch {
    /* a lock we cannot remove goes stale on its own in LOCK_STALE_MS */
  }
}

function acquire(lock, { fsLike, waitMs, staleMs, now, sleep, exclusive, token }) {
  const deadline = now() + waitMs;
  let delay = 5;
  for (;;) {
    try {
      fsLike.mkdirSync(dirname(lock), { recursive: true });
      // `wx` is the exclusive-create the whole design rests on: it is one syscall, it is atomic
      // on every filesystem we run on, and it needs no daemon.
      fsLike.writeFileSync(lock, token, { flag: "wx" });
      return { held: true, warning: null };
    } catch (err) {
      if (err?.code !== "EEXIST") {
        return {
          held: false,
          warning: `[memory] could not take the write lock ${lock} (${err?.code ?? err?.message}) — writing without it.`,
        };
      }
      // The deadline is re-checked before every retry, stale break included: a stat that keeps
      // throwing must not spin this loop forever.
      const broke = exclusive
        ? breakIfOwnerDead(lock, { fsLike, staleMs, now })
        : breakIfStale(lock, { fsLike, staleMs, now });
      if (broke && now() < deadline) continue;
      if (now() >= deadline) {
        return {
          held: false,
          warning: `[memory] the write lock ${lock} stayed held for ${waitMs}ms — writing without it; a concurrent session's entries may be lost.`,
        };
      }
      sleep(delay);
      delay = Math.min(delay * 2, 200);
    }
  }
}

function breakIfStale(lock, { fsLike, staleMs, now }) {
  try {
    if (now() - fsLike.statSync(lock).mtimeMs <= staleMs) return false;
    fsLike.rmSync(lock, { force: true });
    return true;
  } catch {
    // It vanished (the holder finished) or cannot be stat'ed — either way, retry the create.
    return true;
  }
}

/** true only when `pid` provably no longer runs here: ESRCH. EPERM (someone else's) is alive. */
export function ownerIsDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

// Exclusive takeover: old AND the recorded owner is provably dead on THIS host — or past the hard
// ceiling, whoever it names — then the token that was judged is re-read right before the unlink,
// so a lock re-acquired meanwhile is left alone.
function breakIfOwnerDead(lock, { fsLike, staleMs, now }) {
  let token;
  let age;
  try {
    age = now() - fsLike.statSync(lock).mtimeMs;
    if (age <= staleMs) return false;
    token = fsLike.readFileSync(lock, "utf8");
  } catch {
    return true; // it vanished (the holder finished) — retry the create
  }
  const [pid, host] = token.trim().split(/\s+/);
  const dead = host === hostname() && ownerIsDead(Number(pid));
  if (!dead && age <= LOCK_HARD_CEILING_MS) return false;
  try {
    if (fsLike.readFileSync(lock, "utf8") !== token) return false;
    fsLike.rmSync(lock, { force: true });
    return true;
  } catch {
    return true;
  }
}

/**
 * The OPERATOR override for a lock that wedged a log: remove `<path>.lock` (or `path` itself when
 * it already ends in `.lock`) whatever its owner, and say whose it was — pid, host, age; never the
 * token. null when there is no lock. Only ever called from an explicit --break-lock.
 */
export function breakLock(path, { fsLike = defaultFs, now = Date.now } = {}) {
  const lock = String(path).endsWith(".lock") ? String(path) : lockPathFor(path);
  let content;
  let ageMs;
  try {
    ageMs = Math.max(0, now() - fsLike.statSync(lock).mtimeMs);
    content = fsLike.readFileSync(lock, "utf8");
  } catch {
    return null;
  }
  const [pid = "?", host = "?"] = content.trim().split(/\s+/);
  fsLike.rmSync(lock, { force: true });
  return { lock, pid, host, ageMs };
}
