// GPU lock state: the lock path, holder liveness, the FIFO ticket queue and the read-only
// diagnosis. Split from lock.mjs (the 300-line cap); lock.mjs re-exports everything here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULTS = Object.freeze({
  deadMs: 130_000, // dead holder + no heartbeat for ~2 beats -> stale file
  pollMs: 2000,
  beatMs: 60_000,
  ticketMs: 10 * 60_000, // a waiting ticket untouched this long is dropped even if its pid is alive
  maxWaitMs: 20 * 60_000, // bounded wait: give up with a diagnosis, never steal
});

/** Default lock path. One GPU per machine, so the default is machine-wide, not per project. */
export function defaultLockPath(explicit) {
  return explicit || process.env.GPU_LOCK || path.join(os.tmpdir(), "gpu-perf.lock");
}

export const queueDir = (lockPath) => `${lockPath}.queue`;

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

export function readHolder(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function ageMs(p) {
  try {
    return Date.now() - fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

export function listTickets(dir, { log, ticketMs, mine }) {
  let names = [];
  try {
    names = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
  const live = [];
  for (const n of names) {
    if (n === mine) {
      live.push(n);
      continue;
    }
    const fp = path.join(dir, n);
    let t = {};
    let age = 0;
    try {
      t = JSON.parse(fs.readFileSync(fp, "utf8"));
      age = Date.now() - fs.statSync(fp).mtimeMs;
    } catch {
      // mid-write: fall back to the pid in the name
    }
    const pid = t.pid ?? Number(n.split("-")[2]?.replace(".json", ""));
    if (!pidAlive(pid) || age > ticketMs) {
      log?.(`dropping ${pidAlive(pid) ? "stale" : "dead"} queue ticket ${n} (${t.task ?? "?"})`);
      try {
        fs.unlinkSync(fp);
      } catch {}
      continue;
    }
    live.push(n);
  }
  return live;
}

/**
 * Read-only diagnosis of a lock. Never modifies anything.
 * state: free | held | stale-dead (removable) | stale-alive (hung holder or reused PID: do NOT take over) | unreadable
 */
export function diagnoseLock(lockPath, { deadMs = DEFAULTS.deadMs } = {}) {
  const p = defaultLockPath(lockPath);
  const age = ageMs(p);
  let queue = [];
  try {
    queue = fs
      .readdirSync(queueDir(p))
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch {}
  if (age === null) return { path: p, state: "free", queue, advice: "free" };
  const holder = readHolder(p);
  if (!holder)
    return {
      path: p,
      state: "unreadable",
      ageMs: age,
      queue,
      advice: "lock file is not JSON; it may be mid-write. Re-check in a few seconds.",
    };
  const alive = pidAlive(holder.pid);
  if (!alive && age > deadMs)
    return {
      path: p,
      state: "stale-dead",
      holder,
      ageMs: age,
      pidAlive: false,
      queue,
      advice: `holder pid ${holder.pid} is gone and the heartbeat is ${Math.round(age / 1000)} s old: the next taker removes the file.`,
    };
  if (alive && age > deadMs)
    return {
      path: p,
      state: "stale-alive",
      holder,
      ageMs: age,
      pidAlive: true,
      queue,
      advice:
        `holder pid ${holder.pid} is alive but its heartbeat is ${Math.round(age / 60000)} min old: a hung run, or the pid was reused by another process. ` +
        'Do not kill by name and do not delete the lock blindly. Check the process (Windows: Get-CimInstance Win32_Process -Filter "ProcessId=' +
        holder.pid +
        '" | Select CommandLine,CreationDate; POSIX: ps -o lstart,args -p ' +
        holder.pid +
        `), compare its start time with the lock's startedAt (${holder.startedAt ?? "?"}), and ask the owning agent or user before removing the file.`,
    };
  return {
    path: p,
    state: "held",
    holder,
    ageMs: age,
    pidAlive: alive,
    queue,
    advice: `held by pid ${holder.pid} (${holder.task ?? "?"}) since ${holder.startedAt ?? "?"}; wait.`,
  };
}
