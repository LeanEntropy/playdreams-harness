// The live-validation record for per-run isolated user:// (I099, I172). Every runner run made WITH
// isolation upserts one entry per os+project into .playdreams/var/state/isolation-validation.json:
//   { os, project, smokeOk, captureOk, savePersistedWithinRun, userFilesWritten, updatedAt }
// A field the run did not measure stays null (unverifiable). `savePersistedWithinRun` is a real
// save+readback measurement, made only by run-save-probe.mjs (lib/save-probe.mjs: two processes,
// compared state digests); smoke/capture runs leave it null.
// `userFilesWritten` only OBSERVES that the game wrote files under the private root. Before release
// the owner checks each OS for a recorded live smoke AND capture pass AND a measured
// `savePersistedWithinRun: true` on a persistence-dependent project — this file is that evidence.
// Concurrent runs serialize the read-modify-rename through an exclusive-create lockfile (stale locks
// are broken). Fail-open: a write failure or lock timeout never traps the runner.
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const ISOLATION_VALIDATION = ".playdreams/var/state/isolation-validation.json";
export const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 15;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Exclusive-create lock; a lock older than `staleMs` is from a dead run and is broken.
export function acquireLock(lock, { staleMs = LOCK_STALE_MS, waitMs = LOCK_WAIT_MS } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      return true;
    } catch (e) {
      // Windows reports EPERM/EACCES while another process's delete of the lock is pending.
      const busy =
        e?.code === "EEXIST" ||
        (process.platform === "win32" && (e?.code === "EPERM" || e?.code === "EACCES"));
      if (!busy) throw e;
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > staleMs) rmSync(lock, { force: true });
    } catch {
      /* released between the open and the stat: retry */
    }
    if (Date.now() > deadline) return false;
    pause(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
  }
}

function readRuns(file) {
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(s?.runs) ? s.runs : [];
  } catch {
    return [];
  }
}

// Sticky-true tri-state: a measured true is never lost, a measured false replaces null, an
// unmeasured run (null/undefined) keeps what was recorded.
function sticky(prev, next) {
  if (prev === true || next === true) return true;
  if (next === false) return false;
  return prev ?? null;
}

function upsert(file, { isolation, project, smokeOk, captureOk, now }) {
  const runs = readRuns(file);
  const os = isolation.os ?? process.platform;
  const i = runs.findIndex((r) => r.os === os && r.project === project);
  const prev = i === -1 ? {} : runs[i];
  const entry = {
    os,
    project,
    smokeOk: smokeOk === undefined ? (prev.smokeOk ?? null) : !!smokeOk,
    captureOk: captureOk === undefined ? (prev.captureOk ?? null) : !!captureOk,
    savePersistedWithinRun: sticky(prev.savePersistedWithinRun, isolation.savePersistedWithinRun),
    userFilesWritten: sticky(prev.userFilesWritten, isolation.userFilesWritten),
    updatedAt: now(),
  };
  if (i === -1) runs.push(entry);
  else runs[i] = entry;
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ runs }, null, 2)}\n`);
    // Windows refuses a rename onto a file another process (a scanner, a reader) briefly holds open.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        break;
      } catch (e) {
        const transient =
          process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(e?.code);
        if (!transient || attempt >= 40) throw e;
        pause(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return entry;
}

// `isolation` is the runner result's isolation block; `smokeOk`/`captureOk` the measured verdicts.
export function recordIsolationValidation(
  root,
  { isolation, project, smokeOk, captureOk, now = () => new Date().toISOString(), lockOpts },
) {
  if (!isolation) return { ok: false, skipped: true };
  const file = path.join(root, ISOLATION_VALIDATION);
  const lock = `${file}.lock`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    if (!acquireLock(lock, lockOpts)) return { ok: false, error: "isolation-validation lock busy" };
    try {
      return { ok: true, entry: upsert(file, { isolation, project, smokeOk, captureOk, now }) };
    } finally {
      rmSync(lock, { force: true });
    }
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}
