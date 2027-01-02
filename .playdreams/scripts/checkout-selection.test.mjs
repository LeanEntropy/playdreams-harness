// Per-checkout selection state (plan 2026-11-18 §9.6, Task 13): two working copies approve, pick,
// build and export the same character and action without touching each other's choice or main's.
// Split by per-file runtime into checkout-selection-{gather,copy,bytes}.test.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  A_ID,
  B_ID,
  checkout,
  exported,
  exportInto,
  mainBytes,
  setup,
  steps,
} from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { sheetFiles } from "./sprite-studio-checkout-state.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { approveTake } from "./sprite-studio-takes.mjs";

test("A and B approve different takes: each export writes its own take's sheet, main unchanged", () => {
  const { root } = setup("co-sel-two-");
  const [A, B] = [checkout(A_ID), checkout(B_ID)];
  const before = mainBytes(root);
  const a = steps(root, A, "walk", "t-001", [1, 2, 3, 4]);
  const b = steps(root, B, "walk", "t-002", [5, 6, 7]);
  for (let i = 0; i < a.length; i++) {
    a[i]();
    b[i]();
  }
  exportInto(root, A);
  exportInto(root, B);
  const metaOf = (id) =>
    JSON.parse(readFileSync(sheetFiles(root, "hero", "walk", id).meta, "utf8"));
  assert.equal(metaOf(A_ID).provenance.takeId, "t-001");
  assert.equal(metaOf(B_ID).provenance.takeId, "t-002");
  assert.deepEqual(
    readFileSync(exported(A, "walk.png")),
    readFileSync(sheetFiles(root, "hero", "walk", A_ID).image),
  );
  assert.deepEqual(
    readFileSync(exported(B, "walk.png")),
    readFileSync(sheetFiles(root, "hero", "walk", B_ID).image),
  );
  assert.notDeepEqual(readFileSync(exported(A, "walk.png")), readFileSync(exported(B, "walk.png")));
  assert.deepEqual(mainBytes(root), before, "main's sprite set and selection are untouched");
  assert.equal(existsSync(paths(root).sheetImage("hero", "walk")), false, "main has no sheet");
});

test("B's approval never stales A's If-Match", () => {
  const { root } = setup("co-sel-rev-");
  const [A, B] = [checkout(A_ID), checkout(B_ID)];
  const mainRev = readCharacter(root, "hero").rev;
  const aRev = approveTake(root, "hero", "walk", "t-001", {
    ifMatchRev: mainRev,
    now: NOW,
    target: A,
  }).rev;
  const bRev = approveTake(root, "hero", "walk", "t-002", {
    ifMatchRev: mainRev,
    now: NOW,
    target: B,
  }).rev;
  approveTake(root, "hero", "walk", "t-001", { ifMatchRev: bRev, now: NOW, target: B });
  const out = approveClean(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    ifMatchRev: aRev,
    now: NOW,
    target: A,
  });
  assert.equal(out.rev, aRev + 1);
  assert.equal(readCharacter(root, "hero").rev, mainRev, "main's rev never moved");
  assert.throws(
    () =>
      approveClean(root, {
        characterId: "hero",
        actionId: "walk",
        takeId: "t-001",
        ifMatchRev: aRev,
        now: NOW,
        target: A,
      }),
    (e) => e.code === "REVISION_CONFLICT" && e.currentRev === aRev + 1,
  );
});
