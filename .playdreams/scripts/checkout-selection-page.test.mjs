// Per-checkout selection state (plan 2026-11-18 §9.6, Task 13): the Sprites page reads and writes
// the tab's edit target's state; a vanished checkout's state file is ignored, never deleted.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutIdFor } from "./lib/art-project.mjs";
import { worktreeLayout } from "./lib/art-write-testkit.mjs";
import { A_ID, checkout, setup, steps } from "./lib/checkout-selection-fixture.mjs";
import { callPicker, NOW, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { stateFile, stateFor } from "./sprite-studio-checkout-state.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { approveTake } from "./sprite-studio-takes.mjs";

test("the Sprites page reads and writes the tab's edit target's state, else main's", async () => {
  const { root } = setup("co-sel-page-");
  const L = worktreeLayout("co-sel-wt-");
  const idA = checkoutIdFor("agent-a1");
  const ctx = { ...pickerCtx(root, L.main), writeRootOpts: { runGit: L.runGit } };
  const hdr = { "x-pd-edit-target": idA };
  const rev0 = readCharacter(root, "hero").rev;
  const r = await callPicker(
    ctx,
    "POST",
    "takes/hero/walk/t-001/approve",
    {},
    { ...hdr, "if-match": String(rev0) },
  );
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const mine = await callPicker(ctx, "GET", "frames/hero/walk/t-001", undefined, hdr);
  assert.deepEqual([mine.json.selectedTake, mine.json.rev], ["t-001", rev0 + 1]);
  const main = await callPicker(ctx, "GET", "frames/hero/walk/t-001");
  assert.deepEqual([main.json.selectedTake, main.json.rev], ["t-002", rev0]);
  const list = await callPicker(ctx, "GET", "takes", undefined, hdr);
  assert.deepEqual(
    list.json.takes.map((t) => t.takeId),
    ["t-001"],
  );
  assert.deepEqual(
    (await callPicker(ctx, "GET", "takes")).json.takes.map((t) => t.takeId),
    ["t-002"],
  );
});

test("a vanished checkout's state file is ignored and not deleted", () => {
  const { root } = setup("co-sel-gone-");
  const A = checkout(A_ID);
  const gone = stateFile(root, "hero", "walk", "w-cccccccccccc");
  mkdirSync(join(gone, ".."), { recursive: true });
  const planted = `${JSON.stringify({ version: 1, checkoutId: "w-cccccccccccc", rev: 99, selectedTake: "t-001", artifacts: {}, selection: null })}\n`;
  writeFileSync(gone, planted);
  const doc = readCharacter(root, "hero");
  assert.equal(stateFor(doc, "walk", null, root).selectedTake, "t-002");
  assert.equal(
    stateFor(doc, "walk", A_ID, root).selectedTake,
    "t-002",
    "A without a file reads main's",
  );
  for (const s of steps(root, A, "walk", "t-001", [1, 2])) s();
  approveTake(root, "hero", "walk", "t-001", {
    ifMatchRev: readCharacter(root, "hero").rev,
    now: NOW,
  });
  assert.equal(readFileSync(gone, "utf8"), planted);
});
