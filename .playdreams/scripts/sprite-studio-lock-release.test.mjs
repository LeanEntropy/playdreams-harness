// The release rule: a release deletes ONLY the lock its own acquire created, and says which of
// released / already-gone / not-owner happened. Split from sprite-studio-fs-lock.test.mjs (break
// rules) and sprite-studio-fs.test.mjs (withLock and the writers).
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  acquireLock,
  LOCK_EXPIRY_MS,
  releaseLock,
  withLock,
  withLockAsync,
} from "./sprite-studio-fs.mjs";

const lockIn = (prefix) => join(makeTempDir(prefix), "store.lock");
const tokenOn = (lock) => JSON.parse(readFileSync(lock, "utf8")).token;
const LATE = () => 1_000 + LOCK_EXPIRY_MS + 1;

test("a release deletes its own lock and says released", () => {
  const lock = lockIn("ss-release-own-");
  const held = acquireLock(lock, { now: () => 1_000 });
  assert.equal(typeof held.token, "string");
  assert.equal(tokenOn(lock), held.token, "the token is written into the lock record");
  assert.equal(releaseLock(held), "released");
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(`${lock}.break`), false);
});

test("a late release after expiry leaves the second holder's lock intact", () => {
  const lock = lockIn("ss-release-late-");
  const logged = [];
  const first = acquireLock(lock, { pid: 111, now: () => 1_000 });
  const second = acquireLock(lock, { pid: 222, now: LATE, log: () => {} }); // breaks the stale one
  assert.equal(releaseLock(first, { log: (m) => logged.push(m) }), "not-owner");
  assert.equal(tokenOn(lock), second.token, "the second holder's lock survives");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not-owner/);
  assert.equal(releaseLock(second), "released");
});

test("two holders in ONE process are told apart by token, not by pid", () => {
  const lock = lockIn("ss-release-samepid-");
  const first = acquireLock(lock, { now: () => 1_000 });
  const second = acquireLock(lock, { now: LATE, log: () => {} });
  assert.equal(first.owner, second.owner, "same pid");
  assert.notEqual(first.token, second.token);
  assert.equal(releaseLock(first, { log: () => {} }), "not-owner");
  assert.equal(tokenOn(lock), second.token);
  assert.equal(releaseLock(second), "released");
});

test("releasing a lock that is already gone says already-gone", () => {
  const lock = lockIn("ss-release-gone-");
  const held = acquireLock(lock);
  rmSync(lock);
  const logged = [];
  assert.equal(releaseLock(held, { log: (m) => logged.push(m) }), "already-gone");
  assert.match(logged[0], /already-gone/);
});

test("a release by the wrong token, or for a replaced file, says not-owner and deletes nothing", () => {
  const lock = lockIn("ss-release-token-");
  const held = acquireLock(lock);
  const quiet = { log: () => {} };
  assert.equal(releaseLock({ ...held, token: "not-mine" }, quiet), "not-owner");
  assert.equal(existsSync(lock), true);
  // The SAME record under a new inode is a replacement, not the file this acquire created.
  const copy = `${lock}.copy`;
  writeFileSync(copy, readFileSync(lock));
  renameSync(copy, lock);
  assert.equal(releaseLock(held, quiet), "not-owner");
  assert.equal(existsSync(lock), true);
  // An EMPTY lock is another acquire's mid-create: ours is written before acquireLock returns.
  writeFileSync(lock, "");
  assert.equal(releaseLock(held, quiet), "not-owner");
  // A file that is not a lock record at all cannot be proved anyone's.
  writeFileSync(lock, "{torn");
  assert.equal(releaseLock(held, quiet), "unverifiable");
  assert.equal(readFileSync(lock, "utf8"), "{torn");
});

