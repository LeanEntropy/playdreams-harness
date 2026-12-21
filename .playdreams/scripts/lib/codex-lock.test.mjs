// The user-wide Codex review lock (codex integration plan §2.9, Phase 3 acceptance): a second
// acquire is refused naming the holder pid; a crash during init, a dead codex pid and PID reuse
// (start-time mismatch) are stale and broken; release is compare-and-delete on the nonce, so a late
// harvest never deletes a newer lock. Process facts come from a fake `proc`: nothing is spawned.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  acquireLock,
  INIT_STALE_MS,
  lockPath,
  markRunning,
  readLock,
  releaseLock,
  staleReason,
} from "./codex-lock.mjs";
import { linuxStartTicks } from "./codex-proc.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const newPath = () => join(makeTempDir("codex-lock-"), "codex-review.lock");
/** A fake process table: { pid: startTime } — present = alive. */
const procOf = (table) => ({
  isAlive: (pid) => Object.hasOwn(table, pid),
  startTime: (pid) => table[pid] ?? null,
  kill: () => true,
});
const quiet = { log: () => {} };
const rec = (p) => JSON.parse(readFileSync(p, "utf8"));

test("the default lock is user-wide, under ~/.playdreams, and overridable for tests", () => {
  assert.match(lockPath({}).replaceAll("\\", "/"), /\/\.playdreams\/codex-review\.lock$/);
  assert.equal(lockPath({ CODEX_REVIEW_LOCK: "/x/l" }), "/x/l");
});

test("acquire writes an initializing record; markRunning stamps pid + start time under our nonce", () => {
  const path = newPath();
  const a = acquireLock({ path, runId: "run-a", dir: "/d", proc: procOf({}), ...quiet });
  assert.equal(a.ok, true);
  assert.equal(rec(path).state, "initializing");
  assert.equal(rec(path).nonce, a.nonce);
  assert.equal(markRunning(path, "not-our-nonce", { pid: 1 }), false);
  assert.equal(
    markRunning(path, a.nonce, { pid: 4242, processStartTime: "T1", deadlineAt: 9 }),
    true,
  );
  assert.deepEqual(
    { state: rec(path).state, pid: rec(path).pid, t: rec(path).processStartTime },
    { state: "running", pid: 4242, t: "T1" },
  );
});

test("the machine-wide record holds no project data: no run id, no run dir", () => {
  const path = newPath();
  const a = acquireLock({
    path,
    runId: "run-a",
    dir: "/proj/.playdreams/x",
    proc: procOf({}),
    ...quiet,
  });
  markRunning(path, a.nonce, { pid: 4242, processStartTime: "T1", deadlineAt: 9 });
  assert.deepEqual(Object.keys(rec(path)).sort(), [
    "deadlineAt",
    "nonce",
    "ownerPid",
    "pid",
    "processStartTime",
    "startedAt",
    "state",
  ]);
});

test("a second launch is refused while the first is live, and the refusal names its pid", () => {
  const path = newPath();
  const proc = procOf({ [process.pid]: "W", 4242: "T1" });
  const a = acquireLock({ path, runId: "run-first", proc, ...quiet });
  // Still initializing (its wrapper is alive and inside the window): refused.
  const b1 = acquireLock({ path, runId: "run-second", proc, ...quiet });
  assert.equal(b1.ok, false);
  assert.match(b1.reason, /another Codex review is already running/);
  markRunning(path, a.nonce, { pid: 4242, processStartTime: "T1" });
  const b2 = acquireLock({ path, runId: "run-second", proc, ...quiet });
  assert.equal(b2.ok, false);
  assert.equal(b2.holder.nonce, a.nonce);
  assert.match(b2.reason, /pid 4242/);
  assert.equal(rec(path).nonce, a.nonce, "the holder's lock is untouched");
});

