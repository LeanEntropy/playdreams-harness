// Fixtures for the S3 adopt suites (plan 2026-11-20 §6.4): a sheet PNG of distinct solid cells, a
// temp project written from text, and the recorded-grid files (example-game shapes, cells scaled).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { encodePng } from "../png-codec.mjs";
import { spriteProject } from "./sprite-record-testkit.mjs";

/** A cols x rows sheet of `cell`-px cells; cell i is filled with grey level 10 * (i + 1) + shift. */
export function sheetPng(cols, rows, cell = 2, shift = 0) {
  const width = cols * cell;
  const height = rows * cell;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = Math.floor(y / cell) * cols + Math.floor(x / cell);
      data.fill(10 * (i + 1) + shift, (y * width + x) * 4, (y * width + x) * 4 + 3);
      data[(y * width + x) * 4 + 3] = 255;
    }
  return encodePng({ width, height, data });
}

export function project(files) {
  const root = spriteProject("s3-adopt-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === "string" ? body : body);
  }
  return root;
}
export const cells = (n, cols, cell = 2) =>
  Array.from({ length: n }, (_, i) => ({
    x: (i % cols) * cell,
    y: Math.floor(i / cols) * cell,
    w: cell,
    h: cell,
  }));

export const SPRITE_FRAMES = `[gd_resource type="SpriteFrames" load_steps=5 format=3]

[ext_resource type="Texture2D" path="res://art/hero.png" id="1_tex"]

[sub_resource type="AtlasTexture" id="A0"]
atlas = ExtResource("1_tex")
region = Rect2(0, 0, 2, 2)

[sub_resource type="AtlasTexture" id="A1"]
atlas = ExtResource("1_tex")
region = Rect2(2, 0, 2, 2)

[sub_resource type="AtlasTexture" id="A2"]
atlas = ExtResource("1_tex")
region = Rect2(4, 0, 2, 2)

[resource]
animations = [{
"frames": [{
"duration": 1.0,
"texture": SubResource("A0")
}, {
"duration": 2.0,
"texture": SubResource("A1")
}],
"loop": true,
"name": &"run",
"speed": 10.0
}, {
"frames": [{
"duration": 1.0,
"texture": SubResource("A2")
}, {
"duration": 1.0,
"texture": SubResource("A0")
}],
"loop": false,
"name": &"hit",
"speed": 5.0
}]
`;

// example-game art/ui/wip/wan-animations/sheets/sparrow_fly_cycle.json, cell size scaled down.
export const GRID_JSON = `{
  "image": "sparrow_fly_cycle.png",
  "frameWidth": 2,
  "frameHeight": 2,
  "frames": 5,
  "columns": 3,
  "rows": 2,
  "fps": 24.0,
  "loop": true,
  "sourceFrames": 150,
  "sourceFps": 30,
  "hueBand": [12.0, 45.0],
  "droppedEdgeCut": 0,
  "cycleStart": 52,
  "cycleEnd": 81,
  "seamScore": 0.028583349660038948
}`;

// example-game Game/config/sparrow_sheet_config.tres + the title.tscn node that draws the sheet.
export const CONFIG_TRES = `[gd_resource type="Resource" script_class="SparrowSheetConfig" load_steps=2 format=3]

[ext_resource type="Script" path="res://config/sparrow_sheet_config.gd" id="1_sheet"]

[resource]
script = ExtResource("1_sheet")
frame_w = 2
frame_h = 2
frames = 5
columns = 3
fps = 24.0
`;
export const TITLE_TSCN = `[gd_scene load_steps=4 format=3]

[ext_resource type="Texture2D" path="res://assets/sparrow/sparrow_fly_sheet.png" id="29_sparrow_fly"]
[ext_resource type="Script" path="res://scenes/sparrow_flap.gd" id="29_sparrow_flap"]
[ext_resource type="Resource" path="res://config/sparrow_sheet_config.tres" id="29_sparrow_sheet"]

[sub_resource type="AtlasTexture" id="atlas_sparrow_fly"]
atlas = ExtResource("29_sparrow_fly")
region = Rect2(0, 0, 2, 2)

[node name="title" type="Control"]

[node name="frame" type="TextureRect" parent="."]
mouse_filter = 2
texture = SubResource("atlas_sparrow_fly")
script = ExtResource("29_sparrow_flap")
sheet = ExtResource("29_sparrow_sheet")
`;

export const UNITY_META = `fileFormatVersion: 2
guid: 0123456789abcdef0123456789abcdef
TextureImporter:
  spriteMode: 2
  spriteSheet:
    serializedVersion: 2
    sprites:
    - serializedVersion: 2
      name: coin_0
      rect:
        serializedVersion: 2
        x: 0
        y: 0
        width: 2
        height: 2
    - serializedVersion: 2
      name: coin_1
      rect:
        serializedVersion: 2
        x: 2
        y: 0
        width: 2
        height: 2
`;
