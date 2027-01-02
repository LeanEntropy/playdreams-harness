// Per-checkout isolation, Task 13 follow-up (plan 2026-11-18 §9.6): a write to a checkout that has
// vanished is refused (WORKDIR_UNKNOWN) with nothing written and no fallback to main.
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { test } from "node:test";
import {
  B_ID,
  checkout,
  ids,
  ifMatch,
  reclean,
  setup,
  steps,
  storeTree,
} from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { runExport } from "./sprite-studio-api-export.mjs";
import { mutateFor } from "./sprite-studio-checkout-state.mjs";
import { writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { approveTake, recordClean } from "./sprite-studio-takes.mjs";

test("every write to a checkout that vanished is WORKDIR_UNKNOWN, writes nothing, never main", () => {
  const { root } = setup("co-iso-vanish-");
  const B = checkout(B_ID);
  for (const s of steps(root, B, "walk", "t-001", [1, 2])) s();
  const rev = () => ifMatch(root, "walk", B);
  const writes = {
    approveTake: () =>
      approveTake(root, "hero", "walk", "t-002", { ifMatchRev: rev(), now: NOW, target: B }),
    recordClean: () =>
      recordClean(root, "hero", "walk", "t-002", {
        recipeHash: "x",
        frameCount: 1,
        ifMatchRev: rev(),
        now: NOW,
        target: B,
      }),
    approveClean: () =>
      approveClean(root, { ...ids, takeId: "t-001", ifMatchRev: rev(), now: NOW, target: B }),
    saveSelection: () =>
      saveSelection(root, {
        ...ids,
        takeId: "t-001",
        frames: [3],
        fps: 8,
        pingpong: false,
        ifMatchRev: rev(),
        now: NOW,
        target: B,
      }),
    buildSheet: () => buildSheet(root, { ...ids, ifMatchRev: rev(), now: NOW, target: B }),
    reclean: () => reclean(root, B),
    export: () => runExport({ root, now: NOW }, "godot", ids, undefined, rev(), "agent:t", B),
    import: () =>
      importClip(root, {
        ...ids,
        frames: writeFrameFolder(makeTempDir("co-iso-v-"), 3),
        now: NOW,
        target: B,
      }),
  };
  rmSync(B.root, { recursive: true, force: true });
  const before = storeTree(root);
  for (const [name, write] of Object.entries(writes)) {
    assert.throws(write, (e) => e.code === "WORKDIR_UNKNOWN", name);
    assert.deepEqual(storeTree(root), before, `${name} wrote nothing`);
    assert.equal(existsSync(B.root), false, `${name} never recreated the checkout`);
  }
});

test("a checkout that vanishes inside the transaction leaves nothing written", () => {
  const { root } = setup("co-iso-mid-");
  const B = checkout(B_ID);
  const before = storeTree(root);
  assert.throws(
    () =>
      mutateFor(
        root,
        "hero",
        "walk",
        B_ID,
        (draft) => {
          draft[Object.getOwnPropertySymbols(draft)[0]].pending.push(() => {
            throw new Error("a deferred write ran");
          });
          draft.actions[0].selectedTake = "t-001";
          rmSync(B.root, { recursive: true, force: true });
        },
        { ifMatchRev: ifMatch(root, "walk", B), now: NOW, target: B },
      ),
    (e) => e.code === "WORKDIR_UNKNOWN",
  );
  assert.deepEqual(storeTree(root), before);
});
