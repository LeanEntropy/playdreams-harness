import assert from "node:assert/strict";
import { test } from "node:test";
import { renderGreybox } from "./slot-greybox.mjs";
import {
  evaluateReplacement,
  godotPivotMetadata,
  measureAlphaBounds,
  pivotFromGodotMetadata,
} from "./slot-validate.mjs";

const slot = {
  id: "board-tile",
  screen: "main-board",
  state: "implemented",
  canvas: { w: 40, h: 50 },
  pivot: { x: 0.5, y: 0.5 },
  contentBounds: { x: 4, y: 6, w: 32, h: 38 },
  representation: "static",
  measuredFrom: ["GEOM-001"],
};

const asAsset = (s) => [{ file: `${s.id}.png`, image: renderGreybox(s) }];

test("the greybox passes its own slot", () => {
  assert.equal(evaluateReplacement(slot, asAsset(slot)).ok, true);
});

test("THE REVIEW'S CORRECTION: matching canvas dimensions with a shifted silhouette FAILS", () => {
  // Same 40x50 canvas, content moved 6px right and shrunk — a "drop-in" that
  // would visibly shift the game.
  const shifted = { ...slot, contentBounds: { x: 10, y: 6, w: 26, h: 38 } };
  const r = evaluateReplacement(slot, asAsset(shifted));
  assert.equal(r.ok, false);
  assert.match(r.semantic.join(" "), /contentBounds\.x/);
  assert.match(r.semantic.join(" "), /matching canvas dimensions do not make this a drop-in/);
});

test("a wrong canvas size fails and stops before comparing in the wrong coordinate space", () => {
  const wrong = { ...slot, canvas: { w: 48, h: 50 }, contentBounds: { x: 4, y: 6, w: 32, h: 38 } };
  const r = evaluateReplacement(slot, asAsset(wrong));
  assert.equal(r.ok, false);
  assert.equal(r.semantic.length, 1);
  assert.match(r.semantic[0], /canvas 48x50 != declared 40x50/);
});

test("optical misalignment inside the declared bounds is caught", () => {
  const off = {
    ...slot,
    contentBounds: { x: 4, y: 6, w: 32, h: 38 },
    pivot: { x: 0.2, y: 0.5 },
  };
  // Assets drawn for `off`, validated against `slot`'s pivot: bounds agree, the
  // pivot does not, so the art hangs from the wrong point.
  const r = evaluateReplacement({ ...slot, pivot: { x: 0.9, y: 0.5 } }, asAsset(off));
  assert.equal(r.ok, false);
  assert.match(r.semantic.join(" "), /optical alignment/);
});

test("a fully transparent asset is a finding, not an empty pass", () => {
  const blank = { width: 40, height: 50, data: new Uint8Array(40 * 50 * 4) };
  const r = evaluateReplacement(slot, [{ file: "x.png", image: blank }]);
  assert.equal(r.ok, false);
  assert.match(r.semantic.join(" "), /fully transparent/);
  assert.equal(measureAlphaBounds(blank), null);
});

test("the declared pivot round-trips into Godot metadata and back", () => {
  for (const pivot of [
    { x: 0.5, y: 0.5 },
    { x: 0, y: 1 },
    { x: 0.25, y: 0.75 },
  ]) {
    const s = { ...slot, pivot };
    const back = pivotFromGodotMetadata(godotPivotMetadata(s), s.canvas);
    assert.ok(Math.abs(back.x - pivot.x) < 1e-9, `pivot.x round trip: ${back.x} != ${pivot.x}`);
    assert.ok(Math.abs(back.y - pivot.y) < 1e-9, `pivot.y round trip: ${back.y} != ${pivot.y}`);
  }
  // Godot's centered convention: a centre pivot is a zero offset.
  assert.deepEqual(godotPivotMetadata(slot).offset, [0, 0]);
  assert.deepEqual(godotPivotMetadata({ ...slot, pivot: { x: 0, y: 0 } }).offset, [20, 25]);
});

test("a tween slot has no frame count to violate, but extra files must be declared", () => {
  const tween = { ...slot, representation: "tween", durationS: 0.28 };
  assert.equal(evaluateReplacement(tween, asAsset(tween)).ok, true);
  const two = [...asAsset(tween), ...asAsset(tween)];
  const r = evaluateReplacement(tween, two);
  assert.match(r.semantic.join(" "), /switching to frame animation is allowed, but declare it/);
});

test("a frames slot fails on the wrong frame count", () => {
  const frames = { ...slot, representation: "frames", frameCount: 3 };
  const r = evaluateReplacement(frames, asAsset(frames));
  assert.match(r.semantic.join(" "), /frameCount 1 != declared 3/);
});

test("packaging findings are reported but NEVER fail the semantic contract", () => {
  const r = evaluateReplacement(slot, asAsset(slot), {
    packaging: { atlasRect: [0, 0, 40, 50], importCompression: "lossless" },
  });
  assert.equal(r.ok, true);
  assert.equal(r.packaging.length, 2);
});

test("a declared duration mismatch is caught", () => {
  const s = { ...slot, representation: "tween", durationS: 0.28, observedDurationS: 0.56 };
  assert.match(
    evaluateReplacement(s, asAsset(s)).semantic.join(" "),
    /duration 0\.56s != declared 0\.28s/,
  );
});
