import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { targetForRoot } from "./art-write-root.mjs";
import { sampleSprite, sha } from "./lib/sprite-record-testkit.mjs";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import {
  bakeOrder,
  recordPacking,
  toAsepriteJson,
  toGodotAnimations,
  toPhaserAnims,
} from "./sprite-record-emit.mjs";
import { readSprite, saveSprite } from "./sprite-record-io.mjs";
import { parseExportArgs, RUNNERS } from "./sprite-studio-export.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const st = (direction, loop = true) => ({
  name: "s",
  loop,
  repeat: null,
  direction,
  fps: 10,
  frames: ["A", "B", "C", "D"].map((frame, i) => ({ frame, durationMs: (i + 1) * 10 })),
  events: [],
});
const names = (entries) => entries.map((e) => e.frame).join("");

test("bakeOrder plays all four directions; durations travel with their frame", () => {
  assert.equal(names(bakeOrder(st("forward"))), "ABCD");
  assert.equal(names(bakeOrder(st("reverse"))), "DCBA");
  assert.equal(names(bakeOrder(st("pingpong"))), "ABCDCB");
  assert.equal(names(bakeOrder(st("pingpong_reverse"))), "DCBABC");
  assert.deepEqual(
    bakeOrder(st("reverse")).map((e) => e.durationMs),
    [40, 30, 20, 10],
  );
  // A one-shot ping-pong comes back to where it started.
  assert.equal(names(bakeOrder(st("pingpong", false))), "ABCDCBA");
  assert.equal(names(bakeOrder(st("pingpong_reverse", false))), "DCBABCD");
  const one = { ...st("pingpong"), frames: [{ frame: "A", durationMs: 5 }] };
  assert.equal(names(bakeOrder(one)), "A");
  const input = st("reverse");
  bakeOrder(input);
  assert.equal(names(input.frames), "ABCD", "the state is never changed");
});

test("Godot: relative durations ms × fps / 1000, direction baked, speed and loop", () => {
  const { doc } = sampleSprite();
  const [fly, idle] = toGodotAnimations(doc);
  const [a, b] = Object.keys(doc.frames);
  assert.equal(fly.name, "fly");
  assert.equal(fly.speed, 24);
  assert.equal(fly.loop, true);
  // pingpong of [a20, b30, a42] baked: a20 b30 a42 b30
  assert.deepEqual(
    fly.frames.map((f) => f.frame),
    [a, b, a, b],
  );
  assert.deepEqual(
    fly.frames.map((f) => f.duration),
    [(20 * 24) / 1000, (30 * 24) / 1000, (42 * 24) / 1000, (30 * 24) / 1000],
  );
  assert.equal(idle.loop, false);
  assert.deepEqual(idle.frames, [
    { frame: Object.keys(doc.frames)[2], duration: (83 * 12) / 1000 },
  ]);
});

test("Phaser: duration = durationMs - 1000/fps, repeat -1 for loop, yoyo for pingpong", () => {
  const { doc } = sampleSprite();
  const { anims } = toPhaserAnims(doc, "sparrow");
  const [fly, idle] = anims;
  const [a, b, c] = Object.keys(doc.frames);
  assert.equal(fly.key, "fly");
  assert.equal(fly.frameRate, 24);
  assert.equal(fly.repeat, -1);
  assert.equal(fly.yoyo, true);
  assert.deepEqual(
    fly.frames,
    [
      { key: "sparrow", frame: a, duration: 20 - 1000 / 24 },
      { key: "sparrow", frame: b, duration: 30 - 1000 / 24 },
      { key: "sparrow", frame: a, duration: 42 - 1000 / 24 },
    ],
    "yoyo plays the pingpong: the frames are not doubled",
  );
  assert.deepEqual(fly.events, [{ name: "flap", index: 1 }]);
  // repeat 2 = played twice: Phaser repeats once more after the first play.
  assert.equal(idle.repeat, 1);
  assert.equal("yoyo" in idle, false);
  assert.equal("events" in idle, false);
  assert.deepEqual(idle.frames, [{ key: "sparrow", frame: c, duration: 83 - 1000 / 12 }]);
});

