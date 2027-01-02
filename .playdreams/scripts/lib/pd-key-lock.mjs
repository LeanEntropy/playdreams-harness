// The cross-process lock for the PD key file and its pending/candidate files: `<keyFile>.lock`,
// made with an exclusive create (`wx`) and holding { pid, host, at, nonce } (never a key). Every
// read-check-replace of those files runs inside withKeyFileLock, so the CLI, the agent and the
// Studio never overwrite each other's install, trial promotion, candidate or grant. Keep the work
// inside it short and local: no network call is made while it is held.
// A stale lock is broken: its pid is dead on this host, it is unreadable or from another host and
// older than STALE_MS, or it is older than MAX_HOLD_MS (a reused pid). Breaking and releasing both
// run under a second atomic primitive, the `<lock>.reclaim` directory (mkdir is atomic on every OS),
// held only for a re-read and a remove: the lock is removed only while it is byte-identical to the
// stale content judged. While it is held nobody else removes the lock, and nobody can create one
// (the stale file still holds the path), so a replacement owner's lock is never taken away. A
// reclaim directory left by a process that died inside that window goes after RECLAIM_STALE_MS,
// taken over by an atomic rename to a unique name, so two take-overs never both hold it.
// Same async context = re-entrant (AsyncLocalStorage), so a locked step may call another locked
// step. Waiters retry every 10-50 ms up to `timeoutMs`, then throw PD_KEY_LOCKED.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

export const STALE_MS = 30000;
export const MAX_HOLD_MS = 300000;
export const RECLAIM_STALE_MS = 10000;
const TIMEOUT_MS = 15000;
const RELEASE_WAIT_MS = 2000;
const BUSY = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);
const held = new AsyncLocalStorage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const lockPathFor = (keyFile) => `${keyFile}.lock`;
const reclaimPathFor = (lockPath) => `${lockPath}.reclaim`;
// Test seams for deterministic interleavings: afterStaleRead(lockPath), inReclaim(lockPath),
// beforeTakeover(reclaimDir).
let hooks = {};

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

function readRaw(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
function parse(raw) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/** True when the lock described by `raw` (its file's mtime `mtimeMs`) may be broken now. */
export function isStale(
  raw,
  mtimeMs,
  { now = Date.now(), host = hostname(), alive = pidAlive } = {},
) {
  const info = parse(raw);
  const at = Number.isFinite(info?.at) ? info.at : mtimeMs;
  if (now - at > MAX_HOLD_MS) return true;
  if (!info || info.host !== host) return now - Math.max(at, mtimeMs) > STALE_MS;
  return !alive(info.pid);
}

/** Takes the reclaim directory: true when held. A leftover older than RECLAIM_STALE_MS goes first. */
function takeReclaim(lockPath) {
  const dir = reclaimPathFor(lockPath);
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if (e?.code !== "EEXIST") return false;
  }
  // Take-over: rename the judged directory to a unique name (only one rename of it succeeds), then
  // check it is still the one judged stale. A fresh one renamed by a racing take-over goes back.
  const away = `${dir}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    const st = statSync(dir);
    if (Date.now() - st.mtimeMs <= RECLAIM_STALE_MS) return false;
    hooks.beforeTakeover?.(dir);
    renameSync(dir, away);
    const moved = statSync(away);
    if (moved.ino !== st.ino || moved.birthtimeMs !== st.birthtimeMs) {
      renameSync(away, dir);
      return false;
    }
    rmSync(away, { recursive: true, force: true });
    mkdirSync(dir);
    return true;
  } catch {
    return false;
  }
}
function dropReclaim(lockPath) {
  try {
    rmdirSync(reclaimPathFor(lockPath));
  } catch {
    /* already gone */
  }
}

function breakIfStale(lockPath) {
  let st;
  try {
    st = statSync(lockPath);
  } catch {
    return;
  }
  const raw = readRaw(lockPath);
  if (raw === null || !isStale(raw, st.mtimeMs)) return;
  hooks.afterStaleRead?.(lockPath);
  if (!takeReclaim(lockPath)) return;
  try {
    hooks.inReclaim?.(lockPath);
    if (readRaw(lockPath) === raw) rmSync(lockPath, { force: true });
  } finally {
    dropReclaim(lockPath);
  }
}

/** One exclusive create of the lock: its nonce, or null while another holds it. */
function tryCreate(lockPath) {
  const nonce = randomBytes(8).toString("hex");
  try {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce }));
    } finally {
      closeSync(fd);
    }
    return nonce;
  } catch (e) {
    if (!BUSY.has(e?.code)) throw e;
    return null;
  }
}

async function acquire(lockPath, timeoutMs) {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const nonce = tryCreate(lockPath);
    if (nonce) return nonce;
    breakIfStale(lockPath);
    if (Date.now() >= deadline) {
      const e = new Error("the PD key file is busy: another sign-in step holds its lock");
      e.code = "PD_KEY_LOCKED";
      throw e;
    }
    await sleep(10 + Math.floor(Math.random() * 40));
  }
}

// Under the reclaim directory too, so a reclaimer's re-read and remove never straddle a release
// followed by a new owner's create. Best effort: after RELEASE_WAIT_MS it releases regardless.
async function release(lockPath, nonce) {
  const until = Date.now() + RELEASE_WAIT_MS;
  let mine = takeReclaim(lockPath);
  while (!mine && Date.now() < until) {
    await sleep(2);
    mine = takeReclaim(lockPath);
  }
  try {
    if (parse(readRaw(lockPath))?.nonce === nonce) rmSync(lockPath, { force: true });
  } finally {
    if (mine) dropReclaim(lockPath);
  }
}

/** Test-only internals: the steps of acquisition, for deterministic interleavings. */
export const _lockInternals = {
  breakIfStale,
  takeReclaim,
  tryCreate,
  release,
  reclaimPathFor,
  setHooks: (h) => {
    hooks = h ?? {};
  },
};

/** Runs fn (sync or async) holding the key file's lock; returns its result. */
export async function withKeyFileLock(keyFile, fn, { timeoutMs = TIMEOUT_MS } = {}) {
  const lockPath = lockPathFor(keyFile);
  const mine = held.getStore();
  if (mine?.has(lockPath)) return fn();
  const nonce = await acquire(lockPath, timeoutMs);
  try {
    return await held.run(new Set([...(mine ?? []), lockPath]), fn);
  } finally {
    await release(lockPath, nonce);
  }
}
