// Machine-wide GPU lock: one perf/capture browser at a time across agents.
//
// Protocol (compatible with the openSync("wx") + "<lock>.queue/" ticket pattern this was generalised from):
//   - the lock file is created with fs.openSync(path, "wx") and holds JSON
//     { protocol, pid, leaseId, host, task, runId, startedAt };
//   - waiters first drop a FIFO ticket into "<lock>.queue/" named
//     "<15-digit epoch ms>-<4-digit seq>-<pid>.json"; only the oldest live ticket may take the lock;
//   - the holder touches the lock file (mtime) every beatMs (heartbeat);
//   - a lock whose holder pid is DEAD and whose heartbeat is older than deadMs is stale: the FILE is removed;
//   - a lock whose holder pid is ALIVE is never taken over, however old its heartbeat (hung run or PID reuse).
//     That case yields a diagnosis (diagnoseLock) and, after maxWaitMs, a LockTimeoutError. Never kill anything.
//   - release removes the file only when it still carries this lease's leaseId.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ageMs,
  DEFAULTS,
  defaultLockPath,
  diagnoseLock,
  listTickets,
  pidAlive,
  queueDir,
  readHolder,
} from "./lock-state.mjs";

export {
  DEFAULTS,
  defaultLockPath,
  diagnoseLock,
  pidAlive,
  queueDir,
  readHolder,
} from "./lock-state.mjs";
export const LOCK_PROTOCOL = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ticketSeq = 0;

export class LockTimeoutError extends Error {
  constructor(message, diagnosis) {
    super(message);
    this.name = "LockTimeoutError";
    this.diagnosis = diagnosis;
  }
}

/** Wait (bounded) until a foreign, wait-only lock file is free or stale-dead. Never creates or removes it. */
async function waitFree(p, { log, deadMs, pollMs, deadline }) {
  let lastLog = 0;
  for (;;) {
    const age = ageMs(p);
    if (age === null) return;
    const holder = readHolder(p) ?? {};
    if (!pidAlive(holder.pid) && age > deadMs) return;
    if (Date.now() > deadline)
      throw new LockTimeoutError(
        `timed out waiting for wait-only lock ${p}`,
        diagnoseLock(p, { deadMs }),
      );
    if (Date.now() - lastLog > 60_000) {
      log?.(`waiting for wait-only GPU lock ${p}, held by ${JSON.stringify(holder).slice(0, 160)}`);
      lastLog = Date.now();
    }
    await sleep(pollMs);
  }
}

/**
 * Take the lock. Resolves { release(), check(), waitedMs, path, leaseId }.
 * Rejects with LockTimeoutError (with .diagnosis) after maxWaitMs. Never steals from a live pid.
 * opts: lockPath, info {task, runId}, log, waitOn (extra wait-only lock paths), deadMs, pollMs, beatMs, ticketMs, maxWaitMs,
 *       maxHoldMs (warn once), handleSignals (default true).
 */
