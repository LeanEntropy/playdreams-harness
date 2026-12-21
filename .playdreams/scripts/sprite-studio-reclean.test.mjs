import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeFrameAt } from "./jen-video-to-frames.mjs";
import { makeRepo } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import { FIXTURE_NOW, writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { approveClean, matteReviewOf } from "./sprite-studio-matte.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { containedDecode, recleanTake, validateKey } from "./sprite-studio-reclean.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

const NOW = FIXTURE_NOW;
const BG = { r: 12, g: 34, b: 200 };

// A take imported from frames on a SOLID blue ground, with its clean frames approved. Because a
// frames import copies raw straight to clean (no key runs), the clean set starts with the opaque
// blue background — exactly the state a re-clean has to fix.
function approvedSolidTake(prefix) {
  const { root } = makeRepo(prefix);
  const frames = writeFrameFolder(makeTempDir("ss-reclean-src-"), 4, {
    size: 32,
    ground: [BG.r, BG.g, BG.b, 255],
  });
  importClip(root, {
    characterId: "hero",
    actionId: "walk",
    frames,
    options: { fps: 24 },
    now: NOW,
  });
  const rev0 = readCharacter(root, "hero").rev;
  const { rev } = approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    ifMatchRev: rev0,
    now: NOW,
  });
  const cleanBefore = findAction(readCharacter(root, "hero"), "walk").artifacts.clean.recipeHash;
  return { root, rev, cleanBefore };
}

function alphaOf(root, index, x, y) {
  const dir = paths(root).frameSetDir("hero", "walk", "t-001", "clean");
  const png = decodePng(readFileSync(join(dir, frameLeaf(index))));
  return png.data[(y * png.width + x) * 4 + 3];
}

const reclean = (root, rev, key) =>
  recleanTake(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    key,
    ifMatchRev: rev,
    now: NOW,
  });

test("recleanTake writes a new clean set, moves the recipe hash, and voids the matte approval", () => {
  const { root, rev, cleanBefore } = approvedSolidTake("ss-reclean-ok-");
  assert.ok(matteReviewOf(findAction(readCharacter(root, "hero"), "walk")), "approved before");
  assert.equal(alphaOf(root, 1, 0, 0), 255, "the solid background starts opaque in the clean set");

  const out = reclean(root, rev, { ...BG, tolerance: 5 });
  assert.notEqual(out.recipeHash, cleanBefore, "the clean recipe hash moved");
  assert.equal(out.cleanCount, 4);
  const action = findAction(readCharacter(root, "hero"), "walk");
  assert.equal(action.artifacts.clean.recipeHash, out.recipeHash);
  assert.equal(matteReviewOf(action), null, "the prior matte approval is invalidated");
  assert.equal(alphaOf(root, 1, 0, 0), 0, "the solid background is now transparent");
  assert.equal(alphaOf(root, 1, 10, 12), 255, "the subject survives the re-clean");
});

