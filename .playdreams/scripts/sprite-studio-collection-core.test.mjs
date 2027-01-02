// .playdreams/scripts/sprite-studio-collection-core.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  findImage,
  mutateImages,
  newImages,
  readImages,
} from "./sprite-studio-collection-core.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-10T10:00:00.000Z";
const IGNORED = { exec: () => ({ status: 0 }) };

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  return root;
}

test("an absent collection reads as an empty one, and a write makes it real", () => {
  const root = store("ss-coll-empty-");
  assert.deepEqual(readImages(root), newImages());
  const out = mutateImages(
    root,
    (draft) => {
      draft.imageCounter = 3;
      return "ok";
    },
    { now: NOW },
  );
  assert.equal(out.rev, 1);
  assert.equal(out.result, "ok");
  assert.equal(readImages(root).imageCounter, 3);
  assert.equal(readImages(root).rev, 1);
});

test("the collection rev bumps once per transaction and the draft is a COPY", () => {
  const root = store("ss-coll-rev-");
  const before = readImages(root);
  mutateImages(root, (draft) => draft.images.push({ imageId: "i-001" }), { now: NOW });
  assert.deepEqual(before.images, [], "the object handed back by readImages must not be mutated");
  const second = mutateImages(root, () => null, { now: NOW });
  assert.equal(second.rev, 2);
});

test("a throw inside the transaction writes NOTHING and releases the lock", () => {
  const root = store("ss-coll-throw-");
  mutateImages(root, (draft) => draft.images.push({ imageId: "i-001" }), { now: NOW });
  assert.throws(() =>
    mutateImages(
      root,
      (draft) => {
        draft.images.push({ imageId: "i-002" });
        throw new Error("nope");
      },
      { now: NOW },
    ),
  );
  const doc = readImages(root);
  assert.equal(doc.rev, 1);
  assert.equal(doc.images.length, 1);
  // The lock is released, so the next transaction succeeds rather than hanging on a corpse.
  assert.equal(mutateImages(root, () => null, { now: NOW }).rev, 2);
});

// The lock is not merely released on the happy path — the mutation must actually TAKE it. A
// primitive that read, mutated and wrote without locking would pass every test above.
test("the transaction actually HOLDS images.lock while fn runs", () => {
  const root = store("ss-coll-held-");
  const lock = join(root, "images", "images.lock");
  let seen = null;
  mutateImages(
    root,
    () => {
      seen = existsSync(lock);
      return null;
    },
    { now: NOW },
  );
  assert.equal(seen, true, "images.lock must exist for the duration of the transaction");
  assert.equal(existsSync(lock), false, "and must be gone once it returns");
});

test("an unreadable version is REFUSED rather than read as the shape it is not", () => {
  const root = store("ss-coll-ver-");
  mkdirSync(join(root, "images"), { recursive: true });
  writeFileSync(join(root, "images", "images.json"), JSON.stringify({ version: 99, images: [] }));
  assert.throws(
    () => readImages(root),
    (e) => e.code === "BAD_FIELD" && /version 99/.test(e.message),
  );
});

test("findImage is STRICT: a number, a near-miss id and a prototype key all MISS", () => {
  const doc = { images: [{ imageId: "i-012" }] };
  assert.equal(findImage(doc, "i-012").imageId, "i-012");
  for (const miss of [12, "12", "i-12", "__proto__", "constructor", null, undefined])
    assert.equal(findImage(doc, miss), null, `${String(miss)} must not resolve to a record`);
});