export async function takeLock(opts = {}) {
  const o = { ...DEFAULTS, log: console.log, waitOn: [], handleSignals: true, ...opts };
  const p = defaultLockPath(o.lockPath);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const t0 = Date.now();
  const deadline = t0 + o.maxWaitMs;
  const qdir = queueDir(p);
  fs.mkdirSync(qdir, { recursive: true });
  const ticket = `${String(Date.now()).padStart(15, "0")}-${String(ticketSeq++ % 10000).padStart(4, "0")}-${process.pid}.json`;
  const ticketPath = path.join(qdir, ticket);
  fs.writeFileSync(
    ticketPath,
    JSON.stringify({ pid: process.pid, task: o.info?.task, createdAt: new Date().toISOString() }),
  );
  const touchTicket = () => {
    try {
      const now = new Date();
      fs.utimesSync(ticketPath, now, now);
    } catch {}
  };
  const ticketTimer = setInterval(touchTicket, Math.max(50, Math.min(o.beatMs, 30_000)));
  ticketTimer.unref?.();
  const dropTicket = () => {
    clearInterval(ticketTimer);
    try {
      fs.unlinkSync(ticketPath);
    } catch {}
  };
  const leaseId = crypto.randomUUID();
  let lastLog = 0;
  try {
    for (;;) {
      if (Date.now() > deadline)
        throw new LockTimeoutError(
          `timed out after ${Math.round(o.maxWaitMs / 1000)} s waiting for GPU lock ${p}`,
          diagnoseLock(p, { deadMs: o.deadMs }),
        );
      const q = listTickets(qdir, { log: o.log, ticketMs: o.ticketMs, mine: ticket });
      if (q[0] !== ticket) {
        if (Date.now() - lastLog > 60_000) {
          o.log?.(`GPU queue: position ${q.indexOf(ticket) + 1}/${q.length} for ${p}`);
          lastLog = Date.now();
        }
        await sleep(o.pollMs);
        continue;
      }
      for (const lp of o.waitOn)
        if (path.resolve(lp) !== path.resolve(p))
          await waitFree(lp, { log: o.log, deadMs: o.deadMs, pollMs: o.pollMs, deadline });
      try {
        const fd = fs.openSync(p, "wx");
        fs.writeSync(
          fd,
          JSON.stringify({
            protocol: LOCK_PROTOCOL,
            pid: process.pid,
            leaseId,
            host: os.hostname(),
            ...o.info,
            startedAt: new Date().toISOString(),
          }),
        );
        fs.closeSync(fd);
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        const d = diagnoseLock(p, { deadMs: o.deadMs });
        if (d.state === "stale-dead") {
          o.log?.(
            `stale GPU lock (holder ${d.holder?.pid ?? "?"} dead, heartbeat ${Math.round(d.ageMs / 1000)} s old): removing the file`,
          );
          try {
            fs.unlinkSync(p);
          } catch {}
          continue;
        }
        if (Date.now() - lastLog > 60_000) {
          o.log?.(`GPU lock ${p}: ${d.state}. ${d.advice}`);
          lastLog = Date.now();
        }
        await sleep(o.pollMs);
      }
    }
  } catch (e) {
    dropTicket();
    throw e;
  }
  const heldAt = Date.now();
  let warned = false;
  let lost = false;
  const check = () => readHolder(p)?.leaseId === leaseId;
  const beat = setInterval(
    () => {
      if (!check()) {
        if (!lost)
          o.log?.(`WARNING: GPU lock ${p} no longer carries lease ${leaseId}; heartbeat stopped`);
        lost = true;
        clearInterval(beat);
        return;
      }
      try {
        const now = new Date();
        fs.utimesSync(p, now, now);
      } catch {}
      touchTicket();
      if (o.maxHoldMs && !warned && Date.now() - heldAt > o.maxHoldMs) {
        warned = true;
        o.log?.(
          `WARNING: GPU lock held for over ${Math.round(o.maxHoldMs / 60000)} min by pid ${process.pid} (${o.info?.task ?? "?"}); others may be queued`,
        );
      }
    },
    Math.max(50, Math.min(o.beatMs, o.maxHoldMs ? Math.max(1000, o.maxHoldMs / 4) : o.beatMs)),
  );
  beat.unref?.();
  let released = false;
  const onSig = () => {
    release();
    process.exit(130);
  };
  function release() {
    if (released) return;
    released = true;
    clearInterval(beat);
    dropTicket();
    try {
      if (check()) fs.unlinkSync(p); // never remove a lock that another lease now owns
    } catch {}
    if (o.handleSignals) {
      process.removeListener("SIGINT", onSig);
      process.removeListener("SIGTERM", onSig);
      process.removeListener("exit", release);
    }
  }
  if (o.handleSignals) {
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    process.on("exit", release);
  }
  return { release, check, waitedMs: Date.now() - t0, path: p, leaseId };
}

/**
 * For a child started by an orchestrator that already holds the lock (`--lock-external`):
 * verify the lock exists and is held by our parent (or an explicit pid). Throws otherwise.
 */
export function verifyExternalLock(lockPath, holderPid = process.ppid) {
  const p = defaultLockPath(lockPath);
  const h = readHolder(p);
  if (!h) throw new Error(`--lock-external: no lock file at ${p}`);
  if (h.pid !== holderPid)
    throw new Error(`--lock-external: ${p} is held by pid ${h.pid}, not by ${holderPid}`);
  return { path: p, holder: h };
}
