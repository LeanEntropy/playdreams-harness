import assert from "node:assert/strict";
import { test } from "node:test";
import { nodeOffset, spriteFramesTres, tresFrameCount } from "./sprite-studio-emit-godot.mjs";

const META = {
  name: "walk",
  fps: 8,
  loop: true,
  cellWidth: 96,
  cellHeight: 96,
  canvas: { anchorX: 50, anchorY: 84 },
  page: { image: "walk.png" },
  frames: [
    { index: 0, x: 3, y: 3, w: 96, h: 96 },
    { index: 1, x: 103, y: 3, w: 96, h: 96 },
  ],
  order: [0, 1, 1],
};

test("the SpriteFrames resource is byte-stable Godot 4 text with one entry per play position", () => {
  const frame = (i) => `{\n"duration": 1.0,\n"texture": SubResource("AtlasTexture_walk_${i}")\n}`;
  assert.equal(
    spriteFramesTres({ characterId: "hero", sheets: [META] }),
    [
      '[gd_resource type="SpriteFrames" load_steps=4 format=3]',
      "",
      '[ext_resource type="Texture2D" path="res://art/sprites/hero/walk.png" id="1_walk"]',
      "",
      '[sub_resource type="AtlasTexture" id="AtlasTexture_walk_0"]',
      'atlas = ExtResource("1_walk")',
      "region = Rect2(3, 3, 96, 96)",
      "filter_clip = true",
      "",
      '[sub_resource type="AtlasTexture" id="AtlasTexture_walk_1"]',
      'atlas = ExtResource("1_walk")',
      "region = Rect2(103, 3, 96, 96)",
      "filter_clip = true",
      "",
      "[resource]",
      `animations = [{\n"frames": [${[0, 1, 1].map(frame).join(", ")}],\n"loop": true,\n"name": &"walk",\n"speed": 8.0\n}]`,
      "",
    ].join("\n"),
  );
  assert.equal(
    tresFrameCount(spriteFramesTres({ characterId: "hero", sheets: [META] }), "walk"),
    3,
  );
});

test("animations are sorted by name whatever order the sheets arrive in", () => {
  const idle = { ...META, name: "idle", page: { image: "idle.png" } };
  const a = spriteFramesTres({ characterId: "hero", sheets: [META, idle] });
  assert.equal(a, spriteFramesTres({ characterId: "hero", sheets: [idle, META] }));
  assert.ok(a.indexOf('&"idle"') < a.indexOf('&"walk"'));
});

test("the node offset puts the measured anchor on a centered sprite's origin", () => {
  assert.deepEqual(nodeOffset(META), { x: -2, y: -36 });
});
