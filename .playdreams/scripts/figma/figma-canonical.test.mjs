import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCanonicalTree } from "./figma-canonical.mjs";
import { anchorsFor } from "./figma-geometry.mjs";
import { FRAME, layer, solid } from "./figma-testkit.mjs";

const frame = (children, props = {}) =>
  layer("FRAME", "Root", [0, 0, 400, 300], { children, ...props });
const find = (tree, name) => tree.find((n) => n.name === name);
const auto = (props) => ({ layoutMode: "HORIZONTAL", ...props });

test("rects are relative to the parent at every depth", () => {
  const tree = buildCanonicalTree(FRAME);
  assert.deepEqual(find(tree, "Deep Rect").rect, { x: 20, y: 10, w: 100, h: 30 });
  assert.deepEqual(find(tree, "Card").rect, { x: 90, y: 560, w: 900, h: 620 });
  assert.deepEqual(tree[0].rect, { x: 0, y: 0, w: 1080, h: 1920 });
  // No layer disagrees with Figma's own absoluteBoundingBox.
  assert.equal(
    tree.some((n) => n.notes?.some((x) => /bounding box/.test(x))),
    false,
  );
});

test("without geometry data, positions come from the bounding boxes", () => {
  const box = (x, y, width, height) => ({ absoluteBoundingBox: { x, y, width, height } });
  const child = { id: "3", name: "C", type: "RECTANGLE", ...box(170, 190, 20, 10), rotation: 0.5 };
  const mid = { id: "2", name: "B", type: "FRAME", ...box(150, 160, 100, 100), children: [child] };
  const tree = buildCanonicalTree({
    id: "1",
    name: "A",
    type: "FRAME",
    ...box(100, 100, 400, 400),
    children: [mid],
  });
  assert.deepEqual(tree[2].rect, { x: 20, y: 30, w: 20, h: 10 });
  assert.match(tree[2].notes[0], /rotation/); // and an unusable rotation is reported
});

test("rotation and flips come from the matrix, in degrees clockwise", () => {
  const tree = buildCanonicalTree(FRAME);
  assert.equal(find(tree, "Sale Badge").rotation, 15);
  assert.equal(find(tree, "Tilted Child").rotation, -40);
  assert.equal(find(tree, "Flipped").flip, true);
  const mirrored = layer("RECTANGLE", "M", [50, 0, 10, 10]);
  mirrored.relativeTransform = [
    [-1, 0, 50],
    [0, 1, 0],
  ];
  const m = find(buildCanonicalTree(frame([mirrored])), "M");
  assert.deepEqual([Math.abs(m.rotation), m.flip], [180, true]); // a horizontal mirror
});

test("constraints become anchors that reproduce the rect", () => {
  const rect = { x: 300, y: 20, w: 80, h: 40 };
  const parent = { w: 400, h: 300 };
  for (const h of ["MIN", "MAX", "CENTER", "STRETCH", "SCALE"]) {
    const a = anchorsFor(rect, { h, v: "MAX" }, parent);
    assert.ok(Math.abs(a.h.near * 400 + a.h.from - 300) < 0.01, h);
    assert.ok(Math.abs(a.h.far * 400 + a.h.to - 380) < 0.01, h);
  }
  const right = anchorsFor(rect, { h: "MAX", v: "MIN" }, parent);
  assert.deepEqual(right.h, { near: 1, far: 1, from: -100, to: -20 });
  assert.equal(anchorsFor(rect, { h: "STRETCH", v: "MIN" }, parent, true).h.near, 0.5);
});

test("auto-layout becomes a container only when it reproduces Figma's positions", () => {
  const a = () => layer("RECTANGLE", "A", [10, 10, 50, 50]);
  const b = (x) => layer("RECTANGLE", "B", [x, 10, 50, 50]);
  const pad = { itemSpacing: 5, paddingLeft: 10, paddingTop: 10 };
  const ok = buildCanonicalTree(frame([a(), b(65)], auto(pad)))[0];
  assert.deepEqual([ok.layout.dir, ok.layout.gap], ["H", 5]);
  const off = buildCanonicalTree(frame([a(), b(90)], auto(pad)))[0];
  assert.match(off.layoutSkipped, /does not match/);
  assert.match(
    buildCanonicalTree(frame([a()], auto({ layoutWrap: "WRAP" })))[0].layoutSkipped,
    /wrapping/,
  );
  const between = {
    primaryAxisAlignItems: "SPACE_BETWEEN",
    paddingLeft: 10,
    paddingTop: 10,
    paddingRight: 10,
  };
  assert.equal(buildCanonicalTree(frame([a(), b(340)], auto(between)))[0].layout.gap, 280);
});

test("text keeps line breaks, casing, leading, and lists what an engine cannot show", () => {
  const style = {
    fontSize: 20,
    textCase: "UPPER",
    lineHeightPx: 30,
    lineHeightPercent: 125,
    paragraphSpacing: 4,
  };
  const t = layer("TEXT", "T", [0, 0, 90, 60], {
    characters: "hi\u2028you",
    style,
    characterStyleOverrides: [0, 2],
  });
  const { text } = find(buildCanonicalTree(frame([t])), "T");
  assert.equal(text.value, "HI\nYOU");
  assert.equal(text.extraLeading, 6);
  assert.deepEqual(text.lost, ["paragraph spacing", "mixed styles inside one text"]);
});

test("colors round to the nearest step and combine paint opacity", () => {
  const f = Math.fround(233 / 255);
  const r = layer("RECTANGLE", "R", [0, 0, 9, 9], { fills: [solid(f, 0, 0, 0.5)] });
  assert.equal(find(buildCanonicalTree(frame([r])), "R").fills[0].color, "#e9000080");
});

test("vector icons collapse to one picture; a group with text does not", () => {
  const v = (n) => layer("VECTOR", n, [0, 0, 10, 10], { fills: [solid(1, 1, 1)] });
  const icon = layer("GROUP", "Icon", [0, 0, 20, 20], { children: [v("a"), v("b")] });
  const tree = buildCanonicalTree(frame([icon]));
  assert.match(find(tree, "Icon").picture, /2 vector layers/);
  assert.equal(find(tree, "a"), undefined);
  const text = layer("TEXT", "T", [0, 0, 9, 9], { characters: "x" });
  const mixed = layer("GROUP", "Mixed", [0, 0, 20, 20], { children: [v("a"), text] });
  assert.equal(find(buildCanonicalTree(frame([mixed])), "Mixed").picture, undefined);
});
