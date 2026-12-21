import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { packSheet } from "./jen-frames-atlas.mjs";
import { decodePng } from "./png-codec.mjs";
import { framePng } from "./sprite-studio-fixture.mjs";
import { matteReviewOf } from "./sprite-studio-matte.mjs";
import { measureCanvas, pivotOf } from "./sprite-studio-normalize.mjs";
import { ABSENT, readHalf, sheetOptions } from "./sprite-studio-sheet.mjs";

const solid = (w, h, rgba) => ({
  data: Buffer.alloc(w * h * 4).fill(Buffer.from(rgba)),
  width: w,
  height: h,
});
const px = (img, x, y) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
];

test("packSheet adds padding and extrusion without changing a zero-option pack", () => {
  const frames = [
    solid(4, 4, [255, 0, 0, 255]),
    solid(4, 4, [0, 255, 0, 255]),
    solid(4, 4, [0, 0, 255, 255]),
  ];
  const plain = packSheet(frames, { name: "a" });
  assert.deepEqual(
    [plain.sheet.width, plain.sheet.height, plain.rects[1]],
    [8, 8, { x: 4, y: 0, w: 4, h: 4 }],
  );
  const padded = packSheet(frames, { name: "a", padding: 2, extrude: 1 });
  assert.deepEqual([padded.sheet.width, padded.sheet.height], [18, 18]);
  assert.deepEqual(padded.rects, [
    { x: 3, y: 3, w: 4, h: 4 },
    { x: 11, y: 3, w: 4, h: 4 },
    { x: 3, y: 11, w: 4, h: 4 },
  ]);
  assert.deepEqual(
    [px(padded.sheet, 3, 3), px(padded.sheet, 2, 2), px(padded.sheet, 7, 7)],
    [
      [255, 0, 0, 255],
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ],
  );
  assert.deepEqual(
    [px(padded.sheet, 0, 0), px(padded.sheet, 9, 3)],
    [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
  );
  assert.deepEqual(
    { ...padded.contract, sheetWidth: 8, sheetHeight: 8 },
    plain.contract,
    "the contract differs only in sheet size",
  );
  // Golden: pin the ACTUAL packed bytes of the zero-option grid so any future change to the pack (not
  // just its dimensions) breaks here. An explicit padding/extrude of 0 must reproduce the byte stream.
  const sha = (b) => createHash("sha256").update(Buffer.from(b)).digest("hex");
  assert.equal(
    sha(plain.sheet.data),
    "174023161e013ddf250947ffa46139bed321bfd33985de8ad5712f299c8038c1",
  );
  assert.equal(
    sha(packSheet(frames, { name: "a", padding: 0, extrude: 0 }).sheet.data),
    sha(plain.sheet.data),
  );
});

test("the canvas is the shared frame size and the pivot is the measured foot contact", () => {
  const frames = [1, 2, 3].map((i) => decodePng(framePng(i, 96)));
  const canvas = measureCanvas(frames, { anchorType: "foot" });
  assert.deepEqual([canvas.width, canvas.height, canvas.anchorY], [96, 96, 84]);
  assert.deepEqual(pivotOf(canvas), { x: Number((canvas.anchorX / 96).toFixed(4)), y: 0.875 });
  assert.throws(
    () => measureCanvas([frames[0], decodePng(framePng(1, 32))]),
    (e) => e.code === "BAD_IMAGE",
  );
});

test("a matte verdict counts only against the clean recipe hash it was given for", () => {
  const clean = { takeId: "t-001", recipeHash: "abc" };
  const ok = { takeId: "t-001", recipeHash: "abc", verdict: "keyed-accepted" };
  assert.deepEqual(matteReviewOf({ artifacts: { clean, matteReview: ok } }), ok);
  // Same take, a re-clean moved the recipe hash: the old approval no longer counts.
  assert.equal(
    matteReviewOf({ artifacts: { clean, matteReview: { ...ok, recipeHash: "xyz" } } }),
    null,
  );
  assert.equal(
    matteReviewOf({ artifacts: { clean, matteReview: { ...ok, verdict: "rejected" } } }),
    null,
  );
  assert.equal(matteReviewOf({ artifacts: {} }), null);
});

test("readHalf classifies a stored half by errno: ENOENT is absent, any other read error is BAD_SHEET", () => {
  const throwing = (code) => () => {
    const e = new Error(code);
    e.code = code;
    throw e;
  };
  // A clean read passes the bytes straight through; a genuine ENOENT is the ABSENT sentinel, not a throw.
  assert.equal(
    readHalf("p", "utf8", () => "the bytes"),
    "the bytes",
  );
  assert.equal(readHalf("p", "utf8", throwing("ENOENT")), ABSENT);
  // Every OTHER errno is an inaccessible/unreadable file — corruption, never silently "absent".
  for (const code of ["EACCES", "EISDIR", "ENOTDIR", "EPERM"])
    assert.throws(
      () => readHalf("p", "utf8", throwing(code)),
      (e) => e.code === "BAD_SHEET",
      code,
    );
});

test("options are whole numbers inside their limits; an explicit null is rejected, not defaulted", () => {
  assert.deepEqual(sheetOptions(), { padding: 2, extrude: 1, maxColumns: 0 });
  for (const bad of [
    { padding: -1 },
    { padding: 17 },
    { extrude: 1.5 },
    { maxColumns: "4" },
    { padding: null },
    { extrude: null },
    { maxColumns: null },
  ])
    assert.throws(
      () => sheetOptions(bad),
      (e) => e.code === "BAD_FIELD",
    );
});
