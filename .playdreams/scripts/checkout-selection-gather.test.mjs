// Per-checkout selection state (plan 2026-11-18 §9.6, Task 13): an export into a checkout gathers
// only that checkout's actions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  A_ID,
  B_ID,
  checkout,
  exported,
  exportInto,
  setup,
  steps,
} from "./lib/checkout-selection-fixture.mjs";
import { sheetFiles, stateFile } from "./sprite-studio-checkout-state.mjs";

test("an export into A that gathers other actions uses A's state only", () => {
  const { root } = setup("co-sel-gather-", ["walk", "run"]);
  const [A, B] = [checkout(A_ID), checkout(B_ID)];
  for (const s of steps(root, B, "run", "t-002", [1, 2])) s();
  for (const s of steps(root, A, "walk", "t-001", [1, 2, 3])) s();
  let out = exportInto(root, A);
  assert.deepEqual(
    out.files,
    ["art/sprites/hero/walk.png", "art/sprites/hero/hero.tres"],
    "B's run sheet is not A's",
  );
  for (const s of steps(root, A, "run", "t-001", [3, 4, 5])) s();
  out = exportInto(root, A);
  assert.deepEqual(
    readFileSync(exported(A, "run.png")),
    readFileSync(sheetFiles(root, "hero", "run", A_ID).image),
  );
  assert.notDeepEqual(
    readFileSync(exported(A, "run.png")),
    readFileSync(sheetFiles(root, "hero", "run", B_ID).image),
  );
  const mine = JSON.parse(readFileSync(stateFile(root, "hero", "run", A_ID), "utf8"));
  assert.equal(
    mine.artifacts.exports.godot.dependsOn,
    JSON.parse(readFileSync(sheetFiles(root, "hero", "run", A_ID).meta, "utf8")).fingerprint,
  );
});
