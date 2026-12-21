import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildAtlas, gridFor, packSheet } from "./jen-frames-atlas.mjs";
import { writeSequence } from "./jen-video-to-frames.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function solidFrame(width, height, rgb) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    data[p * 4] = rgb[0];
    data[p * 4 + 1] = rgb[1];
    data[p * 4 + 2] = rgb[2];
    data[p * 4 + 3] = 255;
  }
  return { data, width, height };
}
const px = (sheet, x, y) => {
  const i = (y * sheet.width + x) * 4;
  return [sheet.data[i], sheet.data[i + 1], sheet.data[i + 2], sheet.data[i + 3]];
};

test("gridFor stays near-square so a long clip is not a 70-cell strip", () => {
  assert.deepEqual(gridFor(4), { columns: 2, rows: 2 });
  assert.deepEqual(gridFor(48), { columns: 7, rows: 7 });
  assert.deepEqual(gridFor(70, { maxColumns: 4 }), { columns: 4, rows: 18 });
  assert.throws(() => gridFor(0), /no frames/);
});

test("packSheet lays frames out row-major from the top-left, unresampled", () => {
  const frames = [
    solidFrame(2, 2, [10, 0, 0]),
    solidFrame(2, 2, [20, 0, 0]),
    solidFrame(2, 2, [30, 0, 0]),
  ];
  const { sheet, contract } = packSheet(frames, { name: "walk", fps: 12 });
  assert.deepEqual([contract.columns, contract.rows], [2, 2]);
  assert.deepEqual([sheet.width, sheet.height], [4, 4]);
  assert.deepEqual(px(sheet, 0, 0), [10, 0, 0, 255], "frame 1 top-left");
  assert.deepEqual(px(sheet, 2, 0), [20, 0, 0, 255], "frame 2 to its right");
  assert.deepEqual(px(sheet, 0, 2), [30, 0, 0, 255], "frame 3 on the next row");
  assert.deepEqual(px(sheet, 2, 2), [0, 0, 0, 0], "the unused cell stays transparent");
});

test("packSheet contract carries everything the Unity emitter needs", () => {
  const { contract } = packSheet([solidFrame(4, 3, [1, 2, 3])], {
    name: "boss_death",
    fps: 15,
    loop: false,
    eventFrame: 22,
  });
  assert.deepEqual(contract, {
    version: 1,
    name: "boss_death",
    sheet: "boss_death.png",
    frameCount: 1,
    columns: 1,
    rows: 1,
    cellWidth: 4,
    cellHeight: 3,
    sheetWidth: 4,
    sheetHeight: 3,
    fps: 15,
    loop: false,
    pivot: { x: 0.5, y: 0.5 },
    eventFrame: 22,
    source: "video-to-frames",
  });
});

test("packSheet REFUSES mismatched frame sizes rather than silently re-registering the subject", () => {
  assert.throws(
    () => packSheet([solidFrame(4, 4, [0, 0, 0]), solidFrame(4, 5, [0, 0, 0])], { name: "x" }),
    /all frames of a clip must share one size/,
  );
});

test("buildAtlas round-trips real PNGs on disk", () => {
  const dir = makeTempDir("pd-atlas-");
  const framesDir = join(dir, "frames");
  writeSequence(framesDir, [solidFrame(3, 3, [200, 0, 0]), solidFrame(3, 3, [0, 200, 0])]);
  const r = buildAtlas({ framesDir, outDir: join(dir, "out"), name: "hover", fps: 8 });
  assert.ok(existsSync(r.pngPath) && existsSync(r.jsonPath));
  assert.equal(r.contract.frameCount, 2);
  assert.deepEqual([r.contract.columns, r.contract.rows], [2, 1]);
  assert.throws(() => buildAtlas({ framesDir: join(dir, "nope"), outDir: dir }), /no PNG frames/);
});

test("buildAtlas refuses a frame folder with a numbering gap", () => {
  const dir = makeTempDir("pd-atlas-gap-");
  const framesDir = join(dir, "frames");
  writeSequence(framesDir, [solidFrame(3, 3, [200, 0, 0]), solidFrame(3, 3, [0, 200, 0])]);
  renameSync(join(framesDir, "f_002.png"), join(framesDir, "f_004.png"));
  assert.throws(
    () => buildAtlas({ framesDir, outDir: join(dir, "out"), name: "gap" }),
    /not one clean sequence — gaps \[\[1,4\]\]/,
  );
});
