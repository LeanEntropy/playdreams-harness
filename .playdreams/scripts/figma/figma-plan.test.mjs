import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "../png-codec.mjs";
import { bakeBox, nineSlice } from "./figma-bake.mjs";
import { buildCanonicalTree } from "./figma-canonical.mjs";
import { GODOT_CAPS } from "./figma-emit-godot.mjs";
import { UNITY_CAPS } from "./figma-emit-unity.mjs";
import { planTree } from "./figma-plan.mjs";
import { layer, solid } from "./figma-testkit.mjs";

const image = (props = {}) => ({ type: "IMAGE", scaleMode: "FILL", imageRef: "1abc", ...props });
const child = () => layer("TEXT", "Kid", [0, 0, 9, 9], { characters: "x" });
function plan(props, { type = "RECTANGLE", caps = GODOT_CAPS, children } = {}) {
  const node = layer(type, "N", [10, 10, 100, 50], { ...props, ...(children && { children }) });
  const root = layer("FRAME", "Root", [0, 0, 400, 300], { children: [node] });
  const out = planTree(buildCanonicalTree(root), caps);
  const said = out.notes.filter((n) => n.name === "N").map((n) => `${n.how}: ${n.what}`);
  return { ...out, node: out.nodes.find((n) => n.name === "N"), said };
}

test("native boxes stay native and need no note", () => {
  const { node, said } = plan({
    fills: [solid(1, 0, 0)],
    cornerRadius: 8,
    strokes: [solid(0, 0, 0)],
    strokeWeight: 2,
  });
  assert.equal(node.draw.as, "box");
  assert.deepEqual(node.draw.radii, [8, 8, 8, 8]);
  assert.deepEqual(said, []);
});

test("every unsupported feature is either a picture or an explicit loss", () => {
  const blur = { type: "LAYER_BLUR", visible: true, radius: 4 };
  const cases = [
    { fills: [image()], cornerRadius: 12 },
    { fills: [image({ scaleMode: "TILE" })] },
    {
      fills: [
        image({
          imageTransform: [
            [0.5, 0, 0],
            [0, 1, 0],
          ],
          scaleMode: "STRETCH",
        }),
      ],
    },
    { fills: [image({ filters: { exposure: 0.4 } })] },
    { fills: [{ type: "PATTERN" }] },
    { fills: [solid(1, 1, 1)], effects: [blur] },
    { fills: [solid(1, 1, 1)], strokes: [solid(0, 0, 0)], strokeWeight: 1, strokeDashes: [4, 2] },
    {
      fills: [],
      strokes: [{ type: "GRADIENT_LINEAR", gradientStops: [], gradientHandlePositions: [] }],
      strokeWeight: 2,
    },
  ];
  for (const props of cases) {
    const leaf = plan(props);
    assert.match(leaf.said[0] ?? "", /^picture: /, JSON.stringify(props));
    assert.equal(leaf.assets.get(leaf.node.draw.asset).kind, "render");
    const parent = plan(props, { type: "FRAME", children: [child()] });
    assert.match(parent.said[0] ?? "", /^dropped: .*has children/, JSON.stringify(props));
  }
});

test("a rotated vector is placed by its drawn bounds, already rotated", () => {
  const box = (x, y, width, height) => ({ x, y, width, height });
  const v = layer("VECTOR", "V", [50, 10, 40, 20], { opacity: 0.5 });
  v.relativeTransform = [
    [0, -1, 50],
    [1, 0, 10],
  ];
  v.absoluteBoundingBox = box(30, 10, 20, 40);
  v.absoluteRenderBounds = box(28, 8, 24, 44);
  const root = layer("FRAME", "Root", [0, 0, 400, 300], {
    children: [v],
    absoluteBoundingBox: box(0, 0, 400, 300),
  });
  const node = planTree(buildCanonicalTree(root), GODOT_CAPS).nodes[1];
  assert.deepEqual(node.rect, { x: 28, y: 8, w: 24, h: 44 });
  assert.deepEqual([node.rotation, node.opacity], [0, undefined]);
});