test("a release without the acquire's handle is refused", () => {
  const lock = lockIn("ss-release-nohandle-");
  acquireLock(lock);
  assert.throws(
    () => releaseLock(lock),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal(existsSync(lock), true);
});

// DETERMINISTIC INTERLEAVING. A release verifies, then unlinks. A breaker that replaces the lock
// between those two steps would have its new lock deleted, so a release verifies and unlinks under
// the same break guard every breaker takes. The seam runs a breaker at the last verification step,
// and hands back the file identity from before it, so only the guard can stop the delete.
test("a breaker cannot replace a lock between a release's check and its unlink", () => {
  const lock = lockIn("ss-release-toctou-");
  const held = acquireLock(lock, { pid: 111, now: () => 1_000 });
  const before = statSync(lock, { bigint: true });
  let t = LATE();
  let breaker;
  const stat = (p, o) => {
    if (p === lock && !breaker) {
      try {
        breaker = { held: acquireLock(lock, { pid: 222, waitMs: 50, now: () => (t += 10) }) };
      } catch (e) {
        breaker = { error: e };
      }
      return before;
    }
    return statSync(p, o);
  };
  assert.equal(releaseLock(held, { stat }), "released");
  assert.equal(
    breaker.held,
    undefined,
    "the breaker must not get in while the release holds the guard",
  );
  assert.equal(breaker.error?.lockState, "breaking");
  assert.equal(existsSync(lock), false);
});

test("withLock releases through its own handle: a stale body cannot delete the next holder's lock", () => {
  const lock = lockIn("ss-release-withlock-");
  let second;
  withLock(
    lock,
    () => {
      second = acquireLock(lock, { now: LATE, log: () => {} });
    },
    { now: () => 1_000, log: () => {} },
  );
  assert.equal(tokenOn(lock), second.token, "the next holder's lock survives withLock's release");
  assert.equal(releaseLock(second), "released");
});

test("a release that cannot take the guard, or cannot examine it, leaves the lock and says which", () => {
  const lock = lockIn("ss-release-guard-");
  const held = acquireLock(lock);
  const quiet = { log: () => {} };
  writeFileSync(`${lock}.break`, ""); // an unlinker is inside right now
  assert.equal(releaseLock(held, { ...quiet, waitMs: 0 }), "guard-busy");
  assert.equal(tokenOn(lock), held.token);
  rmSync(`${lock}.break`);
  mkdirSync(`${lock}.break`); // not a guard this module could have made
  assert.equal(releaseLock(held, quiet), "unverifiable");
  assert.equal(tokenOn(lock), held.token);
  rmSync(`${lock}.break`, { recursive: true });
  assert.equal(releaseLock(held), "released");
});

// A guard that cannot even be CREATED (its directory gone, EACCES, old-Windows EPERM) says nothing
// about whose lock is there. It is a verdict, not an exception: thrown out of withLock's finally it
// would replace the result of a body that already committed.
test("a guard that cannot be created is a logged unverifiable result, never a throw", () => {
  const dir = makeTempDir("ss-release-noguard-");
  const lock = join(dir, "sub", "store.lock");
  const logged = [];
  const held = acquireLock(lock);
  rmSync(join(dir, "sub"), { recursive: true });
  assert.equal(releaseLock(held, { log: (m) => logged.push(m) }), "unverifiable");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /unverifiable.*ENOENT/);
  const committed = withLock(
    lock,
    () => {
      rmSync(join(dir, "sub"), { recursive: true });
      return "the body committed";
    },
    { log: () => {} },
  );
  assert.equal(committed, "the body committed", "the release did not mask the body's result");
});

test("withLockAsync releases through its own handle too", async () => {
  const lock = lockIn("ss-release-withlockasync-");
  let second;
  await withLockAsync(
    lock,
    async () => {
      second = acquireLock(lock, { now: LATE, log: () => {} });
    },
    { now: () => 1_000, log: () => {} },
  );
  assert.equal(tokenOn(lock), second.token, "the next holder's lock survives");
  assert.equal(releaseLock(second), "released");
});
