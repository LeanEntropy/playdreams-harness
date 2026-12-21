import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  callPicker,
  importFixtureTake,
  makeRepo,
  NOW,
  pickerCtx,
} from "./lib/sprite-studio-take-fixture.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { hashRecipe, selectionRecipe } from "./sprite-studio-recipes.mjs";
import { readSelection, saveSelection } from "./sprite-studio-selection.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const IDS = { characterId: "hero", actionId: "walk" };
const rev = (root) => readCharacter(root, "hero").rev;
const save = (root, over = {}) =>
  saveSelection(root, {
    ...IDS,
    takeId: "t-001",
    frames: [5, 2, 2, 7],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });

test("a saved selection with a hold reads back exactly, with the spec's recipe hash and a pointer", () => {
  const { root } = makeRepo("ss-sel-roundtrip-");
  importFixtureTake(root, { count: 8 });
  const out = save(root, { pingpong: true });
  assert.equal(out.rev, rev(root));
  const got = readSelection(root, IDS);
  assert.deepEqual(
    [got.takeId, got.frames, got.fps, got.pingpong, got.stale],
    ["t-001", [5, 2, 2, 7], 8, true, false],
  );
  const clean = readCharacter(root, "hero").actions[0].artifacts.clean;
  assert.equal(
    got.recipeHash,
    hashRecipe(
      selectionRecipe({
        cleanHash: clean.recipeHash,
        selectedSourceFrames: [5, 2, 2, 7],
        pingpong: true,
      }),
    ),
  );
  assert.deepEqual(readCharacter(root, "hero").actions[0].artifacts.selection, {
    recipeHash: got.recipeHash,
    frameCount: 4,
    dependsOn: clean.recipeHash,
    fps: 8,
  });
});

test("every bad selection is refused and writes nothing", () => {
  const { root } = makeRepo("ss-sel-refuse-");
  importFixtureTake(root, { count: 8 });
  const before = rev(root);
  for (const over of [
    { frames: [3] },
    { frames: [0, 2] },
    { frames: [2, 9] },
    { frames: [1, 2.5] },
    { frames: "1,2" },
    { fps: 0 },
    { fps: 61 },
    { fps: 7.5 },
    { pingpong: "no" },
  ])
    assert.throws(
      () => save(root, over),
      (e) => e.code === "BAD_FIELD",
      JSON.stringify(over),
    );
  assert.throws(
    () => save(root, { takeId: "t-1" }),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => save(root, { ifMatchRev: undefined }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => save(root, { ifMatchRev: before + 5 }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.equal(rev(root), before);
  assert.equal(readSelection(root, IDS), null);
});

test("a newer take makes the selection stale, even with byte-identical frames", () => {
  const { root } = makeRepo("ss-sel-stale-");
  importFixtureTake(root, { count: 8 });
  save(root);
  importFixtureTake(root, { count: 8 });
  assert.equal(readSelection(root, IDS).stale, true);
  assert.throws(
    () => save(root, { takeId: "t-001" }),
    (e) => e.code === "STALE_DEPENDENCY",
  );
  save(root, { takeId: "t-002" });
  assert.equal(readSelection(root, { ...IDS, takeId: "t-002" }).stale, false);
});

test("a selection file the sprite set does not point at reads as no selection", () => {
  const { root } = makeRepo("ss-sel-orphan-");
  importFixtureTake(root, { count: 8 });
  save(root);
  writeFileSync(
    paths(root).selectionFile("hero", "walk"),
    JSON.stringify({
      version: 1,
      takeId: "t-001",
      fps: 8,
      recipe: { cleanHash: "x", selectedSourceFrames: [1, 2], pingpong: false },
      recipeHash: "forged",
      savedAt: NOW(),
    }),
  );
  assert.equal(readSelection(root, IDS), null);
});

test("PUT selection needs a current If-Match; a stale tab gets 409; GET frames restores it", async () => {
  const { repo, root } = makeRepo("ss-sel-api-");
  importFixtureTake(root, { count: 8 });
  const ctx = pickerCtx(root, repo);
  const body = { takeId: "t-001", frames: [4, 1, 1], fps: 10, pingpong: false };
  assert.equal((await callPicker(ctx, "PUT", "selection/hero/walk", body)).status, 400);
  const tabA = rev(root);
  const ok = await callPicker(ctx, "PUT", "selection/hero/walk", body, {
    "if-match": String(tabA),
  });
  assert.equal(ok.status, 200);
  assert.equal(
    (
      await callPicker(
        ctx,
        "PUT",
        "selection/hero/walk",
        { ...body, fps: 12 },
        { "if-match": String(tabA) },
      )
    ).json.code,
    "REVISION_CONFLICT",
  );
  const got = await callPicker(ctx, "GET", "frames/hero/walk/t-001");
  assert.deepEqual(
    [got.json.selection.frames, got.json.selection.fps, got.json.rev],
    [[4, 1, 1], 10, rev(root)],
  );
});

test("PUT selection carries per-position durationsMs through to the saved selection", async () => {
  const { repo, root } = makeRepo("ss-sel-api-dur-");
  importFixtureTake(root, { count: 8 });
  const ctx = pickerCtx(root, repo);
  const body = { takeId: "t-001", frames: [4, 1, 2], fps: 10, pingpong: false };
  const headers = { "if-match": String(rev(root)) };
  const bad = await callPicker(
    ctx,
    "PUT",
    "selection/hero/walk",
    { ...body, durationsMs: [20] },
    headers,
  );
  assert.equal(bad.status, 400);
  const ok = await callPicker(
    ctx,
    "PUT",
    "selection/hero/walk",
    { ...body, durationsMs: [20, 30, 45] },
    headers,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.selection.durationsMs, [20, 30, 45]);
  assert.deepEqual(readSelection(root, IDS).durationsMs, [20, 30, 45]);
});
