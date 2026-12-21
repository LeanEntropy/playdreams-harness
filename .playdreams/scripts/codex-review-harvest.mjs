// Harvest and cancel for the external Codex review wrapper (codex-review.mjs). Reads a run
// directory, supervises the process lifecycle (codex integration plan §2.9) and assesses the run.
//
// COMPLETION IS PROCESS EXIT, never `turn.completed`. The user-wide lock is released only once the
// recorded process (pid + start time, lib/codex-proc.mjs) is gone; a run whose turn completed but
// whose process lives is still `running`. A pid that is gone WITHOUT a completed turn is the
// killed-child failure, which exits 0 and leaves an empty review: it never reads as merely finished.
//
// DEADLINE: a harvest past `deadlineAt` kills the process tree, records `timed-out` in outcome.json
// and only then releases the lock. It kills only a process whose identity it can confirm (a
// recorded start time); `--cancel` is the explicit escape for one it cannot.
//
// THE LOCK IS THE AUTHORITY, NOT meta.json. A pid is killed, and the lock released, only when the
// user-wide lock record itself (read from its own path, never one meta.json names) carries this
// run's nonce AND the same pid AND the same start time. A planted or edited meta.json therefore
// cannot aim a kill at another process or delete another run's lock. On POSIX a run dir owned by
// someone else, or group/world-writable, is refused outright (codex-review-inputs.mjs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, untrustedRunDir } from "./codex-review-inputs.mjs";
import { assessRun, runValidity } from "./codex-review-verify.mjs";
import { lockPath as defaultLockPath, readLock, releaseLock } from "./lib/codex-lock.mjs";
import { defaultProc, sameProcess, waitExit } from "./lib/codex-proc.mjs";
import { schemaFallback } from "./lib/codex-review-output.mjs";
import { staleInputs, verifySnapshot } from "./lib/codex-snapshot.mjs";
import { verdict } from "./verdict.mjs";

const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

/** { meta } for a trusted run dir, or { stop } — the result to return instead. */
function openRun(dir) {
  const untrusted = untrustedRunDir(dir);
  if (untrusted)
    return {
      stop: { status: "absent", reason: `refusing an untrusted run directory: ${untrusted}` },
    };
  const p = join(dir, "meta.json");
  if (!existsSync(p))
    return { stop: { status: "absent", reason: `no run at ${dir} (meta.json missing)` } };
  return { meta: JSON.parse(readFileSync(p, "utf8")) };
}

/** The lock record vouching for this run's pid + start time, or null (no kill, no release). */
export function vouchingLock(meta, lockFile) {
  const x = readLock(lockFile);
  if (x.state !== "held") return null;
  const r = x.rec;
  const same =
    r.nonce === meta.lockNonce &&
    r.pid === meta.pid &&
    (r.processStartTime ?? null) === (meta.processStartTime ?? null);
  return same ? r : null;
}

const notVouched = (meta) =>
  `the review lock does not vouch for pid ${meta.pid} (meta.json disagrees with the lock record, or the lock was already released or taken over), so it was NOT killed`;

/** Kill the run's process tree, record why, and wait (bounded) for it to exit. */
function stopRun(dir, meta, status, proc, now) {
  proc.kill(meta.pid);
  const exited = waitExit(meta.pid, meta.processStartTime, 10_000, proc);
  const outcome = { status, at: new Date(now()).toISOString(), exited };
  writeFileSync(join(dir, "outcome.json"), `${JSON.stringify(outcome, null, 2)}\n`);
  return outcome;
}

/** The checks only a finished run can have: snapshot integrity, live staleness, how it ended. */
function finishedChecks(dir, meta, a, { done, outcome, manifest }) {
  const stale = [];
  if (meta.review === "snapshot") {
    const bad = verifySnapshot(meta.snapshotDir, manifest, meta.manifestHash);
    if (bad.length)
      a.errors.push(
        `the snapshot changed during the review (${bad.length} path(s)): ${bad.slice(0, 8).join(" | ")}`,
      );
  } else if (meta.review === "live") {
    stale.push(...staleInputs(meta.repoRoot, readJson(join(dir, "live-inputs.json")) ?? {}));
    if (stale.length)
      a.warnings.push(
        `STALE: ${stale.length} live input(s) changed during the review, so it does not describe their current bytes: ${stale.slice(0, 8).join(" | ")}`,
      );
  }
  const how =
    outcome?.status === "timed-out"
      ? `passed its deadline (${meta.deadlineMs} ms) and its process tree was killed`
      : outcome?.status === "cancelled"
        ? "was cancelled (--cancel) and its process tree was killed"
        : null;
  if (how && done) a.warnings.push(`the codex process completed its turn but hung, then ${how}`);
  else if (how) a.errors.unshift(`the run ${how}; this review is not usable`);
  else if (!done)
    a.errors.unshift(
      `the codex process (pid ${meta.pid}) exited without completing a turn — the killed-child failure; this review is not usable`,
    );
  if (a.errors.length && a.v.status !== "fail")
    a.v = verdict({
      status: "fail",
      checked: a.v.checked ?? 5,
      of: a.v.of ?? 5,
      unit: "check(s)",
      subject: "codex review run",
      detail: a.errors[0],
    });
  a.validity = runValidity({ finished: true, turnCompleted: done, errors: a.errors });
  return stale;
}

