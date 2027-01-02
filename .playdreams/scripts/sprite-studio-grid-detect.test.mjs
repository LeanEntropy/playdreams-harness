// Automatic grid and frame detection: one small fixture per source (Godot Sprite2D, particles,
// SpriteFrames regions, AtlasTexture region, a custom config resource, a prefix config, Unity
// .meta slicing, atlas JSON, numbered frames, clip container timing), plus the disagree, guessed,
// cache-invalidation and containment cases. Read-only, no ffmpeg (the probe is injected).
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordArt } from "./art-registry-record.mjs";
import { makeRepo, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "./png-codec.mjs";
import { clearGridCache, detectSheetGrid, guessGrid } from "./sprite-studio-grid-detect.mjs";
import { pickCatalog } from "./sprite-studio-open.mjs";
import { detectClip, detectFor, withGrids } from "./sprite-studio-open-detect.mjs";

const opaque = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) });
const scene = (body) => `[gd_scene load_steps=3 format=3]\n\n${body}\n`;

function project(files) {
  const { repo, root } = makeRepo("ss-grid-");
  const write = (rel, text) => {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    writeFileSync(join(repo, rel), text);
  };
  write("Game/project.godot", "[application]\n");
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  clearGridCache(repo);
  return { repo, root, write, ctx: pickerCtx(root, repo) };
}
const detect = (p, rel) => detectSheetGrid(p.repo, rel);

test("Godot Sprite2D hframes/vframes", () => {
  const p = project({
    "Game/art/hero.png": opaque(64, 32),
    "Game/hero.tscn": scene(
      `[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n\n[node name="Hero" type="Sprite2D"]\ntexture = ExtResource("1")\nhframes = 4\nvframes = 2`,
    ),
  });
  const g = detect(p, "Game/art/hero.png");
  assert.deepEqual([g.columns, g.rows, g.frames, g.rule], [4, 2, 8, "sprite"]);
  assert.equal(g.label, "4x2 · 8 frames · from hero.tscn (sprite)");
});

test("particles: a CanvasItemMaterial's particles_anim frames on the node drawing the texture", () => {
  const p = project({
    "Game/fx/spark.png": opaque(64, 16),
    "Game/victory_celebration.tscn": scene(
      `[ext_resource type="Texture2D" path="res://fx/spark.png" id="1"]\n\n[sub_resource type="CanvasItemMaterial" id="m"]\nparticles_animation = true\nparticles_anim_h_frames = 4\nparticles_anim_v_frames = 1\n\n[node name="Burst" type="GPUParticles2D"]\nmaterial = SubResource("m")\ntexture = ExtResource("1")`,
    ),
  });
  assert.equal(
    detect(p, "Game/fx/spark.png").label,
    "4x1 · 4 frames · from victory_celebration.tscn (particles)",
  );
});

test("SpriteFrames regions give exact rects; an AtlasTexture region alone gives the frame size", () => {
  const sub = (id, x) =>
    `[sub_resource type="AtlasTexture" id="${id}"]\natlas = ExtResource("1")\nregion = Rect2(${x}, 0, 16, 16)\n`;
  const p = project({
    "Game/art/coin.png": opaque(48, 16),
    "Game/coin.tres": `[gd_resource type="SpriteFrames" load_steps=4 format=3]\n\n[ext_resource type="Texture2D" path="res://art/coin.png" id="1"]\n\n${sub("a", 0)}\n${sub("b", 16)}\n${sub("c", 32)}\n[resource]\nanimations = [{\n"frames": [{"duration": 1.0, "texture": SubResource("a")}, {"duration": 1.0, "texture": SubResource("b")}, {"duration": 1.0, "texture": SubResource("c")}],\n"loop": true,\n"name": &"spin",\n"speed": 10.0\n}]`,
    "Game/art/tile.png": opaque(64, 32),
    "Game/tile.tscn": scene(
      `[ext_resource type="Texture2D" path="res://art/tile.png" id="1"]\n\n${sub("t", 0).replace("16, 16", "32, 32")}`,
    ),
  });
  const coin = detect(p, "Game/art/coin.png");
  assert.equal(coin.rects.length, 3);
  assert.equal(coin.fps, 10);
  assert.match(coin.rule, /spriteframes "spin"/);
  const tile = detect(p, "Game/art/tile.png");
  assert.deepEqual([tile.columns, tile.rows, tile.rule], [2, 1, "atlas region"]);
});

