import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeRepo } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import { FIXTURE_NOW, writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { approveClean, matteReviewOf } from "./sprite-studio-matte.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { recleanTake, validateMaxdim } from "./sprite-studio-reclean.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

const NOW = FIXTURE_NOW;
const BG = { r: 12, g: 34, b: 200 };
const KEY = { ...BG, tolerance: 5 };

// A solid-blue-ground take (clean starts as a raw copy at the source size), approved so a re-clean
// has a matte to invalidate. Source is 32px, so any maxdim >= 32 clamps to 32 (never upscales).
function approvedSolidTake(prefix, size = 32) {
  const { root } = makeRepo(prefix);
  const frames = writeFrameFolder(makeTempDir("ss-mx-src-"), 4, {
    size,
    ground: [BG.r, BG.g, BG.b, 255],
  });
  importClip(root, {
    characterId: "hero",
    actionId: "walk",
    frames,
    options: { fps: 24 },
    now: NOW,
  });
  const { rev } = approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    ifMatchRev: readCharacter(root, "hero").rev,
    now: NOW,
  });
  return { root, rev };
}

const rev = (root) => readCharacter(root, "hero").rev;
const action = (root) => findAction(readCharacter(root, "hero"), "walk");
const reclean = (root, key, extra) =>
  recleanTake(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    key,
    ifMatchRev: rev(root),
    now: NOW,
    ...extra,
  });
function cleanDims(root, index = 1) {
  const dir = paths(root).frameSetDir("hero", "walk", "t-001", "clean");
  const png = decodePng(readFileSync(join(dir, frameLeaf(index))));
  return { width: png.width, height: png.height };
}
const reapprove = (root) =>
  approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    ifMatchRev: rev(root),
    now: NOW,
  });

test("validateMaxdim: undefined passes through; out-of-bounds or non-integer is BAD_FIELD", () => {
  assert.equal(validateMaxdim(undefined), undefined);
  assert.equal(validateMaxdim(120), 120);
  assert.equal(validateMaxdim(16), 16);
  assert.equal(validateMaxdim(1024), 1024);
  for (const bad of [15, 1025, 0, -1, 16.5, "16", null, Number.NaN])
    assert.throws(
      () => validateMaxdim(bad),
      (e) => e instanceof StoreError && e.code === "BAD_FIELD",
    );
});

test("a chosen maxdim sets the clean frames' longest side; a different maxdim is a new recipe hash", () => {
  const { root } = approvedSolidTake("ss-mx-set-");
  const a = reclean(root, KEY, { maxdim: 260 });
  assert.deepEqual(cleanDims(root), { width: 32, height: 32 }, "260 on a 32px source stays 32");
  reapprove(root); // re-approve the keyed clean so the next re-clean has a matte to void
  const b = reclean(root, KEY, { maxdim: 16 }); // same key, only maxdim differs
  assert.deepEqual(cleanDims(root), { width: 16, height: 16 }, "maxdim 16 produces 16px frames");
  assert.notEqual(
    b.recipeHash,
    a.recipeHash,
    "a different maxdim is a different clean-recipe hash",
  );
  assert.equal(
    matteReviewOf(action(root)),
    null,
    "the maxdim change alone voided the matte approval",
  );
});

test("maxdim never upscales past the source — a large maxdim clamps to the raw size", () => {
  const { root } = approvedSolidTake("ss-mx-clamp-", 32);
  reclean(root, KEY, { maxdim: 1024 });
  assert.deepEqual(cleanDims(root), { width: 32, height: 32 }, "not upscaled to 1024");
});

test("an out-of-bounds maxdim is refused before the lock and rewrites nothing", () => {
  const { root } = approvedSolidTake("ss-mx-bad-");
  const before = action(root).artifacts.clean.recipeHash;
  assert.throws(
    () => reclean(root, KEY, { maxdim: 4000 }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.ok(matteReviewOf(action(root)), "the matte approval survives a refused re-clean");
  assert.equal(
    action(root).artifacts.clean.recipeHash,
    before,
    "the clean recipe hash did not move",
  );
});

test("the DEFAULT (no maxdim) re-clean equals an explicit maxdim:260 — threading did not shift it", () => {
  const a = approvedSolidTake("ss-mx-def-a-");
  const oa = reclean(a.root, KEY); // no maxdim
  const b = approvedSolidTake("ss-mx-def-b-");
  const ob = reclean(b.root, KEY, { maxdim: 260 });
  assert.equal(oa.recipeHash, ob.recipeHash, "implicit default and explicit 260 hash identically");
  const leaf = (root) =>
    join(paths(root).frameSetDir("hero", "walk", "t-001", "clean"), frameLeaf(1));
  assert.deepEqual(
    readFileSync(leaf(a.root)),
    readFileSync(leaf(b.root)),
    "the default clean frames are byte-identical",
  );
});
