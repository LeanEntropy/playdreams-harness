// The studio-rewake waiter's files under .playdreams/var/state/studio/rewake/ (studio-rewake.mjs):
// the single-waiter pidfile, the woke-once ledger and the current-session record. Node builtins
// only. Never throws.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_WOKE = 200;

export const readText = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
/** The waiter pid a pidfile names (JSON or a plain pid), or NaN. */
export const pidIn = (p) => readLock(p)?.pid ?? Number.NaN;

/** Create this session's pidfile atomically. → its path, or null when a live poller owns it. */
export function acquire(dir, session, pid, isAlive) {
  const file = join(dir, `${session}.pid`);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(pid), { flag: "wx" });
      return file;
    } catch (e) {
      if (e?.code !== "EEXIST") return null;
      const other = pidIn(file);
      if (other !== pid && isAlive(other)) return null;
      try {
        rmSync(file, { force: true }); // stale: take over
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function release(file, pid) {
  try {
    if (pidIn(file) === pid) rmSync(file, { force: true });
  } catch {
    /* best effort */
  }
}

export function readWoke(file) {
  try {
    const v = JSON.parse(readText(file) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function writeWoke(file, ids, pid) {
  try {
    const tmp = `${file}.${pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(ids.slice(-MAX_WOKE)));
    renameSync(tmp, file);
  } catch {
    /* best effort: at worst the same message wakes the session once more */
  }
}

// ---- Per Claude Code process (claudePid): one waiter, one woke ledger, one current session. ----
// A /clear keeps the process (and its MCP server) but changes the session id, so these are keyed by
// the process. `claude-<claudePid>.pid` holds JSON { pid, claudePid, session, since }; the reader
// also accepts a plain pid (the session-keyed files of earlier versions).

export const procFile = (dir, claudePid, kind) => join(dir, `claude-${claudePid}.${kind}`);

/** A pidfile's contents → { pid, claudePid?, session?, since? } or null. */
export function readLock(file) {
  const text = readText(file);
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    if (Number.isSafeInteger(v)) return { pid: v };
    if (v && Number.isSafeInteger(v.pid)) return v;
  } catch {
    /* not JSON */
  }
  return null;
}

function writeAtomic(file, text, pid) {
  const tmp = `${file}.${pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/**
 * Take this process's waiter lock: the newest waiter wins, even over a live owner (the old one sees
 * it on its next tick and stops), so one Claude Code process has one waiter. A session-keyed
 * pidfile of the current session (an earlier version's waiter) is removed, which stops it too.
 * → the lock path, or null when it cannot be written.
 */
export function takeLock(dir, { claudePid, session, pid, since }) {
  try {
    mkdirSync(dir, { recursive: true });
    const file = procFile(dir, claudePid, "pid");
    writeAtomic(file, JSON.stringify({ pid, claudePid, session, since }), pid);
    rmSync(join(dir, `${session}.pid`), { force: true });
    return file;
  } catch {
    return null;
  }
}

/** Record which session this Claude Code process is on now (atomic). Never throws. */
export function writeCurrentSession(dir, claudePid, session, at, pid) {
  try {
    mkdirSync(dir, { recursive: true });
    writeAtomic(procFile(dir, claudePid, "session.json"), JSON.stringify({ session, at }), pid);
    return true;
  } catch {
    return false;
  }
}

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** The session this Claude Code process is on now, or null. */
export function readCurrentSession(dir, claudePid) {
  try {
    const s = JSON.parse(readText(procFile(dir, claudePid, "session.json")) ?? "null")?.session;
    return typeof s === "string" && SESSION_RE.test(s) ? s : null;
  } catch {
    return null;
  }
}
