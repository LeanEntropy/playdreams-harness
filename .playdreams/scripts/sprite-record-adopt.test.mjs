// S3 (plan 2026-11-20 §6.4): reading where an existing sheet's frames are recorded. Every fixture is
// text written into a temp project; the sheet PNG is a grid of distinct solid cells.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIG_TRES,
  cells,
  GRID_JSON,
  project,
  SPRITE_FRAMES,
  sheetPng,
  TITLE_TSCN,
  UNITY_META,
} from "./lib/sprite-adopt-testkit.mjs";
import { adoptHints } from "./sprite-record-adopt.mjs";

test("a .sheet.json sidecar gives the grid; a neutral sheet's pingpong is unbaked", () => {
  const sheet = JSON.stringify({
    version: 1,
    name: "fly",
    sheet: "fly.png",
    frameCount: 3,
    columns: 3,
    rows: 1,
    cellWidth: 2,
    cellHeight: 2,
    sheetWidth: 6,
    sheetHeight: 2,
    fps: 12,
    loop: true,
    pivot: { x: 0.5, y: 0.5 },
    source: "video-to-frames",
  });
  const neutral = JSON.stringify({
    format: "pd-sprite-sheet",
    actionId: "hop",
    fps: 10,
    loop: false,
    frames: cells(3, 3).map((r, i) => ({ index: i, sourceFrame: i, ...r })),
    order: [0, 1, 2, 1],
    pingpong: true,
    durationsMs: [10, 20, 30, 20],
  });
  const root = project({
    "art/fly.png": sheetPng(3, 1),
    "art/fly.sheet.json": sheet,
    "art/hop.png": sheetPng(3, 1),
    "art/hop.neutral.json": neutral,
  });
  const h = adoptHints(root, "art/fly.png");
  assert.equal(h.source, "sheet-json");
  assert.equal(h.from, "art/fly.sheet.json");
  assert.deepEqual(h.rects, cells(3, 3));
  assert.deepEqual(h.states, [
    {
      name: "fly",
      frames: [0, 1, 2],
      fps: 12,
      loop: true,
      direction: "forward",
      repeat: null,
      durations: [83, 83, 83],
    },
  ]);
  const n = adoptHints(root, "art/hop.png");
  assert.equal(n.source, "sheet-json");
  assert.deepEqual(n.states[0].frames, [0, 1, 2]);
  assert.equal(n.states[0].direction, "pingpong");
  assert.deepEqual(n.states[0].durations, [10, 20, 30]);
  assert.equal(n.states[0].loop, false);
});

test("an Aseprite JSON: two frameTags become states, pingpong and repeat kept, ms durations", () => {
  const frame = (i, d) => [`hero ${i}.aseprite`, { frame: cells(4, 4)[i], duration: d }];
  const json = {
    frames: Object.fromEntries([frame(0, 100), frame(1, 150), frame(2, 80), frame(3, 80)]),
    meta: {
      app: "https://www.aseprite.org/",
      image: "hero.png",
      size: { w: 8, h: 2 },
      frameTags: [
        { name: "walk", from: 0, to: 1, direction: "forward" },
        { name: "blink", from: 2, to: 3, direction: "pingpong", repeat: "2" },
      ],
    },
  };
  const root = project({ "art/hero.png": sheetPng(4, 1), "art/hero.json": JSON.stringify(json) });
  const h = adoptHints(root, "art/hero.png");
  assert.equal(h.source, "aseprite");
  assert.deepEqual(h.rects, cells(4, 4));
  const [walk, blink] = h.states;
  assert.deepEqual(walk, {
    name: "walk",
    frames: [0, 1],
    fps: 8,
    loop: true,
    direction: "forward",
    repeat: null,
    durations: [100, 150],
  });
  assert.equal(blink.name, "blink");
  assert.deepEqual(blink.frames, [2, 3]);
  assert.equal(blink.direction, "pingpong");
  assert.equal(blink.loop, false);
  assert.equal(blink.repeat, 2);
  assert.deepEqual(blink.durations, [80, 80]);
});

