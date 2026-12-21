import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  manifestLeaf,
  rectBuilderCs,
  UNITY_SLICE_FORMAT,
  unitySliceManifest,
} from "./emit-unity-rect-anim.mjs";
import { emitBuilderCs, emitOneShotCs } from "./emit-unity-sprite-anim.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");

// A minimal neutral-sheet stand-in with exactly the fields the rect emitter reads.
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
    ppu = 42,
    sw = 200,
    sh = 100,
  } = over;
  return {
    name,
    page: { image: `${name}.png` },
    pixelsPerUnit: ppu,
    pivot,
    sheetWidth: sw,
    sheetHeight: sh,
    frames: frames.map((r, i) => ({ index: i, sourceFrame: i, ...r })),
    order,
    fps,
    loop,
  };
}

test("the manifest's rects ARE the sheet's rects, and its order is the sheet's play order", () => {
  const m = unitySliceManifest("hero", [meta("walk")]);
  assert.equal(m.format, UNITY_SLICE_FORMAT);
  assert.equal(m.character, "hero");
  const a = m.actions[0];
  assert.deepEqual(a.rects, [
    { x: 2, y: 2, w: 40, h: 60 },
    { x: 44, y: 2, w: 40, h: 60 },
  ]);
  assert.deepEqual(a.order, [0, 1, 1], "the hold on the last cell is preserved");
});

test("fps, loop, pivot and pixels-per-unit all come from the sheet", () => {
  const a = unitySliceManifest("hero", [meta("walk", { fps: 12, loop: false })]).actions[0];
  assert.equal(a.fps, 12);
  assert.equal(a.loop, false);
  assert.deepEqual(a.pivot, { x: 0.5, y: 0.9 });
  assert.equal(a.pixelsPerUnit, 42);
});

test("actions are sorted by name so the manifest is stable across export order", () => {
  const m = unitySliceManifest("hero", [meta("walk"), meta("idle")]);
  assert.deepEqual(
    m.actions.map((a) => a.name),
    ["idle", "walk"],
  );
});

test("the manifest is deterministic — same sheets in, byte-identical JSON out", () => {
  const a = unitySliceManifest("hero", [meta("walk"), meta("idle")]);
  const b = unitySliceManifest("hero", [meta("idle"), meta("walk")]);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("the builder rect-slices with the Y-flip, follows order, and takes fps/loop/ppu/pivot from the manifest", () => {
  const cs = rectBuilderCs("hero");
  assert.match(cs, /class BuildSpriteSheetsHero/);
  assert.match(cs, /JsonUtility\.FromJson<Manifest>/);
  assert.match(
    cs,
    /int y = a\.sheetHeight - \(r\.y \+ r\.h\);/,
    "sheet is top-left; Unity is bottom-left",
  );
  assert.match(
    cs,
    /pivot = new Vector2\(a\.pivot\.x, 1f - a\.pivot\.y\)/,
    "pivot Y is flipped too",
  );
  assert.match(cs, /spritePixelsPerUnit = a\.pixelsPerUnit;/);
  assert.match(
    cs,
    /keys\[i\] = new ObjectReferenceKeyframe \{ time = i \/ a\.fps, value = sprites\[a\.order\[i\]\] \}/,
  );
  assert.match(cs, /settings\.loopTime = a\.loop;/);
  assert.match(cs, /clip = new AnimationClip \{ frameRate = a\.fps \}/);
  assert.match(cs, /MenuItem\("PlayDreams\/Sprite Studio\/Build Hero"\)/);
  assert.match(cs, new RegExp(manifestLeaf("hero").replace(".", "\\.")));
});

test("the builder is deterministic — same character in, byte-identical C# out", () => {
  assert.equal(rectBuilderCs("hero"), rectBuilderCs("hero"));
});

test("GRID mode is byte-UNCHANGED — the additive rect mode did not touch the existing golden", () => {
  const grid = readFileSync(
    join(HERE, "__fixtures__", "emit-unity-sprite-anim", "boss_death.builder.cs.golden"),
    "utf8",
  );
  const oneShot = readFileSync(
    join(HERE, "__fixtures__", "emit-unity-sprite-anim", "one_shot.cs.golden"),
    "utf8",
  );
  const C = {
    version: 1,
    name: "boss_death",
    sheet: "boss_death.png",
    frameCount: 48,
    columns: 7,
    rows: 7,
    cellWidth: 260,
    cellHeight: 180,
    sheetWidth: 1820,
    sheetHeight: 1260,
    fps: 15,
    loop: false,
    pivot: { x: 0.5, y: 0.5 },
  };
  assert.equal(emitBuilderCs(C), grid, "grid builder output changed");
  assert.equal(emitOneShotCs(), oneShot, "one-shot runtime output changed");
});
