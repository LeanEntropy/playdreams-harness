// The memory write lock. Default mode never refuses (boundedWrite's "always lands" contract);
// EXCLUSIVE mode is for a destructive read -> derive -> replace of a persona log: it runs nothing
// and throws a retriable error when the lock is held, and it breaks a stale lock only when its
// owner is provably dead. The content check (persona-log-write.test.mjs) covers what a lock alone
// cannot promise portably.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import nodeFs, { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  breakLock,
  LOCK_HARD_CEILING_MS,
  LockBusyError,
  lockPathFor,
  withLock,
} from "./memory-lock.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function held(dir, content = "999 someone else\n", { ageMs = 0 } = {}) {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, "log.md");
  writeFileSync(lockPathFor(target), content);
  if (ageMs) {
    const t = new Date(Date.now() - ageMs);
    utimesSync(lockPathFor(target), t, t);
  }
  return target;
}
const fast = { waitMs: 30, sleep: () => {} };
// For a lock the test EXPECTS to be broken: acquire gives up once waitMs has passed on the real
// clock, even right after a successful break, so a 30ms budget flakes on a loaded machine. A
// correct break still proceeds on the first retry; a wrong one still ends in LockBusyError.
const breaking = { waitMs: 10_000, sleep: () => {} };
const OLD = 5 * 60_000; // past staleMs, under the hard ceiling
const PAST_CEILING = LOCK_HARD_CEILING_MS + 60_000;
// A pid that WAS alive and has exited.
const deadPid = () => spawnSync(process.execPath, ["-e", ""], { windowsHide: true }).pid;
const lockOf = (pid, host = hostname()) => `${pid} ${host} tok-${pid}\n`;

test("exclusive: a held lock is never bypassed — fn does not run, a retriable error is thrown", () => {
  const target = held(makeTempDir("pd-lock-x-"));
  let ran = false;
  assert.throws(
    () => withLock(target, () => (ran = true), { ...fast, exclusive: true }),
    (e) =>
      e instanceof LockBusyError &&
      e.retriable === true &&
      e.code === "ELOCKBUSY" &&
      /nothing was written; retry/.test(e.message),
  );
  assert.equal(ran, false);
  assert.equal(readFileSync(lockPathFor(target), "utf8"), "999 someone else\n");
});

test("exclusive: a free lock is taken with pid + host + token, fn runs, and it is released", () => {
  const target = join(makeTempDir("pd-lock-x-free-"), "log.md");
  const r = withLock(target, () => readFileSync(lockPathFor(target), "utf8"), { exclusive: true });
  assert.equal(r.held, true);
  assert.match(r.value, new RegExp(`^${process.pid} ${hostname()} \\S+\\n$`));
  assert.equal(existsSync(lockPathFor(target)), false);
});

test("exclusive: release never removes a lock that is no longer ours", () => {
  const target = join(makeTempDir("pd-lock-x-own-"), "log.md");
  withLock(target, () => writeFileSync(lockPathFor(target), "123 other tok\n"), {
    exclusive: true,
  });
  assert.equal(readFileSync(lockPathFor(target), "utf8"), "123 other tok\n");
});

test("exclusive: an OLD lock whose owner is ALIVE is never broken", () => {
  const target = held(makeTempDir("pd-lock-x-alive-"), lockOf(process.pid), { ageMs: OLD });
  assert.throws(() => withLock(target, () => {}, { ...fast, exclusive: true }), LockBusyError);
  assert.equal(readFileSync(lockPathFor(target), "utf8"), lockOf(process.pid));
});

test("exclusive: an old lock whose owner is DEAD is broken and the write proceeds", () => {
  const target = held(makeTempDir("pd-lock-x-dead-"), lockOf(deadPid()), { ageMs: OLD });
  assert.equal(withLock(target, () => "ran", { ...breaking, exclusive: true }).value, "ran");
  assert.equal(existsSync(lockPathFor(target)), false);
});

test("exclusive: a dead owner is not enough — a FRESH lock, or one from another host, stays", () => {
  const fresh = held(makeTempDir("pd-lock-x-freshdead-"), lockOf(deadPid()));
  assert.throws(() => withLock(fresh, () => {}, { ...fast, exclusive: true }), LockBusyError);
  const remote = held(makeTempDir("pd-lock-x-host-"), lockOf(deadPid(), "other-host"), {
    ageMs: OLD,
  });
  assert.throws(() => withLock(remote, () => {}, { ...fast, exclusive: true }), LockBusyError);
  assert.ok(existsSync(lockPathFor(fresh)) && existsSync(lockPathFor(remote)));
});

test("exclusive: a lock re-acquired between the stale check and the takeover is not broken", () => {
  const target = held(makeTempDir("pd-lock-x-race-"), lockOf(deadPid()), { ageMs: OLD });
  const lock = lockPathFor(target);
  const live = lockOf(process.pid);
  let swapped = false;
  // The breaker has read the dead owner's token; a live writer takes the lock right after.
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, o) => {
      const content = nodeFs.readFileSync(p, o);
      if (p === lock && !swapped) {
        swapped = true;
        nodeFs.writeFileSync(lock, live);
      }
      return content;
    },
  };
  assert.throws(
    () => withLock(target, () => {}, { ...fast, fsLike, exclusive: true }),
    LockBusyError,
  );
  assert.equal(readFileSync(lock, "utf8"), live, "the live writer's lock survives");
  assert.deepEqual(
    nodeFs.readdirSync(join(target, "..")).filter((n) => n !== "log.md.lock"),
    [],
    "no set-aside copies: the lock path is never vacated for a restore",
  );
});

test("exclusive: past the HARD CEILING any lock breaks — a reused/live pid or a foreign host cannot wedge it", () => {
  assert.equal(LOCK_HARD_CEILING_MS, 10 * 60_000);
  for (const content of [lockOf(process.pid), lockOf(process.pid, "other-host"), "999 held\n"]) {
    const target = held(makeTempDir("pd-lock-x-ceiling-"), content, { ageMs: PAST_CEILING });
    assert.equal(
      withLock(target, () => "ran", { ...breaking, exclusive: true }).value,
      "ran",
      content,
    );
    assert.equal(existsSync(lockPathFor(target)), false);
  }
});

test("exclusive: under the ceiling a live pid is still never broken", () => {
  const target = held(makeTempDir("pd-lock-x-under-"), lockOf(process.pid), {
    ageMs: LOCK_HARD_CEILING_MS - 60_000,
  });
  assert.throws(() => withLock(target, () => {}, { ...fast, exclusive: true }), LockBusyError);
});

test("breakLock: the operator's override removes a lock and says whose it was; absent -> null", () => {
  const target = held(makeTempDir("pd-lock-break-"), lockOf(process.pid));
  const info = breakLock(target);
  assert.equal(info.lock, lockPathFor(target));
  assert.equal(info.pid, String(process.pid));
  assert.equal(info.host, hostname());
  assert.ok(info.ageMs >= 0);
  assert.equal(existsSync(lockPathFor(target)), false);
  assert.equal(breakLock(target), null);
  assert.equal(breakLock(lockPathFor(held(makeTempDir("pd-lock-break2-"))))?.pid, "999");
});

test("default mode is unchanged: a held lock is waited on, then bypassed with a warning", () => {
  const target = held(makeTempDir("pd-lock-default-"));
  const r = withLock(target, () => "landed", fast);
  assert.equal(r.value, "landed");
  assert.equal(r.held, false);
  assert.match(r.warning, /stayed held for 30ms — writing without it/);
});
