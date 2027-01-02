// The store's exclusive lock file. Split out of sprite-studio-fs.mjs (which re-exports every name
// here) when the release fence would have taken that file past the 300-line cap.
//
// A lock is a `wx`-created file holding { pid, at, token }. It is broken only after its 30s expiry,
// by exactly one breaker, and it is released only by the acquire that created it: the per-acquire
// token AND the file identity captured at creation must both still match. Every unlink — a break or
// a release — happens under `<lock>.break`, so nothing can replace the lock between the check that
// justified an unlink and the unlink itself.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { sleepSync } from "./lib/memory-lock.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const LOCK_EXPIRY_MS = 30_000;
export const LOCK_WAIT_MS = 10_000;
const POLL_MS = 25;

const lockError = (code, lockState, message) =>
  Object.assign(new StoreError(code, message), { lockState });

/**
 * What is at a lock path, WITHOUT collapsing the facts that decide what may be done to it:
 *   absent       — nothing there (ENOENT on stat or on the read): try to create it
 *   unverifiable — stat failed for another reason, or it is not a regular file: never broken
 *   held         — a parseable owner record; its age is measured from the record's own `at`
 *   unwritten    — empty: the creator's `wx` landed and its record has not (age from mtime)
 *   corrupt      — content that is not an owner record (age from mtime)
 *   unreadable   — a regular file whose content cannot be read (age from mtime)
 * Content that says nothing about age is never read as "infinitely old": the file's mtime is the
 * one clock such a lock still has. `id` is what a breaker re-checks before it unlinks.
 */
function examineLock(lockPath, now, stat) {
  let st;
  try {
    st = stat(lockPath, { bigint: true });
  } catch (e) {
    if (e.code === "ENOENT") return { state: "absent" };
    return { state: "unverifiable", cause: e.code ?? e.message, polls: true };
  }
  if (!st.isFile()) return { state: "unverifiable", cause: "not a regular file", polls: false };
  const id = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;
  const mtimeAge = now() - Number(st.mtimeNs / 1_000_000n);
  let text;
  try {
    text = readFileSync(lockPath, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { state: "absent" };
    return { state: "unreadable", age: mtimeAge, id };
  }
  if (text === "") return { state: "unwritten", age: mtimeAge, id };
  let rec = null;
  try {
    rec = JSON.parse(text);
  } catch {}
  if (rec === null || typeof rec !== "object" || !Number.isFinite(rec.at))
    return { state: "corrupt", age: mtimeAge, id };
  return { state: "held", age: now() - rec.at, pid: rec.pid, id };
}

/**
 * Take `<lock>.break`. Returns "taken", "held" (another unlinker is inside), or "vanished" (it was
 * there for the create and gone by the examine: nobody is inside any more, so look again at once).
 * A guard is held for one unlink; one older than the lock expiry belongs to a process that died
 * inside that window, and it is cleared by the same rule as a lock, and logged.
 */
function takeGuard(lockPath, { now, expiryMs, log, stat }) {
  const guard = `${lockPath}.break`;
  try {
    closeSync(openSync(guard, "wx"));
    return "taken";
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const g = examineLock(guard, now, stat);
  if (g.state === "absent") return "vanished";
  if (g.state === "unverifiable")
    throw lockError("LOCK_UNVERIFIABLE", "unverifiable", `${guard} cannot be examined: ${g.cause}`);
  if (g.age > expiryMs) {
    log(`[sprite-studio] clearing abandoned break guard ${guard} (age ${g.age}ms)`);
    rmSync(guard, { force: true });
  }
  return "held";
}

const dropGuard = (lockPath) => rmSync(`${lockPath}.break`, { force: true });

/**
 * Break a lock judged stale. Under the guard the breaker re-stats the lock and unlinks ONLY the exact
 * file it judged — same device, inode, size and mtime. Returns "broken"; "changed" when the file is
 * no longer the one judged, or the guard vanished (look again, never break); or "guarded".
 */
function breakLock(lockPath, judged, ctx) {
  const g = takeGuard(lockPath, ctx);
  if (g === "vanished") return "changed";
  if (g === "held") return "guarded";
  try {
    if (examineLock(lockPath, ctx.now, ctx.stat).id !== judged.id) return "changed";
    ctx.log(
      `[sprite-studio] breaking stale lock ${lockPath} (${judged.state}, owner pid ${judged.pid ?? "?"}, age ${judged.age}ms)`,
    );
    rmSync(lockPath, { force: true });
    return "broken";
  } finally {
    dropGuard(lockPath);
  }
}

/**
 * Returns the release handle `{ path, owner, token, id }`: `token` is written into the record, `id`
 * is the created file's `dev:ino`. Pass the handle, whole, to releaseLock.
 */
export function acquireLock(lockPath, opts = {}) {
  const {
    now = Date.now,
    pid = process.pid,
    waitMs = LOCK_WAIT_MS,
    expiryMs = LOCK_EXPIRY_MS,
    log = (m) => console.error(m),
    // Seams for the tests only. `stat`: a stat that fails with EACCES cannot be built on a test box
    // without ACL surgery. `onStale`: runs between judging a lock stale and breaking it, so a test
    // can put a second breaker in that window deterministically. Production callers pass neither.
    stat = statSync,
    onStale = () => {},
  } = opts;
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        const token = randomUUID();
        writeSync(fd, JSON.stringify({ pid, at: now(), token }));
        fsyncSync(fd);
        const st = fstatSync(fd, { bigint: true });
        return { path: lockPath, owner: pid, token, id: `${st.dev}:${st.ino}` };
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      // Windows answers EPERM while the previous holder's lock file is delete-pending: busy, not
      // forbidden. Poll until the deadline, then surface it.
      if (e.code === "EPERM" && process.platform === "win32" && now() < deadline) {
        sleepSync(POLL_MS);
        continue;
      }
      if (e.code !== "EEXIST") throw e;
    }
    const held = examineLock(lockPath, now, stat);
    if (held.state === "absent") continue;
    if (held.state === "unverifiable" && (!held.polls || now() >= deadline))
      throw lockError(
        "LOCK_UNVERIFIABLE",
        "unverifiable",
        `${lockPath} cannot be examined (${held.cause}); it is never broken`,
      );
    // An expired lock another unlinker is already inside is BUSY under its own name, "breaking",
    // so it is never reported as a fresh holder.
    let state = held.state;
    if (held.state !== "unverifiable" && held.age > expiryMs) {
      onStale(held);
      const outcome = breakLock(lockPath, held, { now, expiryMs, log, stat });
      if (outcome !== "guarded") continue;
      state = "breaking";
    }
    if (now() >= deadline)
      throw lockError(
        "LOCK_BUSY",
        state,
        `${lockPath} is held (${state}) by pid ${held.pid ?? "?"} (age ${held.age}ms); it expires after ${expiryMs}ms`,
      );
    sleepSync(POLL_MS);
  }
}