test("a crash during init is stale: past the init window, or the wrapper pid is gone", () => {
  const path = newPath();
  let t = 1_000_000;
  const now = () => t;
  const alive = procOf({ 777: "W" });
  acquireLock({ path, runId: "crashed", now, proc: alive, ownerPid: 777, ...quiet });
  assert.equal(acquireLock({ path, runId: "next", now, proc: alive, ...quiet }).ok, false);
  t += INIT_STALE_MS + 1;
  const next = acquireLock({ path, runId: "next", now, proc: alive, ...quiet });
  assert.equal(next.ok, true, "an init older than the window is broken");
  assert.equal(rec(path).nonce, next.nonce);

  const path2 = newPath();
  acquireLock({ path: path2, runId: "crashed", now, proc: alive, ownerPid: 777, ...quiet });
  const gone = procOf({});
  assert.match(staleReason(readLock(path2), { now, proc: gone }), /died during init/);
  assert.equal(acquireLock({ path: path2, runId: "next", now, proc: gone, ...quiet }).ok, true);
});

test("a running lock whose codex pid is gone is stale and broken", () => {
  const path = newPath();
  const a = acquireLock({ path, runId: "dead", proc: procOf({}), ...quiet });
  markRunning(path, a.nonce, { pid: 4242, processStartTime: "T1" });
  assert.match(staleReason(readLock(path), { proc: procOf({}) }), /pid 4242\) is gone/);
  const b = acquireLock({ path, runId: "next", proc: procOf({}), ...quiet });
  assert.equal(b.ok, true);
});

test("PID reuse: same pid, different start time is stale; same start time is held", () => {
  const path = newPath();
  const a = acquireLock({ path, runId: "orig", proc: procOf({}), ...quiet });
  markRunning(path, a.nonce, { pid: 4242, processStartTime: "T-original" });
  assert.equal(staleReason(readLock(path), { proc: procOf({ 4242: "T-original" }) }), null);
  assert.equal(
    acquireLock({ path, runId: "x", proc: procOf({ 4242: "T-original" }), ...quiet }).ok,
    false,
  );
  const reused = procOf({ 4242: "T-someone-else" });
  assert.match(staleReason(readLock(path), { proc: reused }), /PID reuse/);
  assert.equal(acquireLock({ path, runId: "next", proc: reused, ...quiet }).ok, true);
  // An unreadable current start time never counts as reuse (conservative: the lock is kept).
  const p2 = newPath();
  const c = acquireLock({ path: p2, runId: "orig", proc: procOf({}), ...quiet });
  markRunning(p2, c.nonce, { pid: 4242, processStartTime: "T-original" });
  assert.equal(
    staleReason(readLock(p2), { proc: { ...procOf({ 4242: null }), isAlive: () => true } }),
    null,
  );
});

test("release is compare-and-delete: a late harvest of an old run never deletes the newer lock", () => {
  const path = newPath();
  const proc = procOf({});
  const a = acquireLock({ path, runId: "run-a", proc, ...quiet });
  assert.equal(releaseLock(path, a.nonce), "released");
  const b = acquireLock({ path, runId: "run-b", proc, ...quiet });
  // Two harvests of run A race in after run B took the lock.
  assert.equal(releaseLock(path, a.nonce), "not-owner");
  assert.equal(releaseLock(path, a.nonce), "not-owner");
  assert.equal(rec(path).nonce, b.nonce);
  assert.equal(releaseLock(path, b.nonce), "released");
  assert.equal(releaseLock(path, b.nonce), "absent");
  assert.equal(existsSync(path), false);
});

test("an unreadable lock record is held inside the init window and stale after it", () => {
  const path = newPath();
  writeFileSync(path, "{half a rec");
  const x = readLock(path);
  assert.equal(x.state, "corrupt");
  assert.equal(staleReason(x, { now: () => x.mtimeMs + 1 }), null);
  assert.ok(staleReason(x, { now: () => x.mtimeMs + INIT_STALE_MS + 1 }));
});

test("linuxStartTicks reads field 22 past a comm containing spaces and parens", () => {
  const fields = Array.from({ length: 50 }, (_, i) => String(i + 3)); // fields 3..52
  assert.equal(linuxStartTicks(`123 (we ird) name) ${fields.join(" ")}`), "22");
  assert.equal(linuxStartTicks("garbage"), null);
});
