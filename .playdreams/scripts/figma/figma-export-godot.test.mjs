import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCanonicalTree, emitTscn, parseFigmaTarget } from "./figma-export-godot.mjs";

test("parseFigmaTarget extracts file key and node id", () => {
  const t = parseFigmaTarget("https://www.figma.com/design/AbC123/My-File?node-id=12-34");
  assert.equal(t.fileKey, "AbC123");
  assert.equal(t.nodeId, "12:34");
});

test("parseFigmaTarget accepts a bare file key", () => {
  const t = parseFigmaTarget("AbC123");
  assert.equal(t.fileKey, "AbC123");
  assert.equal(t.nodeId, null);
});

test("parseFigmaTarget handles file/ and board/ url forms", () => {
  const a = parseFigmaTarget("https://www.figma.com/file/KEY9/Name");
  assert.equal(a.fileKey, "KEY9");
  assert.equal(a.nodeId, null);
});

test("buildCanonicalTree converts to local offsets", () => {
  const frame = {
    id: "1:1",
    name: "Frame",
    type: "FRAME",
    absoluteBoundingBox: { x: 100, y: 50, width: 400, height: 800 },
    children: [
      {
        id: "1:2",
        name: "Title",
        type: "TEXT",
        characters: "Hi",
        absoluteBoundingBox: { x: 120, y: 70, width: 200, height: 40 },
        fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
      },
    ],
  };
  const tree = buildCanonicalTree(frame, { x: 100, y: 50 });
  const title = tree.find((n) => n.name === "Title");
  assert.equal(title.rect.x, 20);
  assert.equal(title.rect.y, 20);
  assert.equal(title.kind, "text");
});

test("buildCanonicalTree classifies kinds and carries fill + text", () => {
  const frame = {
    id: "1:1",
    name: "Frame",
    type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [
      {
        id: "1:3",
        name: "Bg",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
        fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
      },
      {
        id: "1:4",
        name: "Logo",
        type: "RECTANGLE",
        absoluteBoundingBox: { x: 10, y: 10, width: 20, height: 20 },
        fills: [{ type: "IMAGE", imageRef: "abc123" }],
      },
    ],
  };
  const tree = buildCanonicalTree(frame, { x: 0, y: 0 });
  const bg = tree.find((n) => n.name === "Bg");
  const logo = tree.find((n) => n.name === "Logo");
  assert.equal(bg.kind, "rect");
  assert.equal(bg.fill, "#ff0000");
  assert.equal(logo.kind, "image");
  assert.equal(logo.imageRef, "abc123");
});

test("buildCanonicalTree includes the frame itself as kind frame", () => {
  const frame = {
    id: "1:1",
    name: "Root",
    type: "FRAME",
    absoluteBoundingBox: { x: 5, y: 5, width: 50, height: 50 },
    children: [],
  };
  const tree = buildCanonicalTree(frame, { x: 5, y: 5 });
  assert.equal(tree[0].name, "Root");
  assert.equal(tree[0].kind, "frame");
  assert.equal(tree[0].rect.x, 0);
});

test("emitTscn produces a Control root and a sanitized Label", () => {
  const tree = [
    {
      id: "1:2",
      name: '"; rm -rf',
      kind: "text",
      rect: { x: 20, y: 20, w: 200, h: 40 },
      text: "Play",
      fill: "#ffffff",
    },
  ];
  const tscn = emitTscn(tree, { sceneName: "MainMenu" });
  assert.match(tscn, /\[gd_scene/);
  assert.match(tscn, /type="Control"/);
  assert.match(tscn, /type="Label"/);
  assert.match(tscn, /text = "Play"/);
  assert.ok(!/rm -rf/.test(tscn)); // node name sanitized
});

test("emitTscn writes offsets, ColorRect color, and escapes text", () => {
  const tree = [
    { id: "1:3", name: "Bg", kind: "rect", rect: { x: 0, y: 0, w: 100, h: 100 }, fill: "#ff0000" },
    {
      id: "1:4",
      name: "Title",
      kind: "text",
      rect: { x: 10, y: 12, w: 80, h: 30 },
      text: 'Say "hi"',
      fill: "#000000",
    },
  ];
  const tscn = emitTscn(tree, { sceneName: "Hud" });
  assert.match(tscn, /type="ColorRect"/);
  assert.match(tscn, /offset_left = 0/);
  assert.match(tscn, /offset_right = 100/);
  assert.match(tscn, /color = Color\(1\.000, 0\.000, 0\.000, 1\.000\)/);
  assert.match(tscn, /offset_top = 12/);
  assert.match(tscn, /text = "Say \\"hi\\""/);
});

test("emitTscn image fills become ext_resource Texture2D + TextureRect", () => {
  const tree = [
    {
      id: "1:5",
      name: "Logo",
      kind: "image",
      rect: { x: 5, y: 5, w: 50, h: 50 },
      imageRef: "abc123",
    },
  ];
  const tscn = emitTscn(tree, { sceneName: "Splash", assetDir: "art/figma" });
  assert.match(
    tscn,
    /\[ext_resource type="Texture2D" path="res:\/\/art\/figma\/splash\/abc123\.png"/,
  );
  assert.match(tscn, /type="TextureRect"/);
  assert.match(tscn, /texture = ExtResource\(/);
  assert.match(tscn, /load_steps=2/);
});

test("emitTscn sanitizes hand-edited imageRef and fontSize against injection", () => {
  const tree = [
    {
      id: "1:9",
      name: "Evil",
      kind: "image",
      rect: { x: 0, y: 0, w: 10, h: 10 },
      imageRef: '"]\n[node name="PWNED" type="Node"]',
    },
    {
      id: "1:10",
      name: "EvilText",
      kind: "text",
      rect: { x: 0, y: 0, w: 10, h: 10 },
      text: "x",
      fontSize: "0\nINJECTED = true",
    },
  ];
  const tscn = emitTscn(tree, { sceneName: "MainMenu", assetDir: "art/figma" });
  assert.ok(!/name="PWNED"/.test(tscn)); // imageRef cannot inject a node
  assert.ok(!/^INJECTED = true$/m.test(tscn)); // fontSize cannot inject a property line
});
