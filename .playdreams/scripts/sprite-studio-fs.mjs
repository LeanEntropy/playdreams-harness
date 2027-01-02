// Durable write primitives. Two rules: a contended lock REFUSES (unlike lib/memory-lock,
// which is allowed to bypass), and every file lands by rename out of tmp/ so a reader never
// sees a half-written document. The lock itself lives in sprite-studio-lock.mjs and is re-exported
// here, so every caller keeps importing it from this module.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { sleepSync } from "./lib/memory-lock.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export {
  acquireLock,
  LOCK_EXPIRY_MS,
  LOCK_WAIT_MS,
  releaseLock,
  withLock,
  withLockAsync,
} from "./sprite-studio-lock.mjs";

// Directory fsync is best-effort — the rename is what makes the write atomic on every
// platform — but a swallowed error must still be VISIBLE when it isn't the expected platform
// quirk. Empirically on Windows, openSync(dir, "r") succeeds but fsyncSync(fd) on that handle
// fails with EPERM; that specific, known-unsupported case stays quiet. Any other code (EACCES,
// EIO, ENOSPC, ...) is a genuine durability problem and is logged, never discarded.
const EXPECTED_UNSUPPORTED_FSYNC_CODES = new Set(["EPERM", "ENOSYS", "EINVAL"]);

export function fsyncDir(dir, opts = {}) {
  const {
    log = (m) => console.error(m),
    openFn = openSync,
    fsyncFn = fsyncSync,
    closeFn = closeSync,
  } = opts;
  let fd;
  try {
    fd = openFn(dir, "r");
  } catch (e) {
    if (!EXPECTED_UNSUPPORTED_FSYNC_CODES.has(e.code))
      log(`[sprite-studio] directory fsync unavailable for ${dir}: ${e.code ?? e.message}`);
    return;
  }
  try {
    fsyncFn(fd);
  } catch (e) {
    if (!EXPECTED_UNSUPPORTED_FSYNC_CODES.has(e.code))
      log(`[sprite-studio] directory fsync failed for ${dir}: ${e.code ?? e.message}`);
  } finally {
    closeFn(fd);
  }
}

// On Windows a rename onto a file that something else briefly holds open (the indexer, Defender, a
// reader mid-read) fails with EPERM/EBUSY/EACCES, and succeeds a moment later. Retry those, bounded
// (10 attempts, 10 -> 200 ms), then throw the last error. Any other code fails at once.
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
export const RENAME_ATTEMPTS = 10;

export function renameWithRetry(from, to, opts = {}) {
  const { renameFn = renameSync, sleep = sleepSync, attempts = RENAME_ATTEMPTS } = opts;
  let delay = 10;
  for (let i = 1; ; i++) {
    try {
      return renameFn(from, to);
    } catch (e) {
      if (i >= attempts || !TRANSIENT_RENAME_CODES.has(e?.code)) throw e;
      sleep(delay);
      delay = Math.min(delay * 2, 200);
    }
  }
}

export function writeFileAtomic(dest, data, tmpDir, opts = {}) {
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(dirname(dest), { recursive: true });
  const staged = join(tmpDir, `${basename(dest)}.${process.pid}.${randomUUID()}.part`);
  const fd = openSync(staged, "w");
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameWithRetry(staged, dest, opts);
  } catch (e) {
    rmSync(staged, { force: true });
    throw e;
  }
  fsyncDir(dirname(dest), opts);
  return dest;
}

export function writeJsonAtomic(dest, value, tmpDir, opts = {}) {
  return writeFileAtomic(dest, `${JSON.stringify(value, null, 2)}\n`, tmpDir, opts);
}

export function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    if (arguments.length < 2) throw new StoreError("NOT_FOUND", `cannot read JSON at ${path}`);
    return fallback;
  }
}
