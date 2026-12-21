// Per-checkout isolation, Task 13 follow-up (plan 2026-11-18 §9.6): an import made for a checkout
// auto-selects there, never in main; a worktree tab's sheet image is that checkout's.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  A_ID,
  B_ID,
  checkout,
  ids,
  ifMatch,
  setup,
  steps,
} from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { sheetFiles, stateFor } from "./sprite-studio-checkout-state.mjs";
import { writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { parseMediaUrl, resolveMedia } from "./sprite-studio-media-resolve.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { recordClean } from "./sprite-studio-takes.mjs";

test("an import for B auto-selects the new take in B only; main keeps its selection", () => {
  const { root } = setup("co-iso-import-");
  const B = checkout(B_ID);
  const before = readCharacter(root, "hero").actions[0];
  const frames = writeFrameFolder(makeTempDir("co-iso-frames-"), 5, { size: 20 });
  const got = importClip(root, { ...ids, frames, options: { fps: 24 }, now: NOW, target: B });
  const main = readCharacter(root, "hero").actions[0];
  assert.equal(main.selectedTake, before.selectedTake);
  assert.deepEqual(main.artifacts.clean, before.artifacts.clean);
  const b = stateFor(readCharacter(root, "hero"), "walk", B_ID, root);
  assert.equal(b.selectedTake, got.takeId);
  assert.equal(b.artifacts.clean.takeId, got.takeId);
  // recordClean with no target is today's main auto-select.
  const clean = readCharacter(root, "hero").actions[0].artifacts.clean;
  recordClean(root, "hero", "walk", got.takeId, {
    ...clean,
    ifMatchRev: readCharacter(root, "hero").rev,
    now: NOW,
  });
  assert.equal(readCharacter(root, "hero").actions[0].selectedTake, got.takeId);
});

test("a worktree tab's sheet image is that checkout's sheet, main's url unchanged", () => {
  const { root } = setup("co-iso-media-");
  const A = checkout(A_ID);
  for (const s of steps(root, A, "walk", "t-001", [1, 2])) s();
  const out = buildSheet(root, {
    ...ids,
    ifMatchRev: ifMatch(root, "walk", A),
    now: NOW,
    target: A,
  });
  assert.match(out.imageUrl, new RegExp(`/hero/sheet/${A_ID}/walk\\.png\\?v=`));
  const got = resolveMedia(root, parseMediaUrl(out.imageUrl));
  assert.equal(got.path, sheetFiles(root, "hero", "walk", A_ID).image);
  assert.deepEqual(parseMediaUrl("/media/art-studio/hero/sheet/walk.png"), {
    kind: "sheet",
    characterId: "hero",
    actionId: "walk",
  });
  assert.equal(parseMediaUrl("/media/art-studio/hero/sheet/w-main/walk.png"), null);
  assert.throws(() => resolveMedia(root, parseMediaUrl("/media/art-studio/hero/sheet/walk.png")));
});