test("recleanTake refuses a stale If-Match and rewrites nothing", () => {
  const { root, rev } = approvedSolidTake("ss-reclean-stale-");
  assert.throws(
    () => reclean(root, rev + 99, { ...BG, tolerance: 5 }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.ok(matteReviewOf(findAction(readCharacter(root, "hero"), "walk")), "still approved");
  assert.equal(alphaOf(root, 1, 0, 0), 255, "the clean set was not rewritten");
});

test("recleanTake requires an If-Match precondition", () => {
  const { root } = approvedSolidTake("ss-reclean-nomatch-");
  assert.throws(
    () =>
      recleanTake(root, {
        characterId: "hero",
        actionId: "walk",
        takeId: "t-001",
        key: { ...BG, tolerance: 5 },
        now: NOW,
      }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("recleanTake validates the key at the boundary as BAD_FIELD", () => {
  const { root, rev } = approvedSolidTake("ss-reclean-key-");
  const bad = (key) =>
    assert.throws(
      () => reclean(root, rev, key),
      (e) => e.code === "BAD_FIELD",
    );
  bad({ r: 300, g: 0, b: 0, tolerance: 5 });
  bad({ r: 12, g: 34, b: 200, tolerance: 150 });
  bad({ r: 12.5, g: 34, b: 200, tolerance: 5 });
  bad({ r: 12, g: 34, b: 200 }); // tolerance missing
  bad(null);
});

test("an absent take and a missing raw set are distinct facts", () => {
  const { root, rev } = approvedSolidTake("ss-reclean-distinct-");
  assert.throws(
    () =>
      recleanTake(root, {
        characterId: "hero",
        actionId: "walk",
        takeId: "t-009",
        key: { ...BG, tolerance: 5 },
        ifMatchRev: rev,
        now: NOW,
      }),
    (e) => e.code === "NOT_FOUND",
  );
  rmSync(paths(root).frameSetDir("hero", "walk", "t-001", "raw"), { recursive: true, force: true });
  assert.throws(
    () => reclean(root, rev, { ...BG, tolerance: 5 }),
    (e) => e.code === "NO_RAW_FRAMES",
  );
});

test("validateKey returns the normalized channels for a good key", () => {
  assert.deepEqual(validateKey({ r: 12, g: 34, b: 200, tolerance: 5 }), {
    r: 12,
    g: 34,
    b: 200,
    tolerance: 5,
  });
});

test("a take with no record is surfaced as NO_TAKE_RECORD, not proceeded as success", () => {
  const { root, rev } = approvedSolidTake("ss-reclean-norecord-");
  rmSync(paths(root).takeRecord("hero", "walk", "t-001"), { force: true });
  assert.throws(
    () => reclean(root, rev, { ...BG, tolerance: 5 }),
    (e) => e.code === "NO_TAKE_RECORD",
  );
});

test("a corrupt middle raw frame fails BAD_RAW and preserves the prior clean set and recipe", () => {
  const { root, rev, cleanBefore } = approvedSolidTake("ss-reclean-corrupt-");
  const rawDir = paths(root).frameSetDir("hero", "walk", "t-001", "raw");
  writeFileSync(join(rawDir, frameLeaf(2)), Buffer.from("not a valid png"));
  assert.throws(
    () => reclean(root, rev, { ...BG, tolerance: 5 }),
    (e) => e.code === "BAD_RAW",
  );
  const action = findAction(readCharacter(root, "hero"), "walk");
  assert.equal(action.artifacts.clean.recipeHash, cleanBefore, "the recipe hash did not move");
  assert.ok(matteReviewOf(action), "the matte approval survives a failed re-clean");
  assert.equal(alphaOf(root, 1, 0, 0), 255, "the prior clean frame is intact (still opaque)");
});

test("a clean-write failure is CLEAN_WRITE_FAILED — distinct from raw corruption — and keeps the old clean", () => {
  const { root, rev, cleanBefore } = approvedSolidTake("ss-reclean-write-");
  const args = (deps) => ({
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    key: { ...BG, tolerance: 5 },
    ifMatchRev: rev,
    now: NOW,
    deps,
  });
  // A write/encode/swap fault surfaces as CLEAN_WRITE_FAILED, never BAD_RAW.
  assert.throws(
    () =>
      recleanTake(
        root,
        args({
          clean: () => {
            throw new Error("disk full");
          },
        }),
      ),
    (e) => e.code === "CLEAN_WRITE_FAILED",
  );
  // A decode fault raised as BAD_RAW is passed through, not relabelled.
  assert.throws(
    () =>
      recleanTake(
        root,
        args({
          clean: () => {
            throw new StoreError("BAD_RAW", "boom");
          },
        }),
      ),
    (e) => e.code === "BAD_RAW",
  );
  const action = findAction(readCharacter(root, "hero"), "walk");
  assert.equal(
    action.artifacts.clean.recipeHash,
    cleanBefore,
    "old recipe intact after a write fault",
  );
  assert.ok(matteReviewOf(action), "matte approval intact after a write fault");
  assert.equal(alphaOf(root, 1, 0, 0), 255, "the old clean frame is intact");
});

test("containedDecode splits a read failure (RAW_READ_FAILED) from a decode failure (BAD_RAW)", () => {
  const { root } = approvedSolidTake("ss-reclean-split-");
  const rawDir = paths(root).frameSetDir("hero", "walk", "t-001", "raw");
  const dec = containedDecode(root, "t-001");
  // A contained path that does not exist → a READ failure, never a decode failure.
  assert.throws(
    () => dec(join(rawDir, frameLeaf(99))),
    (e) => e.code === "RAW_READ_FAILED",
  );
  // Readable bytes that are not a PNG → a DECODE failure.
  const bad = join(rawDir, "corrupt.png");
  writeFileSync(bad, Buffer.from("not a valid png"));
  assert.throws(
    () => dec(bad),
    (e) => e.code === "BAD_RAW",
  );
  // A path resolving outside the store → containment, before any read.
  assert.throws(
    () => dec(join(root, "..", "x.png")),
    (e) => e.code === "PATH_ESCAPE",
  );
});

test("writeFrameAt refuses a clean destination that resolves outside the store — nothing written", () => {
  const { root } = makeRepo("ss-reclean-wescape-");
  const inside = join(root, "stage");
  const outside = join(root, "..", "escaped-clean");
  mkdirSync(outside, { recursive: true });
  try {
    // A junction on Windows, a plain symlink elsewhere — neither needs elevation.
    symlinkSync(outside, inside, "junction");
  } catch (e) {
    assert.ok(["EPERM", "EACCES", "ENOSYS"].includes(e.code), `unexpected: ${e.code}`);
    return;
  }
  const frame = { width: 2, height: 2, data: Buffer.alloc(16, 255) };
  assert.throws(
    () => writeFrameAt(inside, 0, frame, (p) => assertContained(root, p)),
    (e) => e.code === "PATH_ESCAPE",
  );
  assert.equal(existsSync(join(outside, frameLeaf(1))), false, "no frame landed outside the store");
});

const SOFT = {
  mode: "soft",
  distanceInner: 0.05,
  distanceOuter: 0.3,
  despill: true,
  componentPolicy: "all",
  minComponentPx: 0,
};
const recleanSoft = (root, rev, matte = SOFT) =>
  recleanTake(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    key: { ...BG, tolerance: 5 },
    matte,
    ifMatchRev: rev,
    now: NOW,
  });

test("a SOFT-matte re-clean keys the ground, keeps the subject, moves the recipe hash beyond a key-only re-clean, and voids the approval (§5.10)", () => {
  // Same fixture, two roots: a key-only re-clean vs. a soft-matte re-clean must hash differently —
  // proof the matte joined the clean recipe (so a matte change stales approval/selection/sheet).
  const keyOnly = approvedSolidTake("ss-soft-keyonly-");
  const hashKeyOnly = reclean(keyOnly.root, keyOnly.rev, { ...BG, tolerance: 5 }).recipeHash;

  const { root, rev, cleanBefore } = approvedSolidTake("ss-soft-");
  assert.ok(matteReviewOf(findAction(readCharacter(root, "hero"), "walk")), "approved before");
  const out = recleanSoft(root, rev);
  assert.notEqual(out.recipeHash, cleanBefore, "the soft re-clean moved the hash off the original");
  assert.notEqual(
    out.recipeHash,
    hashKeyOnly,
    "a soft matte hashes differently from a key-only re-clean",
  );
  assert.equal(out.cleanCount, 4);
  const action = findAction(readCharacter(root, "hero"), "walk");
  assert.equal(matteReviewOf(action), null, "the prior approval is voided by the moved hash");
  assert.equal(alphaOf(root, 1, 0, 0), 0, "the solid ground is keyed to transparent");
  assert.equal(alphaOf(root, 1, 10, 12), 255, "the subject survives");
});

test("recleanTake validates the soft matte at the boundary as BAD_FIELD and writes nothing", () => {
  const { root, rev, cleanBefore } = approvedSolidTake("ss-soft-bad-");
  const bad = (matte) =>
    assert.throws(
      () => recleanSoft(root, rev, matte),
      (e) => e.code === "BAD_FIELD",
    );
  bad({ ...SOFT, mode: "hard" }); // only soft is a re-clean matte mode
  bad({ ...SOFT, distanceInner: 0.4, distanceOuter: 0.3 }); // outer must exceed inner
  bad({ ...SOFT, distanceOuter: 1.5 }); // out of [0,1]
  bad({ ...SOFT, despill: "yes" });
  bad({ ...SOFT, componentPolicy: "biggest" });
  bad({ ...SOFT, minComponentPx: -1 });
  assert.equal(
    findAction(readCharacter(root, "hero"), "walk").artifacts.clean.recipeHash,
    cleanBefore,
    "a bad matte writes nothing",
  );
  assert.ok(matteReviewOf(findAction(readCharacter(root, "hero"), "walk")), "approval intact");
});

test("approveClean records each of the three verdicts and matteReviewOf is recipe-hash-bound (§5.10)", () => {
  for (const verdict of ["keyed-accepted", "keyed-adjusted", "opaque"]) {
    const { root, rev } = approvedSolidTake(`ss-verdict-${verdict}-`);
    const r = approveClean(root, {
      characterId: "hero",
      actionId: "walk",
      takeId: "t-001",
      verdict,
      ifMatchRev: rev,
      now: NOW,
    });
    const action = findAction(readCharacter(root, "hero"), "walk");
    assert.equal(action.artifacts.matteReview.verdict, verdict, `${verdict} recorded`);
    assert.ok(matteReviewOf(action), `${verdict} passes the sheet gate (matteReviewOf)`);
    // Recipe-hash-bound: a re-clean moves clean.recipeHash, so the verdict — of any kind — is voided.
    reclean(root, r.rev, { ...BG, tolerance: 5 });
    assert.equal(
      matteReviewOf(findAction(readCharacter(root, "hero"), "walk")),
      null,
      `${verdict} is voided once the clean recipe hash moves`,
    );
  }
});

test("approveClean rejects an unknown verdict and records no re-inclusion field", () => {
  const { root, rev } = approvedSolidTake("ss-verdict-adj-");
  const r = approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    verdict: "keyed-adjusted",
    ifMatchRev: rev,
    now: NOW,
  });
  const review = findAction(readCharacter(root, "hero"), "walk").artifacts.matteReview;
  assert.equal(review.verdict, "keyed-adjusted");
  assert.equal("includedComponents" in review, false, "no lying re-inclusion record remains");
  assert.throws(
    () =>
      approveClean(root, {
        characterId: "hero",
        actionId: "walk",
        takeId: "t-001",
        verdict: "definitely-not-a-verdict",
        ifMatchRev: r.rev,
        now: NOW,
      }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("minPersistenceFrames does NOT enter the clean recipe hash (deferred temporal keep, zero clean effect)", () => {
  // Two soft re-cleans identical but for a minPersistenceFrames field must hash the SAME — it is not a
  // clean-output param, so it must never void a prior approval for no pixel difference (review M2).
  const a = approvedSolidTake("ss-mpf-a-");
  const withField = recleanSoft(a.root, a.rev, { ...SOFT, minPersistenceFrames: 99 });
  const b = approvedSolidTake("ss-mpf-b-");
  const without = recleanSoft(b.root, b.rev, { ...SOFT });
  assert.equal(withField.recipeHash, without.recipeHash, "minPersistenceFrames is not hashed");
});

test("a raw frame that resolves outside the store is rejected as PATH_ESCAPE", () => {
  const { root, rev } = approvedSolidTake("ss-reclean-escape-");
  const rawDir = paths(root).frameSetDir("hero", "walk", "t-001", "raw");
  const outside = join(root, "..", "escaped-raw");
  renameSync(rawDir, outside);
  try {
    // A junction on Windows, a plain symlink elsewhere — neither needs elevation.
    symlinkSync(outside, rawDir, "junction");
  } catch (e) {
    // If the box forbids links entirely there is nothing to prove here; do not fake a pass.
    assert.ok(["EPERM", "EACCES", "ENOSYS"].includes(e.code), `unexpected: ${e.code}`);
    return;
  }
  assert.throws(
    () => reclean(root, rev, { ...BG, tolerance: 5 }),
    (e) => e.code === "PATH_ESCAPE",
  );
});
