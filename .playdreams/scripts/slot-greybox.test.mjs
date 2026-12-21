import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "./png-codec.mjs";
import { emitGreybox, greyboxFileNames, renderGreybox } from "./slot-greybox.mjs";
import { measureAlphaBounds } from "./slot-validate.mjs";

const slot = {
  id: "board-tile",
  screen: "main-board",
  state: "measured-reference",
  canvas: { w: 40, h: 50 },
  pivot: { x: 0.5, y: 0.5 },
  contentBounds: { x: 4, y: 6, w: 32, h: 38 },
  representation: "static",
  entity: "tile",
  piece: "tile-body",
  layer: 0,
  accepts: "image",
  assetKind: "plain-sprite",
  measuredFrom: ["GEOM-001"],
};

test("the greybox's alpha content bounds ARE the declared content bounds", () => {
  // This is the whole point: a replacement must be measurable against the same
  // instrument the greybox was drawn with, or "structural replaceability" is a
  // claim rather than a check.
  const m = measureAlphaBounds(renderGreybox(slot));
  assert.deepEqual(m.bounds, slot.contentBounds);
});

test("pixels outside contentBounds are fully transparent", () => {
  const { data, width } = renderGreybox(slot);
  assert.equal(data[(0 * width + 0) * 4 + 3], 0);
  assert.equal(data[(5 * width + 3) * 4 + 3], 0);
  assert.notEqual(data[(6 * width + 4) * 4 + 3], 0);
});

test("emitted greybox round-trips through the PNG codec at the declared size", () => {
  const files = new Map();
  const written = emitGreybox({ slots: [slot] }, "out", {
    writeFn: (p, buf) => files.set(p, buf),
    mkdirFn: () => {},
  });
  assert.equal(written.length, 1);
  const img = decodePng([...files.values()][0]);
  assert.equal(img.width, 40);
  assert.equal(img.height, 50);
  assert.deepEqual(measureAlphaBounds(img).bounds, slot.contentBounds);
});

test("a frames slot emits one file per frame; a tween slot emits exactly one", () => {
  assert.equal(greyboxFileNames({ ...slot, representation: "frames", frameCount: 3 }).length, 3);
  assert.deepEqual(greyboxFileNames({ ...slot, representation: "tween" }), ["board-tile.png"]);
});

test("an invalid slots document is refused rather than emitted", () => {
  const bad = { slots: [{ ...slot, state: "measured-reference", measuredFrom: [] }] };
  assert.throws(
    () => emitGreybox(bad, "out", { writeFn: () => {}, mkdirFn: () => {} }),
    /refusing to emit greybox/,
  );
});

test("the greybox is byte-repeatable", () => {
  const a = renderGreybox(slot);
  const b = renderGreybox(slot);
  assert.deepEqual([...a.data], [...b.data]);
});

test("a variant slot emits one greybox per variant — not one for forty-two", () => {
  const symbols = {
    id: "tile-face-symbol",
    representation: "static",
    variantCount: 42,
    canvas: { w: 8, h: 8 },
    pivot: { x: 0.5, y: 0.5 },
  };
  const names = greyboxFileNames(symbols);
  assert.equal(names.length, 42);
  assert.equal(names[0], "tile-face-symbol_00.png");
  assert.equal(names[41], "tile-face-symbol_41.png");
  // One variant is still one plain file, with no index suffix.
  assert.deepEqual(greyboxFileNames({ ...symbols, variantCount: 1 }), ["tile-face-symbol.png"]);
  assert.deepEqual(greyboxFileNames({ ...symbols, variantCount: undefined }), [
    "tile-face-symbol.png",
  ]);
});

test("frames win over variants: a sequence is not a set of alternatives", () => {
  const both = {
    id: "spin",
    representation: "frames",
    frameCount: 3,
    variantCount: 42,
    canvas: { w: 4, h: 4 },
    pivot: { x: 0, y: 0 },
  };
  assert.deepEqual(greyboxFileNames(both), ["spin_00.png", "spin_01.png", "spin_02.png"]);
});
