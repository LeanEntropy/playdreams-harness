// The user-wide Codex review lock (codex integration plan §2.9). One wrapper run at a time on this
// machine, across every project: parallel `codex` runs here get memory-killed.
//
// RECORD: { nonce, state, pid, processStartTime, ownerPid, startedAt, deadlineAt }. It lives in the
// home dir because it spans projects, so it carries NO project data: no run id, no run dir, no path
// (no-out-of-project-storage.test.mjs allowlists it on that condition).
// - Acquire: create-exclusive (`wx`) with state `initializing` and a fresh nonce. After the launch
//   the owner rewrites it to `running` with the codex pid and that process's start time.
// - Release: ONLY after the codex process has exited (never at `turn.completed`), by
//   compare-and-delete on the nonce, so a late or concurrent harvest can never delete a newer lock.
// - Stale: `initializing` older than INIT_STALE_MS or whose wrapper pid is gone (a crash during
//   init); `running` whose pid is gone, or whose pid now has a different start time (PID reuse).
//   A stale lock is broken by the next acquire, after a re-read under the guard.
// Every unlink (release or break) happens under `<lock>.guard`, a short `wx` mutex, so nothing can
// replace the lock between the read that justified an unlink and the unlink itself.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultProc, sameProcess } from "./codex-proc.mjs";
import { sleepSync } from "./memory-lock.mjs";

export const INIT_STALE_MS = 60_000;
const GUARD_STALE_MS = 10_000;
const GUARD_WAIT_MS = 5_000;

export const lockPath = (env = process.env) =>
  env.CODEX_REVIEW_LOCK || join(homedir(), ".playdreams", "codex-review.lock");

/** { state: "absent" } | { state: "held", rec, mtimeMs } | { state: "corrupt", mtimeMs } */
export function readLock(path) {
  let text;
  let mtimeMs;
  try {
    mtimeMs = statSync(path).mtimeMs;
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { state: "absent" };
    return { state: "corrupt", mtimeMs: mtimeMs ?? Date.now() };
  }
  try {
    const rec = JSON.parse(text);
    if (rec && typeof rec === "object" && typeof rec.nonce === "string")
      return { state: "held", rec, mtimeMs };
  } catch {}
  return { state: "corrupt", mtimeMs };
}

/** Why the examined lock is stale, or null when its holder may still be live. */
export function staleReason(x, { now = Date.now, proc = defaultProc } = {}) {
  if (x.state === "absent") return null;
  if (x.state === "corrupt")
    return now() - x.mtimeMs > INIT_STALE_MS
      ? "an unreadable lock record past the init window"
      : null;
  const r = x.rec;
  if (r.state === "initializing") {
    if (now() - Number(r.startedAt ?? r.at ?? 0) > INIT_STALE_MS)
      return "initialization never finished (crash during init)";
    if (Number.isInteger(r.ownerPid) && !proc.isAlive(r.ownerPid))
      return `the wrapper (pid ${r.ownerPid}) died during init`;
    return null;
  }
  if (!proc.isAlive(r.pid)) return `the codex process (pid ${r.pid}) is gone`;
  if (r.processStartTime && !sameProcess(r.pid, r.processStartTime, proc))
    return `pid ${r.pid} now belongs to another process (start time changed: PID reuse)`;
  return null;
}

/** Run `fn` holding `<lock>.guard`. An abandoned guard (older than GUARD_STALE_MS) is cleared. */
function withGuard(path, fn) {
  const guard = `${path}.guard`;
  const until = Date.now() + GUARD_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(guard, "wx"));
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    try {
      if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_MS) rmSync(guard, { force: true });
    } catch {}
    if (Date.now() >= until) throw new Error(`codex review lock guard ${guard} is held; try again`);
    sleepSync(25);
  }
  try {
    return fn();
  } finally {
    rmSync(guard, { force: true });
  }
}

const sameRecord = (a, b) =>
  a.state === b.state &&
  (a.state === "held" ? a.rec.nonce === b.rec.nonce : a.mtimeMs === b.mtimeMs);

/** Break the lock only if it is still exactly the record judged stale. */
function breakStale(path, judged) {
  return withGuard(path, () => {
    const now = readLock(path);
    if (now.state === "absent" || !sameRecord(now, judged)) return false;
    rmSync(path, { force: true });
    return true;
  });
}

export function refusalText(rec) {
  return (
    `another Codex review is already running on this machine (pid ${rec?.pid ?? "?"}, ` +
    `${rec?.state ?? "unknown state"}); one run at a time, since parallel codex runs get ` +
    "memory-killed. Harvest it from the project that launched it: node " +
    ".playdreams/scripts/codex-review.mjs --poll --run <runId> (or --cancel --run <runId>)"
  );
}

/**
 * Take the lock for `runId`. Returns { ok: true, nonce, path } or { ok: false, holder, reason }.
 * `proc`/`now`/`ownerPid` are seams for the tests.
 */
export function acquireLock({
  path = lockPath(),
  now = Date.now,
  proc = defaultProc,
  ownerPid = process.pid,
  log = (m) => console.error(m),
} = {}) {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const nonce = randomBytes(16).toString("hex");
    const rec = {
      nonce,
      state: "initializing",
      pid: null,
      processStartTime: null,
      ownerPid,
      startedAt: now(),
    };
    try {
      writeFileSync(path, `${JSON.stringify(rec)}\n`, { flag: "wx" });
      return { ok: true, nonce, path };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const x = readLock(path);
    if (x.state === "absent") continue;
    const why = staleReason(x, { now, proc });
    if (!why) return { ok: false, holder: x.rec ?? null, reason: refusalText(x.rec) };
    if (breakStale(path, x)) log(`[codex-review] cleared a stale review lock: ${why}`);
  }
  return { ok: false, holder: null, reason: `could not take the codex review lock at ${path}` };
}

/** Rewrite our lock to `running`. False (nothing written) when the lock is no longer ours. */
export function markRunning(path, nonce, fields) {
  return withGuard(path, () => {
    const x = readLock(path);
    if (x.state !== "held" || x.rec.nonce !== nonce) return false;
    writeFileSync(path, `${JSON.stringify({ ...x.rec, ...fields, state: "running" })}\n`);
    return true;
  });
}

/** Compare-and-delete: "released" | "not-owner" (a newer lock, left alone) | "absent". */
export function releaseLock(path, nonce) {
  if (!path || !nonce) return "absent";
  return withGuard(path, () => {
    const x = readLock(path);
    if (x.state === "absent") return "absent";
    if (x.state !== "held" || x.rec.nonce !== nonce) return "not-owner";
    rmSync(path, { force: true });
    return "released";
  });
}