test("Phaser: reverse is baked and events follow their frame", () => {
  const { doc } = sampleSprite();
  doc.states[0].direction = "pingpong_reverse";
  const [fly] = toPhaserAnims(doc, "k").anims;
  const [a, b] = Object.keys(doc.frames);
  assert.deepEqual(
    fly.frames.map((f) => [f.frame, f.duration]),
    [
      [a, 42 - 1000 / 24],
      [b, 30 - 1000 / 24],
      [a, 20 - 1000 / 24],
    ],
  );
  assert.equal(fly.yoyo, true);
  assert.deepEqual(fly.events, [{ name: "flap", index: 1 }]);
  doc.states[0].direction = "reverse";
  doc.states[0].events = [{ name: "flap", pos: 0 }];
  const [rev] = toPhaserAnims(doc, "k").anims;
  assert.equal("yoyo" in rev, false);
  assert.deepEqual(rev.events, [{ name: "flap", index: 2 }]);
  assert.equal(rev.repeat, -1);
});

test("Aseprite: one frame per record entry with ms durations, frameTags keep direction", () => {
  const { doc } = sampleSprite();
  const packing = recordPacking(doc, "cafe-sparrow.png");
  const [a, b, c] = Object.keys(doc.frames);
  assert.deepEqual(packing.size, { w: 186 * 2, h: 222 * 2 });
  assert.deepEqual(packing.rects[a], { x: 0, y: 0, w: 186, h: 222 });
  const json = toAsepriteJson(doc, packing);
  assert.deepEqual(
    json.frames.map((f) => [f.frame, f.duration]),
    [
      [packing.rects[a], 20],
      [packing.rects[b], 30],
      [packing.rects[a], 42],
      [packing.rects[c], 83],
    ],
  );
  assert.deepEqual(json.meta.frameTags, [
    { name: "fly", from: 0, to: 2, direction: "pingpong", color: "#000000ff" },
    { name: "idle", from: 3, to: 3, direction: "forward", color: "#000000ff", repeat: "2" },
  ]);
  assert.equal(json.meta.image, "cafe-sparrow.png");
  assert.deepEqual(json.meta.size, packing.size);
  assert.deepEqual(json.meta.slices[0].keys[0].pivot, { x: 93, y: 222 });
  assert.equal(json.frames[0].trimmed, false);
  assert.deepEqual(json.frames[0].sourceSize, { w: 186, h: 222 });
});

test("Aseprite: a trimmed frame carries its place on the source canvas", () => {
  const { doc } = sampleSprite();
  const c = Object.keys(doc.frames)[2];
  Object.assign(doc.frames[c], {
    w: 100,
    h: 120,
    trim: { x: 40, y: 90, w: 100, h: 120, sourceW: 186, sourceH: 222 },
  });
  const json = toAsepriteJson(doc, recordPacking(doc, "x.png"));
  const last = json.frames.at(-1);
  assert.equal(last.trimmed, true);
  assert.deepEqual(last.spriteSourceSize, { x: 40, y: 90, w: 100, h: 120 });
  assert.deepEqual(last.sourceSize, { w: 186, h: 222 });
  assert.equal(last.frame.w, 100);
  assert.throws(
    () => toAsepriteJson(doc, { image: "x.png", size: { w: 1, h: 1 }, rects: {} }),
    /not in the packing/,
  );
});

test("the emitters never change the record", () => {
  const { doc } = sampleSprite();
  const before = JSON.stringify(doc);
  toGodotAnimations(doc);
  toPhaserAnims(doc, "k");
  toAsepriteJson(doc, recordPacking(doc, "x.png"));
  assert.equal(JSON.stringify(doc), before);
});

// --- the export CLI and the record (sprite-studio-export.mjs) ---

const REC = "art/sprites/hero/hero.sprite.json";