/** Whose lock is at `path`, as [result, why]. Runs under the guard; unlinks only on "released". */
function releaseOwned(held, stat) {
  let text;
  try {
    text = readFileSync(held.path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return ["already-gone", "no lock file"];
    return ["unverifiable", `cannot read it: ${e.code ?? e.message}`];
  }
  let rec = null;
  try {
    rec = JSON.parse(text);
  } catch {
    // Our own record is written before acquireLock returns, so an EMPTY lock is another acquire's.
    if (text === "") return ["not-owner", "another acquire's lock, its record not yet written"];
    return ["unverifiable", "its content is not a lock record"];
  }
  if (rec?.token !== held.token) return ["not-owner", `held by another acquire (pid ${rec?.pid})`];
  let st;
  try {
    st = stat(held.path, { bigint: true });
  } catch (e) {
    if (e.code === "ENOENT") return ["already-gone", "it vanished"];
    return ["unverifiable", `cannot stat it: ${e.code ?? e.message}`];
  }
  if (`${st.dev}:${st.ino}` !== held.id)
    return ["not-owner", "the file at that path is not the one this acquire created"];
  rmSync(held.path, { force: true });
  return ["released", ""];
}

/**
 * Release the lock `held` (acquireLock's handle) and say what happened, never collapsing the facts:
 *   released     — it was this acquire's lock, and it is deleted
 *   already-gone — no lock file (broken and released by others, or removed by hand)
 *   not-owner    — the lock there belongs to another acquire (other token, or a replaced file)
 *   unverifiable — whose lock it is cannot be established; it is left in place
 *   guard-busy   — another unlinker kept the guard past the wait; the lock is left to expire
 * Anything but "released" means this holder had lost exclusion, so it is logged. Nothing is ever
 * deleted that is not provably this acquire's, which is what stops a holder that ran past its
 * expiry from deleting the lock a breaker legitimately took.
 */
export function releaseLock(held, opts = {}) {
  const {
    now = Date.now,
    waitMs = LOCK_WAIT_MS,
    expiryMs = LOCK_EXPIRY_MS,
    log = (m) => console.error(m),
    stat = statSync, // test seam, as in acquireLock
  } = opts;
  if (
    typeof held?.path !== "string" ||
    typeof held.token !== "string" ||
    typeof held.id !== "string"
  )
    throw new StoreError("BAD_FIELD", "releaseLock needs the handle its acquireLock returned");
  const report = (result, why) => {
    if (result !== "released")
      log(`[sprite-studio] did not release ${held.path}: ${result} (${why})`);
    return result;
  };
  const deadline = now() + waitMs;
  for (;;) {
    let g;
    try {
      g = takeGuard(held.path, { now, expiryMs, log, stat });
    } catch (e) {
      if (e.code === "LOCK_UNVERIFIABLE") return report("unverifiable", e.message);
      // The guard could not be CREATED or cleared (its directory gone, EACCES, old-Windows EPERM).
      // That proves nothing about whose lock is there, and a throw from here escapes withLock's
      // finally and replaces the result of a body that already committed.
      return report("unverifiable", `cannot take the break guard: ${e.code ?? e.message}`);
    }
    if (g === "taken") break;
    if (g === "held") {
      if (now() >= deadline) return report("guard-busy", "the break guard stayed held");
      sleepSync(POLL_MS);
    }
  }
  try {
    return report(...releaseOwned(held, stat));
  } finally {
    dropGuard(held.path);
  }
}

export function withLock(lockPath, fn, opts = {}) {
  const held = acquireLock(lockPath, opts);
  try {
    return fn();
  } finally {
    releaseLock(held, { log: opts.log });
  }
}

export async function withLockAsync(lockPath, fn, opts = {}) {
  const held = acquireLock(lockPath, opts);
  try {
    return await fn();
  } finally {
    releaseLock(held, { log: opts.log });
  }
}