test("a Godot SpriteFrames .tres: each animation a state, speed, loop and per-frame duration", () => {
  const root = project({
    "Game/project.godot": "config_version=5\n",
    "Game/art/hero.png": sheetPng(3, 1),
    "Game/anim/hero_frames.tres": SPRITE_FRAMES,
  });
  const h = adoptHints(root, "Game/art/hero.png");
  assert.equal(h.source, "spriteframes");
  assert.equal(h.from, "Game/anim/hero_frames.tres");
  assert.deepEqual(h.rects, cells(3, 3));
  assert.deepEqual(
    h.states.map((s) => [s.name, s.frames, s.fps, s.loop, s.durations]),
    [
      ["run", [0, 1], 10, true, [100, 200]],
      ["hit", [2, 0], 5, false, [200, 200]],
    ],
  );
});

test("a TexturePacker hash atlas JSON naming the sheet gives its frame rects", () => {
  const tp = {
    frames: {
      "coin_0.png": { frame: { x: 0, y: 0, w: 2, h: 2 }, rotated: false, trimmed: false },
      "coin_1.png": { frame: { x: 2, y: 0, w: 2, h: 2 }, rotated: false, trimmed: false },
      "coin_2.png": { frame: { x: 4, y: 0, w: 2, h: 2 }, rotated: false, trimmed: false },
    },
    meta: { app: "https://www.codeandweb.com/texturepacker", image: "items.png" },
  };
  const root = project({ "web/items.png": sheetPng(3, 1), "web/atlas.json": JSON.stringify(tp) });
  const h = adoptHints(root, "web/items.png");
  assert.equal(h.source, "atlas");
  assert.equal(h.from, "web/atlas.json");
  assert.deepEqual(h.rects, cells(3, 3));
  assert.deepEqual(h.states[0].frames, [0, 1, 2]);
});

test("a same-stem grid JSON (frameWidth/frames/columns/fps) gives the grid", () => {
  const root = project({
    "art/sheets/sparrow_fly_cycle.png": sheetPng(3, 2),
    "art/sheets/sparrow_fly_cycle.json": GRID_JSON,
  });
  const h = adoptHints(root, "art/sheets/sparrow_fly_cycle.png");
  assert.equal(h.source, "grid-json");
  assert.deepEqual(h.rects, cells(5, 3));
  assert.deepEqual(h.states[0].frames, [0, 1, 2, 3, 4]);
  assert.equal(h.states[0].fps, 24);
  assert.equal(h.states[0].loop, true);
  assert.deepEqual(h.states[0].durations, [42, 42, 42, 42, 42]);
});

test("a Godot config resource grid linked by a node drawing the sheet gives the grid", () => {
  const root = project({
    "Game/project.godot": "config_version=5\n",
    "Game/assets/sparrow/sparrow_fly_sheet.png": sheetPng(3, 2),
    "Game/config/sparrow_sheet_config.tres": CONFIG_TRES,
    "Game/scenes/title.tscn": TITLE_TSCN,
  });
  const h = adoptHints(root, "Game/assets/sparrow/sparrow_fly_sheet.png");
  assert.equal(h.source, "config");
  assert.equal(h.from, "Game/config/sparrow_sheet_config.tres");
  assert.deepEqual(h.rects, cells(5, 3));
  assert.equal(h.states[0].fps, 24);
});

test("a Unity .meta with spriteMode Multiple gives its rects (top-left origin)", () => {
  const root = project({
    "Assets/Sprites/coin.png": sheetPng(2, 1),
    "Assets/Sprites/coin.png.meta": UNITY_META,
  });
  const h = adoptHints(root, "Assets/Sprites/coin.png");
  assert.equal(h.source, "unity-meta");
  assert.equal(h.from, "Assets/Sprites/coin.png.meta");
  assert.deepEqual(h.rects, cells(2, 2));
});

test("nothing recorded: null (the owner gives the grid); a path leaving the project is refused", () => {
  const root = project({ "art/plain.png": sheetPng(3, 1) });
  assert.equal(adoptHints(root, "art/plain.png"), null);
  assert.throws(() => adoptHints(root, "../outside.png"), { code: "PATH_ESCAPE" });
});
