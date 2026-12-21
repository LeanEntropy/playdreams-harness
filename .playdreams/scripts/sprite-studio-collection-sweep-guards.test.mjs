// .playdreams/scripts/sprite-studio-collection-sweep-guards.test.mjs
//
// WHEN THE SWEEP REFUSES TO RUN. Split from sprite-studio-collection-reap.test.mjs at the 300-line
// cap along a real seam: that file owns the reaper's DECISIONS — which bytes it removes and which
// it must never touch — and this one owns its PRECONDITIONS, the states in which it must decline
// to sweep at all (a put holding the lock, a directory that is absent, is not a directory, cannot
// be statted, or cannot be listed). Every one of these must refuse rather than report a clean
// sweep of zero orphans.
//
// The REAPER and the delete lifecycle. Split out of sprite-studio-collection.test.mjs at the
// 300-line cap along a real seam rather than by shaving: that file owns allocation, put, the
// guards and the reads; this one owns what happens to BYTES nobody references and to records on
// their way out. The two share only the `put` helper, which is small enough to duplicate.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { allocateImageIds, putImage, reindexImages } from "./sprite-studio-collection.mjs";
import { mutateImages } from "./sprite-studio-collection-core.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-10T10:00:00.000Z";
const IGNORED = { exec: () => ({ status: 0 }) };
const png = (w = 8, h = 8) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 7) });

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  return root;
}

const BILLING = { status: "charged", usd: 0.04, basis: "measured" };
const _leaves = (root) =>
  readdirSync(join(root, "images"))
    .filter((f) => f.endsWith(".png"))
    .sort();

function put(root, imageId, over = {}) {
  return putImage(root, {
    imageId,
    pngBytes: png(),
    slug: "goblin-scout",
    displayName: "Goblin Scout",
    source: "generated",
    billing: BILLING,
    w: 8,
    h: 8,
    now: NOW,
    ...over,
  });
}

// I1. The reaper takes images.lock, so it CANNOT run concurrently with a put. The in-flight
// window is real: putImage writes its PNG before it commits its record, so between those two
// moments live bytes look exactly like crash residue. Staging that state from inside the
// transaction is the only way to observe it — and from there the reaper must refuse, not delete.
test("reindexImages takes the lock and cannot reap an IN-FLIGHT put's bytes", () => {
  const root = store("ss-coll-reap-inflight-");
  allocateImageIds(root, 1, { now: NOW });
  let sweptFrom = null;
  assert.throws(
    () =>
      mutateImages(
        root,
        () => {
          // Exactly the in-flight state: the PNG is on disk, the record has not committed.
          writeFileSync(join(root, "images", "i-001-goblin-scout.png"), png());
          try {
            reindexImages(root);
          } catch (e) {
            sweptFrom = e.code;
            throw e;
          }
        },
        { now: NOW },
      ),
    (e) => e.code === "LOCK_BUSY",
  );
  assert.equal(sweptFrom, "LOCK_BUSY", "the reaper must refuse, not sweep, while a put holds it");
  assert.ok(
    existsSync(join(root, "images", "i-001-goblin-scout.png")),
    "the in-flight bytes must still be there",
  );
  // And outside a transaction it sweeps normally — the lock is a guard, not a disablement.
  assert.deepEqual(reindexImages(root).reaped, ["i-001-goblin-scout.png"]);
});

// The same two-facts-one-value audit the collection document got, applied to the other two reads
// in this module: "there is nothing there" must not be spelled the same way as "I could not look".
test("a sweep with nothing to sweep CREATES NOTHING — it must not make the directory it sweeps", () => {
  const root = store("ss-coll-reap-noscan-");
  const dir = join(root, "images");
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(reindexImages(root).reaped, [], "absent is a clean sweep of nothing");
  // Taking images.lock first would mkdir images/ on the way in, so a READ-ONLY sweep would
  // create the directory it swept — and that would also make every check below unreachable.
  assert.equal(existsSync(dir), false, "a read-only sweep must not create images/");
});

test("a sweep that CANNOT LOOK refuses with a coded error, and never reports a clean sweep", () => {
  const root = store("ss-coll-reap-notdir-");
  const dir = join(root, "images");
  rmSync(dir, { recursive: true, force: true });
  // images/ exists but is a FILE. Before the pre-check this reached acquireLock's mkdir and threw
  // a raw, un-coded EEXIST Error straight through the module's StoreError boundary.
  writeFileSync(dir, "not a directory");
  let thrown = null;
  try {
    reindexImages(root);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "a sweep that cannot look must not report a clean sweep of zero orphans");
  assert.equal(thrown.name, "StoreError", "no un-coded error may escape the module boundary");
  assert.equal(thrown.code, "BAD_FIELD");
  assert.match(thrown.message, /not a directory/);
  assert.equal(readFileSync(dir, "utf8"), "not a directory", "and it changed nothing");
});

// The non-ENOENT arm of the same discrimination. EACCES is the realistic case — another process
// has the directory locked down — and it cannot be produced on a test box without ACL surgery,
// so it is injected. Without this the arm is a guard no mutant can kill, which is exactly the
// shape of protection this task has already had to fix twice.
test("a sweep whose directory cannot be STATTED refuses, and does not report a clean sweep", () => {
  const root = store("ss-coll-reap-eacces-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  writeFileSync(join(root, "images", "i-002-ghost.png"), png());
  const denied = (path) => {
    const e = new Error(`EACCES: permission denied, stat '${path}'`);
    e.code = "EACCES";
    throw e;
  };
  let thrown = null;
  try {
    reindexImages(root, { stat: denied });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "a sweep that could not look must not report a clean sweep of zero orphans");
  assert.equal(thrown.name, "StoreError");
  assert.equal(thrown.code, "BAD_FIELD");
  assert.match(thrown.message, /EACCES/);
  // Nothing was deleted on the way to that refusal — not even the genuine orphan.
  assert.ok(existsSync(join(root, "images", "i-002-ghost.png")));
  // ENOENT still means "nothing to sweep", so the two facts stay distinct under injection too.
  const absent = (path) => {
    const e = new Error(`ENOENT: no such file or directory, stat '${path}'`);
    e.code = "ENOENT";
    throw e;
  };
  assert.deepEqual(reindexImages(root, { stat: absent }).reaped, []);
});

// The residual from deleting the old catch: search and list are different permission bits, so a
// directory can STAT fine and fail on readdir (POSIX `--x`, and the Windows ACL equivalent). That
// escaped as a raw un-coded Error. The replacement catch is safe precisely because it has NO early
// return — a catch that always throws cannot collapse "nothing there" into "could not look".
test("a readdir failure a successful stat did not predict is CODED, not raw", () => {
  const root = store("ss-coll-reap-readdir-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  // stat succeeds and reports a directory; readdir then fails. Injected, because the real shape
  // needs ACL surgery — the same reason the stat seam exists.
  const statOk = () => ({ isDirectory: () => true });
  let thrown = null;
  try {
    reindexImages(root, {
      stat: statOk,
      readdir: () => {
        const e = new Error("EACCES: permission denied, scandir");
        e.code = "EACCES";
        throw e;
      },
    });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "a sweep that could not list must throw, never report zero orphans");
  assert.equal(thrown.name, "StoreError", "no un-coded error may escape the module boundary");
  assert.equal(thrown.code, "BAD_FIELD");
  assert.match(thrown.message, /EACCES/);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")), "and deleted nothing");
});
