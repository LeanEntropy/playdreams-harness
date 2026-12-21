import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PHASER_EMITTER_VERSION,
  phaserAnim,
  phaserAnimsFile,
  phaserAtlas,
} from "./sprite-studio-emit-phaser.mjs";

function meta(name, over = {}) {
  const {
    frames = [
      { x: 2, y: 2, w: 40, h: 60 },
      { x: 44, y: 2, w: 40, h: 60 },
    ],
    order = [0, 1, 1],
    fps = 8,
    loop = true,
    pivot = { x: 0.5, y: 0.9 },
    sw = 200,
    sh = 100,
  } = over;
  return {
    name,
    page: { image: `${name}.png` },
    pivot,
    sheetWidth: sw,
    sheetHeight: sh,
    frames: frames.map((r, i) => ({ index: i, ...r })),
    order,
    fps,
    loop,
  };
}

test("the atlas frames ARE the sheet's rects, keyed <action>_<index>, top-left (no flip)", () => {
  const atlas = phaserAtlas(meta("walk"));
  assert.deepEqual(Object.keys(atlas.frames), ["walk_0", "walk_1"]);
  assert.deepEqual(atlas.frames.walk_0.frame, { x: 2, y: 2, w: 40, h: 60 });
  assert.deepEqual(atlas.frames.walk_1.frame, { x: 44, y: 2, w: 40, h: 60 });
  assert.deepEqual(atlas.frames.walk_0.pivot, { x: 0.5, y: 0.9 }, "pivot is the sheet's");
  assert.equal(atlas.meta.image, "walk.png");
  assert.deepEqual(atlas.meta.size, { w: 200, h: 100 });
  assert.equal(atlas.meta.version, String(PHASER_EMITTER_VERSION));
});

test("the animation's frame list follows the sheet's order (holds preserved); repeat = -1 loop / 0 once", () => {
  const loopAnim = phaserAnim(meta("walk"));
  assert.equal(loopAnim.key, "walk");
  assert.deepEqual(
    loopAnim.frames,
    [
      { key: "walk", frame: "walk_0" },
      { key: "walk", frame: "walk_1" },
      { key: "walk", frame: "walk_1" },
    ],
    "the hold repeats a frame key",
  );
  assert.equal(loopAnim.frameRate, 8);
  assert.equal(loopAnim.repeat, -1);
  assert.equal(phaserAnim(meta("hit", { loop: false })).repeat, 0);
});

test("the anims file is one entry per sheet, sorted by key", () => {
  const file = phaserAnimsFile([meta("walk"), meta("idle")]);
  assert.deepEqual(
    file.anims.map((a) => a.key),
    ["idle", "walk"],
  );
});

test("both emitters are byte-stable — same sheet in, identical JSON out", () => {
  assert.equal(
    JSON.stringify(phaserAtlas(meta("walk"))),
    JSON.stringify(phaserAtlas(meta("walk"))),
  );
  assert.equal(
    JSON.stringify(phaserAnimsFile([meta("walk"), meta("idle")])),
    JSON.stringify(phaserAnimsFile([meta("idle"), meta("walk")])),
  );
});
