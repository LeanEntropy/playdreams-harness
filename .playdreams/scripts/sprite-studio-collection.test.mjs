// .playdreams/scripts/sprite-studio-collection.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import {
  allocateImageIds,
  imageBytes,
  listImages,
  putImage,
  readImage,
} from "./sprite-studio-collection.mjs";
import { mutateImages, readImages } from "./sprite-studio-collection-core.mjs";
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
const leaves = (root) =>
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

test("ids are store-allocated, monotonic, and the numeric part IS the allocation ordinal", () => {
  const root = store("ss-coll-alloc-");
  assert.deepEqual(allocateImageIds(root, 3, { now: NOW }).imageIds, ["i-001", "i-002", "i-003"]);
  assert.deepEqual(allocateImageIds(root, 1, { now: NOW }).imageIds, ["i-004"]);
  assert.equal(readImages(root).imageCounter, 4);
});

test("allocateImageIds refuses a count that is not a positive integer", () => {
  const root = store("ss-coll-count-");
  const bads = [0, -1, 1.5, "3", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53];
  for (const bad of bads)
    assert.throws(
      () => allocateImageIds(root, bad, { now: NOW }),
      (e) => e.code === "BAD_FIELD",
      `count ${String(bad)} must be refused`,
    );
  assert.equal(readImages(root).imageCounter, 0, "a refused allocation moves nothing");
  assert.equal(readImages(root).rev, 0, "and opens no transaction");
});

test("a BURNED id is never handed out again, even though nothing stored it", () => {
  const root = store("ss-coll-burn-");
  allocateImageIds(root, 2, { now: NOW }); // i-001, i-002 — both requests then fail
  // The retry gets a FRESH id. It does not, and must not, get i-001 back: the counter is an
  // allocation high-water mark, not a free list, so the two failures are gone for good.
  const [retry] = allocateImageIds(root, 1, { now: NOW }).imageIds;
  assert.equal(retry, "i-003");
  put(root, retry);
  assert.deepEqual(
    listImages(root).images.map((r) => r.imageId),
    ["i-003"],
  );
  assert.deepEqual(allocateImageIds(root, 1, { now: NOW }).imageIds, ["i-004"]);
});

test("putImage refuses an id past the allocation, and refuses a second put of one id", () => {
  const root = store("ss-coll-guard-");
  allocateImageIds(root, 1, { now: NOW });
  assert.throws(
    () => put(root, "i-009"),
    (e) => e.code === "BAD_FIELD",
  );
  put(root, "i-001");
  assert.throws(
    () => put(root, "i-001"),
    (e) => e.code === "ID_TAKEN",
  );
});

// The guard above must not merely refuse — it must leave NOTHING behind. A refusal that had
// already written the PNG would hand the reaper work a healthy store should never make.
test("a refused put writes no bytes, stores no record, and does not move the counter", () => {
  const root = store("ss-coll-refuse-");
  allocateImageIds(root, 2, { now: NOW });
  const revBefore = readImages(root).rev;
  const cases = [
    ["i-009", {}, "BAD_FIELD"],
    ["i-001", { pngBytes: Buffer.alloc(0) }, "BAD_FIELD"],
    ["i-001", { pngBytes: "not a buffer" }, "BAD_FIELD"],
    ["i-001", { billing: null }, "BAD_FIELD"],
    ["i-001", { source: "conjured" }, "BAD_FIELD"],
    ["i-001", { displayName: 42 }, "BAD_FIELD"],
    ["i-001", { slug: "../evil" }, "BAD_ID"],
    ["i-0001", {}, "BAD_ID"],
    ["i-1", {}, "BAD_ID"],
  ];
  for (const [id, over, code] of cases)
    assert.throws(
      () => put(root, id, over),
      (e) => e.code === code,
      `${id} ${JSON.stringify(over)} must be refused with ${code}`,
    );
  assert.deepEqual(leaves(root), [], "no bytes were written by any refused put");
  assert.equal(readImages(root).images.length, 0);
  assert.equal(readImages(root).imageCounter, 2, "the counter is untouched");
  assert.equal(readImages(root).rev, revBefore, "and no transaction committed");
});

test("the stored leaf is the id PLUS the slug, and the bytes come back byte-identical", () => {
  const root = store("ss-coll-leaf-");
  allocateImageIds(root, 2, { now: NOW });
  const bytes = png();
  put(root, "i-001", { pngBytes: bytes });
  put(root, "i-002", { pngBytes: bytes, slug: "" });
  assert.deepEqual(leaves(root), ["i-001-goblin-scout.png", "i-002.png"]);
  assert.equal(readImage(root, "i-001").file, "images/i-001-goblin-scout.png");
  assert.ok(imageBytes(root, "i-001").equals(bytes));
});

test("two images with the SAME description do not collide — the id prefix separates them", () => {
  const root = store("ss-coll-dupe-");
  allocateImageIds(root, 2, { now: NOW });
  put(root, "i-001");
  put(root, "i-002");
  assert.equal(readImage(root, "i-001").slug, readImage(root, "i-002").slug);
  assert.notEqual(readImage(root, "i-001").file, readImage(root, "i-002").file);
  assert.equal(leaves(root).length, 2);
});