test("drop shadows: native in Godot, a picture or a reported loss in Unity", () => {
  const drop = {
    type: "DROP_SHADOW",
    visible: true,
    radius: 4,
    offset: { x: 0, y: 2 },
    color: { r: 0, g: 0, b: 0, a: 1 },
  };
  const props = { fills: [solid(1, 1, 1)], effects: [drop] };
  assert.equal(plan(props).node.draw.shadow.radius, 4);
  assert.match(plan(props, { caps: UNITY_CAPS }).said[0], /^picture: drop shadow/);
  assert.match(
    plan(props, { caps: UNITY_CAPS, type: "FRAME", children: [child()] }).said[0],
    /^dropped/,
  );
});

test("blend modes and masks around text are reported", () => {
  assert.match(
    plan({ fills: [solid(1, 1, 1)], blendMode: "MULTIPLY" }).said[0],
    /multiply blend mode/,
  );
  const mask = layer("RECTANGLE", "Mask", [0, 0, 9, 9], { isMask: true, fills: [solid(1, 1, 1)] });
  const masked = plan({}, { type: "GROUP", children: [mask, child()] });
  assert.match(masked.said[0], /dropped: masking/);
  assert.equal(masked.nodes.find((n) => n.name === "Mask").draw.as, "none"); // never drawn as a box
});

const at = (img, x, y) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
];

test("gradients bake to the right pixels, with corners and stroke", () => {
  const stops = [
    { at: 0, color: "#ff0000" },
    { at: 1, color: "#0000ff" },
  ];
  const down = {
    type: "gradient",
    shape: "linear",
    handles: [
      [0.5, 0],
      [0.5, 1],
      [0, 0],
    ],
    stops,
  };
  const plain = decodePng(bakeBox({ w: 40, h: 40, fills: [down] }).png);
  assert.equal(plain.width, 80);
  assert.deepEqual(at(plain, 5, 40), at(plain, 70, 40));
  assert.ok(at(plain, 40, 2)[0] > 245 && at(plain, 40, 77)[2] > 245);
  const stroke = { color: "#00ff00", widths: [4, 4, 4, 4] };
  const round = decodePng(
    bakeBox({ w: 40, h: 40, radii: [20, 20, 20, 20], fills: [down], stroke }).png,
  );
  assert.equal(at(round, 0, 0)[3], 0);
  assert.deepEqual(at(round, 40, 3), [0, 255, 0, 255]);
  const radial = {
    ...down,
    shape: "radial",
    handles: [
      [0.5, 0.5],
      [1, 0.5],
      [0.5, 1],
    ],
  };
  const disc = decodePng(bakeBox({ w: 40, h: 40, fills: [radial] }).png);
  assert.ok(at(disc, 40, 40)[0] > 240 && at(disc, 1, 40)[2] > 240);
});

test("a 9-slice keeps the corners of the full box", () => {
  const { png, border, scale } = nineSlice({
    radii: [10, 4, 4, 10],
    fills: [{ type: "solid", color: "#ffffff" }],
  });
  assert.deepEqual(border, { l: 10, t: 10, r: 4, b: 10 });
  assert.equal(decodePng(png).width, 22 * scale);
  // One large corner on its own, against the same corner of the box drawn at full size.
  const lone = { radii: [20, 0, 0, 0], fills: [{ type: "solid", color: "#ffffff" }] };
  const slice = decodePng(nineSlice(lone).png);
  const full = decodePng(bakeBox({ w: 60, h: 60, ...lone }).png);
  for (let i = 0; i < 40; i++) assert.deepEqual(at(slice, i, 39 - i), at(full, i, 39 - i));
  assert.deepEqual(at(slice, 2, 30), at(full, 2, 30));
});
