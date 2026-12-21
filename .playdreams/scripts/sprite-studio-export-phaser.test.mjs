import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { exportPhaser } from "./sprite-studio-export-phaser.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const rev = (root) => readCharacter(root, "hero").rev;

function readyAction(root, actionId, frames, fps = 8) {
  const base = { characterId: "hero", actionId };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames,
    fps,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
  return buildSheet(root, { ...base, ifMatchRev: rev(root), now: NOW }).sheet;
}

function setup(prefix) {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 8, size: 96 });
  const proto = join(repo, "prototypes", "mygame");
  mkdirSync(proto, { recursive: true });
  writeFileSync(join(proto, "package.json"), JSON.stringify({ name: "mygame" }));
  return { repo, root, proto, dir: join(proto, "public", "sprites", "hero") };
}

const go = (root, repo, over) =>
  exportPhaser(root, {
    characterId: "hero",
    actionId: "walk",
    repoRoot: repo,
    dest: "prototypes/mygame",
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });

test("export places the PNG, a JSON Hash atlas and the anims file; atlas rects and anim frames are the sheet's", () => {
  const { root, repo, dir } = setup("ss-phaser-export-");
  const sheet = readyAction(root, "walk", [5, 2, 2, 7]);
  const r = go(root, repo);
  assert.deepEqual(r.files, [
    "public/sprites/hero/walk.png",
    "public/sprites/hero/walk.atlas.json",
    "public/sprites/hero/hero.anims.json",
  ]);
  assert.deepEqual(r.animations, [{ name: "walk", frames: 4, fps: 8, loop: true }]);
  const atlas = JSON.parse(readFileSync(join(dir, "walk.atlas.json"), "utf8"));
  assert.deepEqual(
    Object.keys(atlas.frames),
    sheet.frames.map((f) => `walk_${f.index}`),
  );
  for (const f of sheet.frames)
    assert.deepEqual(atlas.frames[`walk_${f.index}`].frame, { x: f.x, y: f.y, w: f.w, h: f.h });
  assert.equal(atlas.meta.image, "walk.png");
  const anims = JSON.parse(readFileSync(join(dir, "hero.anims.json"), "utf8"));
  assert.equal(anims.anims[0].key, "walk");
  assert.deepEqual(
    anims.anims[0].frames.map((x) => x.frame),
    sheet.order.map((i) => `walk_${i}`),
    "the hold is kept",
  );
  assert.equal(anims.anims[0].repeat, -1, "a loop repeats forever");
  assert.deepEqual(
    readFileSync(join(dir, "walk.png")),
    readFileSync(join(root, "hero", "actions", "walk", "walk.png")),
  );
  assert.equal(
    readCharacter(root, "hero").actions[0].artifacts.exports.phaser.dependsOn,
    sheet.fingerprint,
  );
});

test("every current sheet goes into one anims file; a stale one stays out", () => {
  const { root, repo, dir } = setup("ss-phaser-multi-");
  importFixtureTake(root, { actionId: "idle", count: 8, size: 96 });
  readyAction(root, "walk", [1, 2, 3]);
  readyAction(root, "idle", [4, 5]);
  const keys = () =>
    JSON.parse(readFileSync(join(dir, "hero.anims.json"), "utf8")).anims.map((a) => a.key);
  go(root, repo);
  assert.deepEqual(keys(), ["idle", "walk"]);
  saveSelection(root, {
    characterId: "hero",
    actionId: "idle",
    takeId: "t-001",
    frames: [4, 6],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  go(root, repo);
  assert.deepEqual(keys(), ["walk"]);
  assert.equal(existsSync(join(dir, "idle.atlas.json")), false, "the dir is replaced whole");
});

test("refusals write nothing: no dest, not a prototype, no If-Match, no sheet, a stale sheet", () => {
  const { root, repo, proto, dir } = setup("ss-phaser-refuse-");
  assert.throws(
    () => go(root, repo, { dest: undefined }),
    (e) => e.code === "BAD_FIELD",
    "no dest",
  );
  mkdirSync(join(repo, "prototypes", "empty"), { recursive: true });
  assert.throws(
    () => go(root, repo, { dest: "prototypes/empty" }),
    (e) => e.code === "NO_GAME_PROJECT",
    "a dir with no package.json is not a prototype",
  );
  assert.throws(
    () => go(root, repo, { ifMatchRev: undefined }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => go(root, repo),
    (e) => e.code === "STALE_DEPENDENCY",
    "no sheet yet",
  );
  readyAction(root, "walk", [1, 2]);
  saveSelection(root, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    frames: [1, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  assert.throws(
    () => go(root, repo),
    (e) => e.code === "STALE_DEPENDENCY",
    "stale sheet",
  );
  assert.equal(existsSync(dir), false);
  assert.ok(existsSync(join(proto, "package.json")), "the prototype itself is untouched");
});

test("an escaping dest is refused as BAD_FIELD, and a corrupt neutral traversal as BAD_SHEET; nothing escapes", () => {
  const { root, repo, dir } = setup("ss-phaser-escape-");
  readyAction(root, "walk", [1, 2]);
  for (const bad of ["../../etc", "/abs", "C:/win", "a/../../b"])
    assert.throws(
      () => go(root, repo, { dest: bad }),
      (e) => e.code === "BAD_FIELD",
    );
  const metaPath = paths(root).sheetMeta("hero", "walk");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.page.image = "../../../package.json";
  writeFileSync(metaPath, JSON.stringify(meta));
  assert.throws(
    () => go(root, repo),
    (e) => e.code === "BAD_SHEET",
  );
  assert.equal(existsSync(dir), false, "no sprite dir was written");
});
