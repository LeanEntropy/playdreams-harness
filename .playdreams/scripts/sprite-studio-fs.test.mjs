import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  acquireLock,
  fsyncDir,
  LOCK_EXPIRY_MS,
  RENAME_ATTEMPTS,
  readJson,
  releaseLock,
  renameWithRetry,
  withLock,
  writeFileAtomic,
  writeJsonAtomic,
} from "./sprite-studio-fs.mjs";

test("withLock creates the lock, runs the body, and always releases", () => {
  const dir = makeTempDir("ss-fs-lock-");
  const lock = join(dir, "store.lock");
  assert.equal(
    withLock(lock, () => existsSync(lock)),
    true,
    "held while the body ran",
  );
  assert.equal(existsSync(lock), false, "released on success");
  assert.throws(
    () =>
      withLock(lock, () => {
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.equal(existsSync(lock), false, "released on throw");
});

test("a live lock held by another owner is refused, not bypassed", () => {
  const dir = makeTempDir("ss-fs-busy-");
  const lock = join(dir, "store.lock");
  const held = acquireLock(lock, { pid: 4242, now: () => 1_000 });
  assert.throws(
    () => acquireLock(lock, { pid: 99, now: () => 1_500, waitMs: 0 }),
    (e) => e.code === "LOCK_BUSY" && e.message.includes("4242"),
  );
  assert.equal(releaseLock(held), "released");
});

test("a lock past its expiry is broken, and the break is logged", () => {
  const dir = makeTempDir("ss-fs-stale-");
  const lock = join(dir, "store.lock");
  const stale = acquireLock(lock, { pid: 4242, now: () => 1_000 });
  const logged = [];
  const held = acquireLock(lock, {
    pid: 99,
    now: () => 1_000 + LOCK_EXPIRY_MS + 1,
    log: (m) => logged.push(m),
  });
  assert.equal(held.owner, 99);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /stale lock/i);
  assert.match(logged[0], /4242/);
  assert.equal(releaseLock(stale, { log: () => {} }), "not-owner");
  assert.equal(releaseLock(held), "released");
});

test("writeJsonAtomic replaces in place and leaves no debris in tmp", () => {
  const dir = makeTempDir("ss-fs-atomic-");
  const tmp = join(dir, "tmp");
  const dest = join(dir, "goblin", "sprite-set.json");
  writeJsonAtomic(dest, { rev: 1, id: "goblin" }, tmp);
  assert.deepEqual(readJson(dest), { rev: 1, id: "goblin" });
  writeJsonAtomic(dest, { rev: 2, id: "goblin" }, tmp);
  assert.equal(readJson(dest).rev, 2);
  assert.deepEqual(readdirSync(tmp), [], "no .part files survive a successful write");
});

// A rename that fails with a transient Windows code `failures` times, then really renames.
function flakyRename(failures, code = "EPERM") {
  const calls = { n: 0 };
  const fn = (from, to) => {
    calls.n++;
    if (calls.n <= failures) throw Object.assign(new Error(`${code}: rename`), { code });
    return renameSync(from, to);
  };
  return { fn, calls };
}

test("writeFileAtomic retries a transient EPERM/EBUSY/EACCES rename and lands the file", () => {
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    const dir = makeTempDir("ss-fs-retry-");
    const tmp = join(dir, "tmp");
    const dest = join(dir, "library.json");
    const { fn, calls } = flakyRename(3, code);
    const slept = [];
    writeJsonAtomic(dest, { ok: code }, tmp, { renameFn: fn, sleep: (ms) => slept.push(ms) });
    assert.deepEqual(readJson(dest), { ok: code });
    assert.equal(calls.n, 4, `${code}: three failures, then the rename that landed`);
    assert.deepEqual(slept, [10, 20, 40], "a short, growing backoff between attempts");
    assert.deepEqual(readdirSync(tmp), [], "no .part left behind");
  }
});

test("writeFileAtomic throws the last error after the bounded retries and removes its .part", () => {
  const dir = makeTempDir("ss-fs-retry-fail-");
  const tmp = join(dir, "tmp");
  const dest = join(dir, "library.json");
  const { fn, calls } = flakyRename(Number.POSITIVE_INFINITY);
  const slept = [];
  assert.throws(
    () => writeJsonAtomic(dest, { ok: 1 }, tmp, { renameFn: fn, sleep: (ms) => slept.push(ms) }),
    (e) => e.code === "EPERM",
  );
  assert.equal(calls.n, RENAME_ATTEMPTS);
  assert.ok(Math.max(...slept) <= 200, "each wait is capped");
  assert.equal(existsSync(dest), false);
  assert.deepEqual(readdirSync(tmp), [], "the staged .part is cleaned up on final failure");
});

test("renameWithRetry does not retry a non-transient error", () => {
  let n = 0;
  assert.throws(
    () =>
      renameWithRetry("a", "b", {
        renameFn: () => {
          n++;
          throw Object.assign(new Error("gone"), { code: "ENOENT" });
        },
        sleep: () => assert.fail("must not sleep"),
      }),
    (e) => e.code === "ENOENT",
  );
  assert.equal(n, 1);
});

test("writeFileAtomic writes bytes verbatim", () => {
  const dir = makeTempDir("ss-fs-bytes-");
  mkdirSync(join(dir, "tmp"), { recursive: true });
  const dest = join(dir, "r-001.png");
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
  writeFileAtomic(dest, bytes, join(dir, "tmp"));
  assert.ok(readFileSync(dest).equals(bytes));
});

test("readJson returns the fallback for a missing or corrupt file", () => {
  const dir = makeTempDir("ss-fs-read-");
  assert.deepEqual(readJson(join(dir, "nope.json"), { a: 1 }), { a: 1 });
  writeFileSync(join(dir, "bad.json"), "{not json");
  assert.equal(readJson(join(dir, "bad.json"), null), null);
});

// Release ownership (token + file identity) is covered in sprite-studio-lock-release.test.mjs.

test("fsyncDir reports a genuine fsync failure through the log seam instead of swallowing it", () => {
  const logged = [];
  fsyncDir("irrelevant-for-this-test", {
    log: (m) => logged.push(m),
    openFn: () => 999,
    fsyncFn: () => {
      throw Object.assign(new Error("boom"), { code: "EIO" });
    },
    closeFn: () => {},
  });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /EIO/);
});

test("fsyncDir stays quiet for the expected platform-unsupported fsync error (EPERM)", () => {
  const logged = [];
  fsyncDir("irrelevant-for-this-test", {
    log: (m) => logged.push(m),
    openFn: () => 999,
    fsyncFn: () => {
      throw Object.assign(new Error("nope"), { code: "EPERM" });
    },
    closeFn: () => {},
  });
  assert.equal(logged.length, 0, "the known Windows directory-fsync quirk must not spam the log");
});
