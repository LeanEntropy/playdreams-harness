// S9: optional per-frame durations (`durationsMs`) on the store selection — validation, the recipe
// hash, the position edits that keep frames and durations aligned, the neutral sheet field and the
// Godot / Phaser emitters that read it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { spriteFramesTres } from "./sprite-studio-emit-godot.mjs";
import { phaserAnim } from "./sprite-studio-emit-phaser.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { hashRecipe, selectionRecipe } from "./sprite-studio-recipes.mjs";
import {
  insertPosition,
  movePosition,
  readSelection,
  removePosition,
  saveSelection,
  validateSelection,
} from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const IDS = { characterId: "hero", actionId: "walk" };
const rev = (root) => readCharacter(root, "hero").rev;
const BASE = { frames: [5, 2, 7], fps: 10, pingpong: false };

test("a selection without durationsMs validates and hashes exactly as before", () => {
  const out = validateSelection(BASE, 8);
  assert.equal(Object.hasOwn(out, "durationsMs"), false);
  const legacy = { cleanHash: "c", selectedSourceFrames: [5, 2, 7], pingpong: false };
  assert.deepEqual(selectionRecipe(legacy), legacy);
  assert.equal(
    hashRecipe(selectionRecipe({ ...legacy, durationsMs: undefined })),
    hashRecipe({ cleanHash: "c", selectedSourceFrames: [5, 2, 7], pingpong: false }),
  );
  const timed = selectionRecipe({ ...legacy, durationsMs: [20, 30, 100] });
  assert.deepEqual(timed.durationsMs, [20, 30, 100]);
  assert.notEqual(hashRecipe(timed), hashRecipe(selectionRecipe(legacy)));
});

test("valid durations are kept; wrong length, zero, non-integer or out-of-range are refused", () => {
  assert.deepEqual(
    validateSelection({ ...BASE, durationsMs: [20, 30, 60000] }, 8).durationsMs,
    [20, 30, 60000],
  );
  for (const durationsMs of [
    [20, 30],
    [20, 30, 40, 50],
    [0, 30, 40],
    [20, 30.5, 40],
    [20, 30, 60001],
    [-5, 30, 40],
    "20,30,40",
    [20, "30", 40],
  ])
    assert.throws(
      () => validateSelection({ ...BASE, durationsMs }, 8),
      (e) => e.code === "BAD_FIELD",
      JSON.stringify(durationsMs),
    );
});

test("move / insert / remove keep frames, durations and events aligned", () => {
  const sel = {
    frames: [1, 2, 3],
    durationsMs: [10, 20, 30],
    fps: 10,
    events: [{ name: "step", pos: 2 }],
  };
  const moved = movePosition(sel, 0, 2);
  assert.deepEqual(
    [moved.frames, moved.durationsMs],
    [
      [2, 3, 1],
      [20, 30, 10],
    ],
  );
  assert.deepEqual(moved.events, [{ name: "step", pos: 1 }]);
  const ins = insertPosition(sel, 1, 7);
  assert.deepEqual(
    [ins.frames, ins.durationsMs],
    [
      [1, 7, 2, 3],
      [10, 100, 20, 30],
    ],
  );
  assert.deepEqual(ins.events, [{ name: "step", pos: 3 }]);
  assert.deepEqual(insertPosition({ ...sel, fps: 12 }, 3, 4).durationsMs, [10, 20, 30, 83]);
  const rem = removePosition(sel, 2);
  assert.deepEqual([rem.frames, rem.durationsMs, rem.events], [[1, 2], [10, 20], []]);
  const rem0 = removePosition(sel, 0);
  assert.deepEqual(
    [rem0.frames, rem0.durationsMs, rem0.events],
    [[2, 3], [20, 30], [{ name: "step", pos: 1 }]],
  );
  // A selection without durations stays without them, so it keeps its old hash.
  const plain = insertPosition({ frames: [1, 2], fps: 10 }, 0, 3);
  assert.deepEqual(plain.frames, [3, 1, 2]);
  assert.equal(Object.hasOwn(plain, "durationsMs"), false);
  assert.deepEqual(sel.frames, [1, 2, 3], "inputs are not mutated");
});

test("durations save, read back, and reach the neutral sheet in play order (pingpong included)", () => {
  const { root } = makeRepo("s9-durations-sheet-");
  importFixtureTake(root, { count: 8, size: 96 });
  const save = (over) =>
    saveSelection(root, {
      ...IDS,
      takeId: "t-001",
      frames: [5, 2, 7],
      fps: 10,
      pingpong: true,
      ifMatchRev: rev(root),
      now: NOW,
      ...over,
    });
  save({ durationsMs: [20, 30, 100] });
  const got = readSelection(root, IDS);
  assert.deepEqual(got.durationsMs, [20, 30, 100]);
  approveClean(root, { ...IDS, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
  const { sheet } = buildSheet(root, { ...IDS, ifMatchRev: rev(root), now: NOW });
  assert.equal(sheet.order.length, 4);
  assert.deepEqual(sheet.durationsMs, [20, 30, 100, 30]);
  save({ durationsMs: undefined });
  assert.equal(Object.hasOwn(readSelection(root, IDS), "durationsMs"), false);
  const plain = buildSheet(root, { ...IDS, ifMatchRev: rev(root), now: NOW }).sheet;
  assert.equal(Object.hasOwn(plain, "durationsMs"), false);
});

const META = {
  name: "walk",
  fps: 10,
  loop: true,
  page: { image: "walk.png" },
  frames: [
    { index: 0, x: 0, y: 0, w: 8, h: 8 },
    { index: 1, x: 8, y: 0, w: 8, h: 8 },
  ],
  order: [0, 1, 1],
};

test("Godot gets relative durations ms × fps / 1000; no durations stays 1.0", () => {
  const tres = spriteFramesTres({
    characterId: "hero",
    sheets: [{ ...META, durationsMs: [20, 100, 250] }],
  });
  const durs = [...tres.matchAll(/"duration": ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(durs, [0.2, 1, 2.5]);
  assert.match(tres, /"duration": 1\.0,/);
  const plain = spriteFramesTres({ characterId: "hero", sheets: [META] });
  assert.deepEqual(
    [...plain.matchAll(/"duration": ([\d.]+)/g)].map((m) => m[1]),
    ["1.0", "1.0", "1.0"],
  );
});

test("Phaser frame duration = ms − 1000 / fps; no durations adds no duration key", () => {
  const anim = phaserAnim({ ...META, fps: 12, durationsMs: [20, 100, 250] });
  assert.deepEqual(
    anim.frames.map((f) => f.duration),
    [20 - 1000 / 12, 100 - 1000 / 12, 250 - 1000 / 12],
  );
  assert.equal(
    phaserAnim(META).frames.some((f) => Object.hasOwn(f, "duration")),
    false,
  );
});
