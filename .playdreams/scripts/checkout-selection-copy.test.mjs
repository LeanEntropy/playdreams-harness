// Per-checkout selection state (plan 2026-11-18 §9.6, Task 13): a checkout's first mutation copies
// main's state and leaves main's document untouched.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { A_ID, checkout, setup } from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { stateFile } from "./sprite-studio-checkout-state.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

test("a checkout's first mutation copies main's state", () => {
  const { root } = setup("co-sel-copy-");
  const A = checkout(A_ID);
  const main = readCharacter(root, "hero");
  saveSelection(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-002",
    frames: [1, 2],
    fps: 6,
    pingpong: true,
    ifMatchRev: main.rev,
    now: NOW,
  });
  const doc = readCharacter(root, "hero");
  const mainSel = JSON.parse(readFileSync(paths(root).selectionFile("hero", "walk"), "utf8"));
  assert.equal(existsSync(stateFile(root, "hero", "walk", A_ID)), false);
  approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-002",
    ifMatchRev: doc.rev,
    now: NOW,
    target: A,
  });
  const file = JSON.parse(readFileSync(stateFile(root, "hero", "walk", A_ID), "utf8"));
  const action = doc.actions[0];
  assert.equal(file.rev, doc.rev + 1);
  assert.equal(file.selectedTake, action.selectedTake);
  assert.deepEqual(file.artifacts.clean, action.artifacts.clean);
  assert.deepEqual(file.artifacts.selection, action.artifacts.selection);
  assert.deepEqual(file.selection, mainSel);
  assert.equal(file.artifacts.matteReview.takeId, "t-002");
  assert.deepEqual(readCharacter(root, "hero"), doc, "main's document is untouched");
});