test("a missing id is NOT_FOUND, and an indexed record with no bytes is NOT_FOUND too", () => {
  const root = store("ss-coll-missing-");
  assert.throws(
    () => readImage(root, "i-001"),
    (e) => e.code === "NOT_FOUND",
  );
  assert.throws(
    () => readImage(root, "i-12"),
    (e) => e.code === "BAD_ID",
  );
  // The second half of this test's own name, which the brief's version never exercised: the
  // record is present and healthy, the BYTES are gone. That must be NOT_FOUND, not an ENOENT
  // escaping as an unclassified Error.
  allocateImageIds(root, 1, { now: NOW });
  const { image } = put(root, "i-001");
  unlinkSync(join(root, image.file));
  assert.throws(
    () => imageBytes(root, "i-001"),
    (e) => e.code === "NOT_FOUND" && /missing on disk/.test(e.message),
  );
  assert.equal(readImage(root, "i-001").imageId, "i-001", "the record itself still reads");
});

// Containment holds AFTER resolution, not merely at the door: the store is gitignored, so a
// stored record is not a trusted input. A hand-edited slug must fail on the way OUT.
test("a hand-edited record cannot steer a read outside the store", () => {
  const root = store("ss-coll-contain-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  mutateImages(
    root,
    (draft) => {
      draft.images[0].slug = "../../../../etc";
    },
    { now: NOW },
  );
  assert.throws(
    () => imageBytes(root, "i-001"),
    (e) => e.code === "BAD_ID" || e.code === "PATH_ESCAPE",
  );
});

test("the record's rev starts at 1 and the collection rev counts transactions, not images", () => {
  const root = store("ss-coll-revs-");
  allocateImageIds(root, 2, { now: NOW }); // rev 1
  assert.equal(put(root, "i-001").rev, 2);
  assert.equal(put(root, "i-002").rev, 3);
  assert.equal(readImage(root, "i-001").rev, 1, "per-image rev, not the collection's");
  assert.equal(listImages(root).imageCounter, 2);
});

// THE PROOF that decision, allocation and commit share ONE hold with no re-acquire, made two
// ways at once. (a) The lock is genuinely EXCLUSIVE: a nested acquisition refuses rather than
// re-entering, so any second acquire on a real code path would be a hard failure, not a silent
// one. (b) putImage and allocateImageIds nonetheless succeed — therefore neither re-acquires.
// A re-entrant lock would make (b) prove nothing; this test is what rules that out.
test("images.lock is EXCLUSIVE, so a second acquire on any path would refuse", () => {
  const root = store("ss-coll-reentry-");
  assert.throws(
    () => mutateImages(root, () => allocateImageIds(root, 1, { now: NOW }), { now: NOW }),
    (e) => e.code === "LOCK_BUSY",
    "the collection lock must not be re-entrant",
  );
  // And the failed outer transaction left nothing behind, lock included.
  assert.equal(readImages(root).rev, 0);
  assert.equal(existsSync(join(root, "images", "images.lock")), false);
  // The whole put path still works, so it takes the lock exactly once.
  assert.deepEqual(allocateImageIds(root, 1, { now: NOW }).imageIds, ["i-001"]);
  assert.equal(put(root, "i-001").image.imageId, "i-001");
});

test("imageBytes separates 'missing on disk' from 'could not be read'", () => {
  const root = store("ss-coll-bytes-codes-");
  allocateImageIds(root, 1, { now: NOW });
  const { image } = put(root, "i-001");
  const file = join(root, image.file);
  unlinkSync(file);
  assert.throws(
    () => imageBytes(root, "i-001"),
    (e) => e.code === "NOT_FOUND" && /missing on disk/.test(e.message),
  );
  // A DIRECTORY where the bytes should be reads as EISDIR, not ENOENT. The record is perfectly
  // healthy, so reporting NOT_FOUND would send a caller hunting for a record that is right there.
  mkdirSync(file, { recursive: true });
  assert.throws(
    () => imageBytes(root, "i-001"),
    (e) => e.code === "BAD_FIELD" && /cannot read the bytes/.test(e.message),
  );
});

// m3. Ordering is by ALLOCATION ORDINAL. localeCompare put i-1000 before i-999, which is a trap
// for any later reader who assumes the array is in allocation order.
test("records are ordered by allocation ordinal, not by string collation", () => {
  const root = store("ss-coll-order-");
  // In batches: MAX_ALLOCATE caps a single call at 64, which is itself a control (a caller-sized
  // loop under the store's only write lock). Sixteen batches carry the counter past 1000.
  for (let i = 0; i < 16; i++) allocateImageIds(root, 64, { now: NOW });
  assert.equal(readImages(root).imageCounter, 1024);
  for (const id of ["i-999", "i-1000", "i-001", "i-100"]) put(root, id, { slug: "" });
  assert.deepEqual(
    listImages(root).images.map((r) => r.imageId),
    ["i-001", "i-100", "i-999", "i-1000"],
  );
});
