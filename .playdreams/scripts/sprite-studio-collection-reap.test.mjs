// .playdreams/scripts/sprite-studio-collection-reap.test.mjs
//
// The REAPER and the delete lifecycle. Split out of sprite-studio-collection.test.mjs at the
// 300-line cap along a real seam rather than by shaving: that file owns allocation, put, the
// guards and the reads; this one owns what happens to BYTES nobody references and to records on
// their way out. The two share only the `put` helper, which is small enough to duplicate.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import {
  allocateImageIds,
  assertBindable,
  imageBytes,
  listImages,
  putImage,
  readImage,
  reindexImages,
} from "./sprite-studio-collection.mjs";
import { mutateImages, newImages, readImages } from "./sprite-studio-collection-core.mjs";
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

test("reindexImages REAPS orphaned bytes and never touches a byte a record names", () => {
  const root = store("ss-coll-reap-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  // The R31 crash residue: a PNG written for an id whose record never landed.
  writeFileSync(join(root, "images", "i-002-ghost.png"), png());
  // A stale leaf for a LIVE record (a hand-edited slug) is orphaned too — the record names one
  // leaf and only that leaf.
  writeFileSync(join(root, "images", "i-001-old-name.png"), png());
  // Something that is not an image leaf at all is left strictly alone.
  writeFileSync(join(root, "images", "notes.txt"), "keep me");
  const out = reindexImages(root);
  assert.deepEqual(out.reaped.sort(), ["i-001-old-name.png", "i-002-ghost.png"]);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
  assert.ok(existsSync(join(root, "images", "notes.txt")));
  assert.equal(readFileSync(join(root, "images", "notes.txt"), "utf8"), "keep me");
  assert.equal(listImages(root).images.length, 1);
});

// The reaper is an unlink loop, so its restraint is the property worth pinning hardest: it may
// only remove a leaf THIS MODULE could have produced, and it must never write images.json.
test("reindexImages leaves alone every name imageLeaf could not have produced", () => {
  const root = store("ss-coll-reap-strict-");
  const keep = [
    "i-001.png.bak", // not a .png leaf
    "i-12-short.png", // non-canonical id — refused by assertImageId, so never ours
    "i-0012-padded.png", // the other non-canonical spelling
    "i-001-UPPER.png", // a slug shape assertSlug refuses
    "i-001-trailing-.png", // ditto
    "x-001-other.png", // not an image id at all
    "i-001-goblin-scout.png.tmp", // a staging leaf, not a .png
    "README", // no extension at all
  ];
  for (const f of keep) writeFileSync(join(root, "images", f), "x");
  // images.json is the collection itself and must survive the sweep. It gets a VALID document
  // rather than junk: since the C1 fix an unparseable one is refused outright, so writing junk
  // here would test the refusal, not the reaper. images.lock is deliberately NOT in this fixture
  // — the reaper now takes the lock, so that file legitimately appears and disappears.
  writeFileSync(join(root, "images", "images.json"), JSON.stringify(newImages()));
  const revBefore = readImages(root).rev;
  const out = reindexImages(root);
  assert.deepEqual(out.reaped, [], "nothing here was ours to reap");
  for (const f of keep) assert.ok(existsSync(join(root, "images", f)), `${f} must survive`);
  assert.ok(existsSync(join(root, "images", "images.json")), "the collection itself survives");
  assert.equal(readImages(root).rev, revBefore, "the reaper never writes the collection");
});

test("reindexImages keeps the bytes of a record that is mid-delete", () => {
  const root = store("ss-coll-reap-deleting-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  mutateImages(
    root,
    (draft) => {
      draft.images[0].deleting = true;
    },
    { now: NOW },
  );
  assert.deepEqual(reindexImages(root).reaped, []);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
  assert.equal(listImages(root).images.length, 0, "but it is hidden from the listing");
  assert.equal(readImage(root, "i-001").deleting, true, "and still directly readable");
});

test("a record marked deleting refuses to become a new binding or a new chain source", () => {
  const root = store("ss-coll-deleting-");
  allocateImageIds(root, 1, { now: NOW });
  const { image } = put(root, "i-001");
  assert.equal(assertBindable(image), image);
  assert.throws(
    () => assertBindable({ ...image, deleting: true }),
    (e) => e.code === "NOT_FOUND",
  );
});

// THE LAST-COPY RULE. The sweep decides "is this leaf referenced?" by NAME, which collapses "no
// record names this leaf" with "no record names it UNDER THIS NAME". When a live record's slug no
// longer matches the leaf its bytes are actually stored under, reaping by name deletes the ONLY
// copy and leaves the record pointing at nothing — the dangling pointer this module's write
// ordering exists to prevent, produced by an irreversible unlink.
//
// The brief licensed the general rule ("a stale leaf for a LIVE record is orphaned too"), and that
// is sound when the record's OWN leaf exists — a rename that wrote the new leaf first. It never
// sanctioned deleting a record's last copy. Nothing edits a slug today; Tasks 37-39 do.
test("a live record's LAST COPY is never reaped when its slug drifts", () => {
  const root = store("ss-coll-reap-lastcopy-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  const bytesOnDisk = readFileSync(join(root, "images", "i-001-goblin-scout.png"));
  // The record's name drifts; its BYTES do not move. This is a rename whose first half landed.
  mutateImages(
    root,
    (draft) => {
      draft.images[0].slug = "orc-raider";
    },
    { now: NOW },
  );
  assert.deepEqual(reindexImages(root).reaped, [], "the only copy must not be reaped");
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
  assert.ok(readFileSync(join(root, "images", "i-001-goblin-scout.png")).equals(bytesOnDisk));
});

// The variant that also falsified the skip-catch's stated rationale: a record whose leaf cannot be
// BUILT was skipped entirely, so its real bytes lost their only protector and were reaped one loop
// later. Skipping it is exactly what made the sweep protect LESS. A record that reaches the catch
// now protects its whole id-prefix rather than nothing.
test("a record whose leaf cannot even be BUILT still protects its own bytes", () => {
  const root = store("ss-coll-reap-badslug-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  mutateImages(
    root,
    (draft) => {
      draft.images[0].slug = "NOT A VALID SLUG";
    },
    { now: NOW },
  );
  assert.deepEqual(reindexImages(root).reaped, []);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
});

// The inverse, so the rule does not become "never reap anything": a leaf whose record is GONE has
// no last copy to protect and is still swept.
test("a genuine orphan whose record is gone is STILL reaped", () => {
  const root = store("ss-coll-reap-inverse-");
  allocateImageIds(root, 2, { now: NOW });
  put(root, "i-001");
  writeFileSync(join(root, "images", "i-002-ghost.png"), png());
  assert.deepEqual(reindexImages(root).reaped, ["i-002-ghost.png"]);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
});

// And the brief's original rule survives where it was actually sound: once the record's OWN leaf is
// on disk, a stale duplicate under the same id is genuinely redundant and is swept.
test("a stale duplicate IS reaped once the record's own leaf is present", () => {
  const root = store("ss-coll-reap-dupe-stale-");
  allocateImageIds(root, 1, { now: NOW });
  put(root, "i-001");
  // The completed rename: the new leaf exists, the old one is now redundant.
  writeFileSync(join(root, "images", "i-001-old-name.png"), png());
  assert.deepEqual(reindexImages(root).reaped, ["i-001-old-name.png"]);
  assert.ok(existsSync(join(root, "images", "i-001-goblin-scout.png")));
  assert.ok(imageBytes(root, "i-001").length > 0, "the record still resolves");
});