function exportRepo(prefix) {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 8, size: 96 });
  mkdirSync(join(repo, "game"), { recursive: true });
  writeFileSync(join(repo, "game", "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  const rev = () => readCharacter(root, "hero").rev;
  const base = { characterId: "hero", actionId: "walk", now: NOW };
  const sel = { takeId: "t-001", frames: [1, 2, 2], fps: 8, pingpong: false };
  saveSelection(root, { ...base, ...sel, ifMatchRev: rev() });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev() });
  buildSheet(root, { ...base, ifMatchRev: rev() });
  return { repo, root };
}

const px = (v) => encodePng({ width: 2, height: 3, data: Buffer.alloc(24, v) });

function heroRecord(repo) {
  const { doc, frames } = sampleSprite("hero", [px(10), px(20), px(30)]);
  for (const f of Object.values(doc.frames)) Object.assign(f, { w: 2, h: 3 });
  doc.canvas = { width: 2, height: 3 };
  saveSprite(targetForRoot(repo), doc, frames, new Map(), { now: Date.parse(NOW()) });
  return readSprite(repo, REC).doc;
}

test("an export appends to the record's exports[] and leaves states and frames alone", () => {
  const { repo, root } = exportRepo("s4-export-rec-");
  const before = heroRecord(repo);
  const out = RUNNERS.godot({ root, repoRoot: repo, characterId: "hero", actionId: "walk" });
  assert.equal(out.record.changed, true);
  const after = readSprite(repo, REC).doc;
  assert.deepEqual(after.states, before.states);
  assert.deepEqual(after.frames, before.frames);
  assert.equal(after.rev, before.rev + 1);
  assert.equal(after.exports.length, 1);
  const [x] = after.exports;
  assert.equal(x.engine, "godot");
  assert.deepEqual(
    x.files.map((f) => f.path),
    ["game/art/sprites/hero/walk.png", "game/art/sprites/hero/hero.tres"],
  );
  const tres = readFileSync(join(repo, "game/art/sprites/hero/hero.tres"));
  assert.equal(x.files[1].sha256, sha(tres));
  assert.match(x.recipeHash, /^[0-9a-f]{64}$/);
  const again = RUNNERS.godot({ root, repoRoot: repo, characterId: "hero", actionId: "walk" });
  assert.equal(again.record.changed, false, "the same export again changes nothing");
  assert.equal(readSprite(repo, REC).doc.rev, after.rev);
});

test("a character with no record exports exactly as before", () => {
  const { repo, root } = exportRepo("s4-export-norec-");
  const out = RUNNERS.godot({ root, repoRoot: repo, characterId: "hero", actionId: "walk" });
  assert.equal("record" in out, false);
  assert.equal(existsSync(join(repo, REC)), false);
});

test("the aseprite engine writes a packed PNG and Aseprite JSON from the record", () => {
  const { repo, root } = exportRepo("s4-export-ase-");
  const doc = heroRecord(repo);
  const args = ["--character", "hero", "--engine"];
  assert.equal(parseExportArgs([...args, "aseprite"]).engine, "aseprite");
  assert.throws(() => parseExportArgs([...args, "godot"]), /--action/);
  const out = RUNNERS.aseprite({ root, repoRoot: repo, characterId: "hero" });
  const dir = "art/sprites/hero/aseprite";
  assert.deepEqual(out.files, [`${dir}/hero.png`, `${dir}/hero.json`]);
  const json = JSON.parse(readFileSync(join(repo, out.files[1]), "utf8"));
  const packing = recordPacking(doc, "hero.png");
  assert.deepEqual(json, toAsepriteJson(doc, packing));
  const png = decodePng(readFileSync(join(repo, out.files[0])));
  assert.deepEqual([png.width, png.height], [packing.size.w, packing.size.h]);
  const { x, y } = packing.rects[Object.keys(doc.frames)[1]];
  assert.equal(png.data[(y * png.width + x) * 4], 20, "each pool frame is blitted at its rect");
  const rec = readSprite(repo, REC).doc;
  assert.deepEqual(
    rec.exports.map((e) => e.engine),
    ["aseprite"],
  );
  assert.deepEqual(rec.states, doc.states);
  assert.throws(
    () => RUNNERS.aseprite({ root, repoRoot: repo, characterId: "nobody" }),
    (e) => e.code === "NOT_FOUND",
  );
});
