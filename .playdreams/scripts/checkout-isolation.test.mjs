// Per-checkout isolation, Task 13 follow-up (plan 2026-11-18 §9.6): a linked checkout's reclean
// writes its own content-addressed clean set and leaves the shared set, main and A's sheet alone.
// Split by per-file runtime: imports and media in checkout-isolation-import.test.mjs, vanished
// checkouts in checkout-isolation-vanish.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import {
  A_ID,
  B_ID,
  checkout,
  ids,
  ifMatch,
  reclean,
  setup,
  steps,
  tree,
} from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { sheetFiles, stateFor } from "./sprite-studio-checkout-state.mjs";
import { cleanSetDir } from "./sprite-studio-clean-sets.mjs";
import { parseMediaUrl, resolveMedia } from "./sprite-studio-media-resolve.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { approveTake, takeFrames } from "./sprite-studio-takes.mjs";

test("B recleans take T: A's next sheet build is byte-identical, the shared set untouched", () => {
  const { root } = setup("co-iso-reclean-");
  const [A, B] = [checkout(A_ID), checkout(B_ID)];
  for (const s of steps(root, A, "walk", "t-001", [1, 2, 3])) s();
  const aSheet = readFileSync(sheetFiles(root, "hero", "walk", A_ID).image);
  const take = paths(root).takeDir("hero", "walk", "t-001");
  const shared = {
    clean: tree(join(take, "clean")),
    record: readFileSync(join(take, "take.json")),
  };
  const mainDoc = readFileSync(paths(root).spriteSet("hero"));

  approveTake(root, "hero", "walk", "t-001", {
    ifMatchRev: ifMatch(root, "walk", B),
    now: NOW,
    target: B,
  });
  const out = reclean(root, B);
  const bClean = stateFor(readCharacter(root, "hero"), "walk", B_ID, root).artifacts.clean;
  assert.deepEqual(bClean, {
    takeId: "t-001",
    recipeHash: out.recipeHash,
    frameCount: out.cleanCount,
    set: out.recipeHash,
  });
  assert.ok(
    Object.keys(tree(cleanSetDir(root, "hero", "walk", "t-001", out.recipeHash))).length > 0,
  );
  assert.deepEqual(tree(join(take, "clean")), shared.clean, "the shared clean set is untouched");
  assert.deepEqual(readFileSync(join(take, "take.json")), shared.record, "the take record too");
  assert.deepEqual(readFileSync(paths(root).spriteSet("hero")), mainDoc, "main never moved");

  buildSheet(root, { ...ids, ifMatchRev: ifMatch(root, "walk", A), now: NOW, target: A });
  assert.deepEqual(readFileSync(sheetFiles(root, "hero", "walk", A_ID).image), aSheet);

  // B's own chain builds from B's set: different pixels from A's sheet.
  for (const s of steps(root, B, "walk", "t-001", [1, 2, 3]).slice(1)) s();
  assert.notDeepEqual(readFileSync(sheetFiles(root, "hero", "walk", B_ID).image), aSheet);
  // B's frame urls serve B's set; A's serve the shared clean/.
  const urlOf = (id) => takeFrames(root, { ...ids, takeId: "t-001", checkoutId: id }).frames[0].url;
  const pathOf = (id) => resolveMedia(root, parseMediaUrl(urlOf(id))).path;
  assert.match(pathOf(B_ID), new RegExp(`cleans[\\\\/]${out.recipeHash}`));
  assert.equal(pathOf(A_ID), join(take, "clean", basename(pathOf(A_ID))));
  // A second checkout reaching the same recipe reuses the placed set as is.
  const C = checkout("w-cccccccccccc");
  approveTake(root, "hero", "walk", "t-001", {
    ifMatchRev: ifMatch(root, "walk", C),
    now: NOW,
    target: C,
  });
  const set = tree(cleanSetDir(root, "hero", "walk", "t-001", out.recipeHash));
  assert.equal(reclean(root, C).recipeHash, out.recipeHash);
  assert.deepEqual(tree(cleanSetDir(root, "hero", "walk", "t-001", out.recipeHash)), set);
});