// A version-1 document is not therefore a WELL-SHAPED one. The store is gitignored, so a hand
// edit or a truncated write is reachable, and every one of these would otherwise reach
// findImage's `.find` as a TypeError no error-code boundary classifies — or be written straight
// back out by the next transaction.
test("a version-1 document with a broken shape is REFUSED, not read", () => {
  const root = store("ss-coll-shape-");
  const file = join(root, "images", "images.json");
  mkdirSync(join(root, "images"), { recursive: true });
  const bad = [
    { version: 1, rev: 0, imageCounter: 0, images: { "i-001": {} } },
    { version: 1, rev: 0, imageCounter: 0, images: "nope" },
    { version: 1, rev: 0, imageCounter: 0 },
    { version: 1, rev: -1, imageCounter: 0, images: [] },
    { version: 1, rev: 1.5, imageCounter: 0, images: [] },
    { version: 1, rev: 0, imageCounter: -1, images: [] },
    { version: 1, rev: 0, imageCounter: "3", images: [] },
  ];
  for (const doc of bad) {
    writeFileSync(file, JSON.stringify(doc));
    assert.throws(
      () => readImages(root),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(doc)} must be refused`,
    );
    // And a transaction over it must refuse too, rather than overwriting it with a draft
    // derived from a shape that was never valid.
    assert.throws(() => mutateImages(root, () => null, { now: NOW }));
  }
  writeFileSync(file, JSON.stringify([{ imageId: "i-001" }]));
  assert.throws(
    () => readImages(root),
    (e) => e.code === "BAD_FIELD",
  );
});

// What the CLONE actually buys, and the reason the previous test did not constrain it: with
// `draft = current` the rev is computed from a value `fn` has already scribbled on, so a draft
// that touches `rev` (a PATCH staging one, Task 38) would jump the collection's rev to whatever
// it wrote + 1. The next transaction's precondition is then derived from client input.
test("the next rev comes from the value ON DISK, never from what fn wrote on the draft", () => {
  const root = store("ss-coll-clone-");
  const out = mutateImages(
    root,
    (draft) => {
      draft.rev = 99;
      draft.imageCounter = 5;
      return null;
    },
    { now: NOW },
  );
  assert.equal(out.rev, 1, "rev is prior-on-disk + 1, not draft.rev + 1");
  assert.equal(readImages(root).rev, 1);
  assert.equal(readImages(root).imageCounter, 5, "fields fn owns still land");
  assert.equal(mutateImages(root, () => null, { now: NOW }).rev, 2);
});

// C1. ABSENT and UNPARSEABLE are different facts and must not collapse into one value.
//
// `readJson(path, fallback)` swallows ENOENT *and* JSON.parse's SyntaxError and returns the
// fallback for both, so a torn write used to read as a brand-new empty collection. That is the
// worst possible reading of this particular document: the counter resets, ids already in use are
// reissued, and the next putImage overwrites a live image's bytes at the same leaf. Refusing
// loudly is the only safe answer for an AUTHORITATIVE document — library.json may be rebuilt from
// disk, this one may not.
test("an UNPARSEABLE collection is refused, and refusing it burns nothing and writes nothing", () => {
  const root = store("ss-coll-torn-");
  const file = join(root, "images", "images.json");
  mutateImages(
    root,
    (draft) => {
      draft.imageCounter = 2;
      draft.images.push({ imageId: "i-001" }, { imageId: "i-002" });
    },
    { now: NOW },
  );
  const healthy = readFileSync(file, "utf8");

  for (const torn of [
    healthy.slice(0, Math.floor(healthy.length / 2)), // the truncated write
    "", // a zero-length file: the crash that never wrote a byte
    "   ",
    "{",
    "not json at all",
    "null", // parses, but says nothing — must not read as "absent"
    "[]",
    "3",
    '"a string"',
  ]) {
    writeFileSync(file, torn);
    assert.throws(
      () => readImages(root),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(torn.slice(0, 20))} must be REFUSED, never read as an empty collection`,
    );
    // No id may be minted off a document nobody could read, and the refusal must not rewrite it.
    assert.throws(() => mutateImages(root, () => null, { now: NOW }));
    assert.equal(readFileSync(file, "utf8"), torn, "the corrupt file is left exactly as found");
  }

  // The healthy document is still the healthy document, and nothing was reissued.
  writeFileSync(file, healthy);
  const doc = readImages(root);
  assert.equal(doc.imageCounter, 2);
  assert.deepEqual(
    doc.images.map((r) => r.imageId),
    ["i-001", "i-002"],
  );
});

test("a genuinely ABSENT collection still reads as an empty one", () => {
  const root = store("ss-coll-absent-");
  assert.deepEqual(readImages(root), newImages());
  // And after the directory itself is gone, not merely the file.
  rmSync(join(root, "images"), { recursive: true, force: true });
  assert.deepEqual(readImages(root), newImages());
});

// I-A. The READ half of the absent/corrupt discrimination, which the nine corrupt bodies above do
// NOT reach: every one of them fails at the PARSE, so dropping the ENOENT test in the read handler
// — making every read error return an empty collection — passed all 40 tests. That is the
// CATASTROPHIC half of C1 (unreadable-but-present -> empty -> counter 0 -> ids reissued -> bytes
// overwritten), and on Windows it is reachable whenever another process holds the file open.
//
// A directory at images.json is the construction that reaches it: readFileSync fails with EISDIR,
// not ENOENT, and the document is emphatically NOT absent.
test("a present-but-UNREADABLE collection is refused, and is observably distinct from an absent one", () => {
  const root = store("ss-coll-unreadable-");
  const file = join(root, "images", "images.json");

  // The two facts, measured side by side. Absent is a VALUE; unreadable is a THROW.
  assert.deepEqual(readImages(root), newImages(), "absent reads as an empty collection");
  mkdirSync(file, { recursive: true });
  let thrown = null;
  try {
    readImages(root);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "a present-but-unreadable collection must NOT read as an empty one");
  assert.equal(thrown.code, "BAD_FIELD");
  assert.match(thrown.message, /EISDIR|cannot read the image collection/);

  // And the consequence that makes it a Critical: nothing may be minted off it, so no id that is
  // already in use can be handed out a second time.
  assert.throws(
    () => mutateImages(root, (draft) => draft.imageCounter++, { now: NOW }),
    (e) => e.code === "BAD_FIELD",
  );

  // Once the obstruction is gone the collection is absent again, not corrupt — the refusal wrote
  // nothing and left no residue of its own.
  rmSync(file, { recursive: true, force: true });
  assert.deepEqual(readImages(root), newImages());
});
