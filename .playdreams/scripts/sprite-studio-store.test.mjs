import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { importImageFile, runStoreCli } from "./sprite-studio-store.mjs";
import { initStore, readCharacter, readLibrary } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";
const IGNORED = { exec: () => ({ status: 0 }) };

function repo(prefix) {
  const r = makeTempDir(prefix);
  mkdirSync(join(r, STORE_REL), { recursive: true });
  return r;
}

function solidPng(w, h) {
  const data = Buffer.alloc(w * h * 4, 200);
  return encodePng({ width: w, height: h, data });
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function rawChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  // decodePng does not verify CRCs (it's a capture-gate codec, not archival), so any 4 bytes
  // here are accepted.
  out.writeUInt32BE(0, 8 + data.length);
  return out;
}

// A well-formed IHDR claiming huge dimensions, followed by a tiny IDAT that is NOT a valid
// zlib stream. A real decode attempt on this file throws (zlib inflate failure); the only way
// importImageFile can report IMAGE_TOO_LARGE for this file is by reading width/height out
// of the header BEFORE attempting that decode.
function fakePngWithClaimedDims(width, height) {
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type: RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const garbageIdat = rawChunk("IDAT", Buffer.from([1, 2, 3, 4, 5]));
  return Buffer.concat([
    PNG_SIGNATURE,
    rawChunk("IHDR", ihdrData),
    garbageIdat,
    rawChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("the CLI creates a character and prints one JSON object", () => {
  const root = repo("ss-cli-new-");
  const out = runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  assert.equal(out.ok, true);
  assert.equal(out.character.id, "goblin");
  assert.equal(readCharacter(join(root, STORE_REL), "goblin").rev, 1);
});

test("the CLI reports a StoreError as a coded failure, not a stack trace", () => {
  const root = repo("ss-cli-err-");
  const out = runStoreCli(["new", "--id", "Goblin", "--name", "G", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "BAD_ID");
  assert.equal(runStoreCli(["frobnicate"], { repoRoot: root, store: IGNORED }).code, "USAGE");
});

test("set-reference imports an absolute path, re-encodes it, and stores no path", () => {
  const root = repo("ss-cli-import-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const external = join(root, "outside.png");
  writeFileSync(external, solidPng(12, 10));
  const out = runStoreCli(
    ["set-reference", "--id", "goblin", "--image", external, "--label", "front, neutral"],
    { repoRoot: root, now: NOW, store: IGNORED },
  );
  assert.equal(out.ok, true);
  assert.equal(out.imageId, "i-001");
  assert.equal(out.bound, "goblin");
  const entry = readImage(store, out.imageId);
  assert.equal(entry.source, "uploaded");
  assert.equal(entry.w, 12);
  assert.equal(entry.h, 10);
  assert.equal(entry.generation, null);
  const doc = readCharacter(store, "goblin");
  assert.equal(doc.identity.references[0].imageId, "i-001");
  const both = JSON.stringify([entry, doc]);
  assert.equal(both.includes("outside.png"), false, "no absolute path is stored");
});

test("importImageFile refuses an over-large image before it enters the store", () => {
  const root = repo("ss-import-cap-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const big = join(root, "big.png");
  writeFileSync(big, solidPng(40, 40));
  assert.throws(
    () =>
      importImageFile(store, {
        characterId: "goblin",
        imagePath: big,
        label: "x",
        maxPixels: 100,
        now: NOW,
      }),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(readCharacter(store, "goblin").identity.references.length, 0);
});

test("set-primary-reference and list-references round-trip through the CLI", () => {
  const root = repo("ss-cli-primary-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const a = join(root, "a.png");
  const b = join(root, "b.png");
  writeFileSync(a, solidPng(8, 8));
  writeFileSync(b, solidPng(9, 9));
  runStoreCli(["set-reference", "--id", "goblin", "--image", a, "--label", "a"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  runStoreCli(["set-reference", "--id", "goblin", "--image", b, "--label", "b"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const out = runStoreCli(["set-primary-reference", "--id", "goblin", "--image", "i-002"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  assert.equal(out.referenceImageId, "i-002");
  assert.deepEqual(out.invalidated, [
    "clean",
    "matteReview",
    "selection",
    "normalized",
    "sheet",
    "exports",
  ]);
  assert.equal(
    runStoreCli(["list-references", "--id", "goblin"], { repoRoot: root, store: IGNORED })
      .references.length,
    2,
  );
});

test("an unexpected (non-StoreError) failure still comes back coded, never as a thrown stack trace", () => {
  const root = repo("ss-cli-internal-");
  // `now` is not callable: createCharacter's `now()` call throws a plain TypeError, not a
  // StoreError — this is the failure mode the CLI must still turn into a coded payload rather
  // than propagate as an uncaught exception to whatever process called runStoreCli in-process.
  const out = runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: 123,
    store: IGNORED,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "INTERNAL");
  assert.equal(typeof out.error, "string");
});

test("add-action and list-actions round-trip through the CLI", () => {
  const root = repo("ss-cli-actions-");
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const added = runStoreCli(
    ["add-action", "--id", "goblin", "--action", "idle", "--preset", "idle", "--kind", "loop"],
    { repoRoot: root, now: NOW, store: IGNORED },
  );
  assert.equal(added.ok, true);
  assert.equal(added.action.id, "idle");
  const listed = runStoreCli(["list-actions", "--id", "goblin"], {
    repoRoot: root,
    store: IGNORED,
  });
  assert.equal(listed.actions.length, 1);
  assert.equal(listed.actions[0].stage, "draft");
});

test("importImageFile rejects a header-declared oversized image before a full decode", () => {
  const root = repo("ss-import-header-cap-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const fake = join(root, "huge.png");
  writeFileSync(fake, fakePngWithClaimedDims(50000, 50000));
  assert.throws(
    () =>
      importImageFile(store, {
        characterId: "goblin",
        imagePath: fake,
        label: "x",
        maxPixels: 100,
        now: NOW,
      }),
    (e) => {
      // BAD_IMAGE would mean the implementation tried to decode the (invalid) IDAT first and
      // only then would have checked dimensions; IMAGE_TOO_LARGE proves the header was read
      // and rejected before that expensive/failing decode was ever attempted.
      assert.equal(e.code, "IMAGE_TOO_LARGE");
      return true;
    },
  );
  assert.equal(readCharacter(store, "goblin").identity.references.length, 0);
});

test("a legitimate in-cap image imports after the header pre-check, unbound with no subject", () => {
  const root = repo("ss-import-header-ok-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  const ok = join(root, "ok.png");
  writeFileSync(ok, solidPng(16, 16));
  const out = importImageFile(store, { imagePath: ok, label: "x", now: NOW });
  assert.equal(out.image.w, 16);
  assert.equal(out.image.h, 16);
  assert.equal(out.bound, null);
  assert.equal(readImage(store, out.imageId).slug, "x");
  assert.equal(readCharacter(store, "goblin").identity.references.length, 0);
});

test("reindex rebuilds the library index from disk after library.json is corrupted", () => {
  const root = repo("ss-cli-reindex-");
  const store = join(root, STORE_REL);
  initStore(store, IGNORED);
  runStoreCli(["new", "--id", "goblin", "--name", "Goblin", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  runStoreCli(["new", "--id", "orc", "--name", "Orc", "--kind", "character"], {
    repoRoot: root,
    now: NOW,
    store: IGNORED,
  });
  // Corrupt the index directly, simulating loss/corruption independent of the sprite sets
  // themselves — the index is derived, never authoritative.
  writeFileSync(paths(store).library, "not json");
  const out = runStoreCli(["reindex"], { repoRoot: root, store: IGNORED });
  assert.equal(out.ok, true);
  assert.deepEqual(out.library.entries.map((e) => e.id).sort(), ["goblin", "orc"]);
  // And it actually landed on disk, not just in the returned payload.
  assert.deepEqual(
    readLibrary(store)
      .entries.map((e) => e.id)
      .sort(),
    ["goblin", "orc"],
  );
});