/**
 * Read a run directory and assess it. `deps` (proc, now) are seams for the tests. Returns
 * { status: "absent" | "running" | "finished", meta, dir, report, v, errors, warnings, ..., stale,
 *   outcome, lock, turnCompleted, alive }.
 */
export function harvest(dir, deps = {}) {
  const { meta, stop } = openRun(dir);
  if (stop) return stop;
  const lockFile = deps.lockPath ?? defaultLockPath();
  const vouched = vouchingLock(meta, lockFile);
  const proc = deps.proc ?? defaultProc;
  const now = deps.now ?? Date.now;
  let outcome = readJson(join(dir, "outcome.json"));
  const early = [];
  let alive = sameProcess(meta.pid, meta.processStartTime, proc);
  if (alive && meta.deadlineAt && now() > meta.deadlineAt) {
    if (!vouched) early.push(notVouched(meta));
    else if (meta.processStartTime) {
      outcome = stopRun(dir, meta, outcome?.status ?? "timed-out", proc, now);
      alive = !outcome.exited;
    } else
      early.push(
        `past its deadline, but pid ${meta.pid} has no recorded start time, so its identity cannot be confirmed and it was NOT killed — stop it with --cancel --run ${meta.runId}`,
      );
  }
  const lock = alive ? "held" : vouched ? releaseLock(lockFile, meta.lockNonce) : "not-ours";
  const events = readIf(join(dir, "events.jsonl"));
  const report = readIf(join(dir, "last.md"));
  const done = /"type"\s*:\s*"turn\.completed"/.test(events);
  const finished = !alive;
  const manifest =
    meta.review === "snapshot"
      ? (readJson(join(meta.snapshotDir, "_codex-review", "manifest.json")) ?? {})
      : null;
  const a = assessRun({
    report,
    stderr: readIf(join(dir, "err.txt")),
    events,
    before: meta.before,
    after: finished ? git(["status", "--porcelain"], meta.repoRoot) : meta.before,
    expected: meta.expected,
    finished,
    // A run launched before output modes existed was a legacy run; never re-judge it as schema.
    outputMode: meta.outputMode ?? "legacy",
    manifest,
    snapshotRoot: meta.snapshotDir ?? null,
    review: meta.review,
  });
  a.warnings.unshift(...early);
  if (!finished && done)
    a.warnings.push(
      "the turn completed; waiting for the codex process to exit (the lock is held until it does)",
    );
  const stale = finished ? finishedChecks(dir, meta, a, { done, outcome, manifest }) : [];
  // Schema output that is not JSON or not schema-shaped: say so and print the legacy rerun.
  const fallback = finished && a.outputFormatInvalid ? schemaFallback(meta) : null;
  return {
    status: finished ? "finished" : "running",
    meta,
    dir,
    report,
    ...a,
    alive,
    stale,
    outcome: outcome?.status ?? null,
    lock,
    turnCompleted: done,
    fallback,
  };
}

/**
 * --cancel: kill the run's process tree (explicit intent: even without a start time, but only when
 * the lock vouches for the pid), then harvest.
 */
export function cancelRun(dir, deps = {}) {
  const { meta, stop } = openRun(dir);
  if (stop) return stop;
  const proc = deps.proc ?? defaultProc;
  const now = deps.now ?? Date.now;
  const vouched = vouchingLock(meta, deps.lockPath ?? defaultLockPath());
  const alive = sameProcess(meta.pid, meta.processStartTime, proc);
  if (alive && vouched) stopRun(dir, meta, "cancelled", proc, now);
  const r = harvest(dir, deps);
  if (alive && !vouched && r.errors) r.errors.unshift(notVouched(meta));
  return r;
}