test("a custom config resource (the sparrow shape) linked by a node, and a <stem>_cols prefix config", () => {
  const p = project({
    "Game/art/sparrow_sheet.png": opaque(120, 60),
    "Game/config/sparrow_sheet_config.tres": `[gd_resource type="Resource" script_class="SparrowSheetConfig" load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://config/sparrow_sheet_config.gd" id="1_sheet"]\n\n[resource]\nscript = ExtResource("1_sheet")\nframe_w = 30\nframe_h = 30\nframes = 7\ncolumns = 4\nfps = 24.0`,
    "Game/sparrow.tscn": scene(
      `[ext_resource type="Texture2D" path="res://art/sparrow_sheet.png" id="1"]\n[ext_resource type="Resource" path="res://config/sparrow_sheet_config.tres" id="2"]\n\n[node name="Sparrow" type="Node2D"]\ntexture = ExtResource("1")\nconfig = ExtResource("2")`,
    ),
    "Game/art/lotus_bloom_sheet.png": opaque(90, 30),
    "Game/config/flowers.tres": `[gd_resource type="Resource" format=3]\n\n[resource]\nlotus_bloom_cols = 3\nlotus_bloom_rows = 1`,
  });
  const s = detect(p, "Game/art/sparrow_sheet.png");
  assert.deepEqual([s.columns, s.rows, s.frames, s.fps, s.rule], [4, 2, 7, 24, "config"]);
  assert.equal(
    detect(p, "Game/art/lotus_bloom_sheet.png").label,
    "3x1 · 3 frames · from flowers.tres (config)",
  );
});

test("Unity .meta sprite slicing (bottom-left origin) and an atlas JSON", () => {
  const rect = (x, y) =>
    `  - serializedVersion: 2\n    name: s\n    rect:\n      serializedVersion: 2\n      x: ${x}\n      y: ${y}\n      width: 16\n      height: 16\n`;
  const p = project({
    "Assets/Sprites/run.png": opaque(32, 32),
    "Assets/Sprites/run.png.meta": `TextureImporter:\n  spriteMode: 2\n  spriteSheet:\n    sprites:\n${rect(0, 16)}${rect(16, 16)}${rect(0, 0)}`,
    "public/atlas/fx.png": opaque(40, 10),
    "public/atlas/fx.json": JSON.stringify({
      frames: {
        a: { frame: { x: 0, y: 0, w: 10, h: 10 } },
        b: { frame: { x: 10, y: 0, w: 10, h: 10 } },
      },
      meta: { image: "fx.png" },
    }),
  });
  const u = detect(p, "Assets/Sprites/run.png");
  assert.equal(u.rule, "unity meta");
  assert.deepEqual(u.rects[0], { x: 0, y: 0, w: 16, h: 16 }, "y flipped to top-left");
  assert.deepEqual(u.rects[2], { x: 0, y: 16, w: 16, h: 16 });
  const a = detect(p, "public/atlas/fx.png");
  assert.deepEqual([a.rule, a.frames], ["atlas json", 2]);
});

test("disagreeing sources: the most specific wins and the others are listed", () => {
  const p = project({
    "Game/art/hero.png": opaque(64, 32),
    "Game/hero.tscn": scene(
      `[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n\n[node name="Hero" type="Sprite2D"]\ntexture = ExtResource("1")\nhframes = 4\nvframes = 2`,
    ),
    "Game/hero.tres": `[gd_resource type="Resource" format=3]\n\n[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n\n[resource]\ntexture = ExtResource("1")\nhframes = 2\nvframes = 1`,
  });
  const g = detect(p, "Game/art/hero.png");
  assert.equal(g.rule, "config", "a config resource outranks a node's hframes");
  assert.deepEqual(g.others, ["4x2 · 8 frames · from hero.tscn (sprite)"]);
});

test("guessed: transparent gutters, else square cells; nothing at all means manual entry", () => {
  const w = 11;
  const data = Buffer.alloc(w * 4 * 4, 0);
  for (let y = 0; y < 4; y++)
    for (const x of [0, 1, 2, 3, 7, 8, 9, 10]) data[(y * w + x) * 4 + 3] = 255;
  assert.equal(
    guessGrid({ width: w, height: 4, data }),
    null,
    "a gutter that does not divide evenly is no grid",
  );
  const even = Buffer.alloc(8 * 4 * 4, 0);
  for (let y = 0; y < 4; y++) for (const x of [0, 1, 4, 5]) even[(y * 8 + x) * 4 + 3] = 255;
  assert.deepEqual(guessGrid({ width: 8, height: 4, data: even }).columns, 2);
  const p = project({ "art/strip.png": opaque(48, 16), "art/odd.png": opaque(50, 16) });
  const g = detect(p, "art/strip.png");
  assert.deepEqual([g.guessed, g.columns, g.rule], [true, 3, "guessed"]);
  assert.match(g.label, /guessed from square cells/);
  assert.equal(detect(p, "art/odd.png"), null);
});

test("the scan is cached and invalidated by a file change; hints that leave the repo are dropped", () => {
  const tscn = (h) =>
    scene(
      `[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n[ext_resource type="Texture2D" path="res://../../outside.png" id="2"]\n\n[node name="Hero" type="Sprite2D"]\ntexture = ExtResource("1")\nhframes = ${h}\n\n[node name="Out" type="Sprite2D"]\ntexture = ExtResource("2")\nhframes = 2`,
    );
  const p = project({ "Game/art/hero.png": opaque(64, 16), "Game/hero.tscn": tscn(4) });
  assert.equal(detect(p, "Game/art/hero.png").columns, 4);
  p.write("Game/hero.tscn", tscn(2));
  utimesSync(join(p.repo, "Game/hero.tscn"), new Date(), new Date(Date.now() + 5000));
  assert.equal(detect(p, "Game/art/hero.png").columns, 2, "an mtime change re-scans");
  assert.throws(() => detectSheetGrid(p.repo, "../outside.png"));
});

test("cards and the load form: sheet labels without decoding, numbered frames, clip timing", () => {
  const p = project({
    "Game/art/hero.png": opaque(64, 32),
    "Game/hero.tscn": scene(
      `[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n\n[node name="Hero" type="Sprite2D"]\ntexture = ExtResource("1")\nhframes = 4\nvframes = 2`,
    ),
    "art/fx/f_01.png": opaque(4, 4),
    "art/fx/f_02.png": opaque(4, 4),
    "art/walk.mp4": "stub",
  });
  for (const rel of ["Game/art/hero.png", "art/fx/f_01.png", "art/fx/f_02.png", "art/walk.mp4"])
    recordArt(p.repo, { files: [join(p.repo, rel)], origin: "hand-authored" });
  const items = withGrids(p.ctx, pickCatalog(p.ctx, { accept: "motion" }).items);
  const label = (kind) => items.find((i) => i.kind === kind && i.grid)?.grid.label;
  assert.equal(label("sheet"), "4x2 · 8 frames · from hero.tscn (sprite)");
  assert.equal(label("sequence"), "2 frames · from file names");
  const clip = items.find((i) => i.kind === "clip");
  const probe = () => ({ avgFrameRate: 30, nbFrames: 150, durationS: 5 });
  const d = detectFor(p.ctx, clip.id, { probe });
  assert.deepEqual([d.fps, d.frames], [30, 150]);
  assert.equal(d.label, "150 frames · 30 fps · from the container");
  assert.equal(
    detectClip(join(p.repo, "art/walk.mp4"), { probe: () => null }).fps,
    30,
    "cached by size and mtime",
  );
  const sheet = items.find((i) => i.kind === "sheet" && i.path === "Game/art/hero.png");
  assert.deepEqual(
    [detectFor(p.ctx, sheet.id).columns, detectFor(p.ctx, sheet.id).manual],
    [4, false],
  );
  const frame = items.find((i) => i.kind === "sheet" && i.path === "art/fx/f_01.png");
  assert.equal(
    detectFor(p.ctx, frame.id).manual,
    true,
    "nothing recorded or guessable: manual entry",
  );
});
