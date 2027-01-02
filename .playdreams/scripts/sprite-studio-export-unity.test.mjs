import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { exportUnity } from "./sprite-studio-export-unity.mjs";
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
  const gameRoot = join(repo, "game");
  mkdirSync(join(gameRoot, "ProjectSettings"), { recursive: true });
  writeFileSync(
    join(gameRoot, "ProjectSettings", "ProjectVersion.txt"),
    "m_EditorVersion: 6000.0.0f1\n",
  );
  return { repo, root, gameRoot, dir: join(gameRoot, "Assets", "Art", "Anim", "hero") };
}

const go = (root, gameRoot, over) =>
  exportUnity(root, {
    characterId: "hero",
    actionId: "walk",
    gameRoot,
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });

test("export places the PNG, the slices manifest and an Editor builder; the manifest rects and order are the sheet's", () => {
  const { root, gameRoot, dir } = setup("ss-unity-export-");
  const sheet = readyAction(root, "walk", [5, 2, 2, 7]);
  const r = go(root, gameRoot);
  assert.deepEqual(r.files, [
    "Assets/Art/Anim/hero/walk.png",
    "Assets/Art/Anim/hero/hero.slices.json",
    "Assets/Art/Anim/hero/Editor/BuildSpriteSheetsHero.cs",
  ]);
  assert.deepEqual(r.animations, [{ name: "walk", frames: 4, fps: 8, loop: true }]);
  assert.equal(r.menuItem, "PlayDreams/Sprite Studio/Build Hero");
  const manifest = JSON.parse(readFileSync(join(dir, "hero.slices.json"), "utf8"));
  const a = manifest.actions[0];
  assert.deepEqual(
    a.rects,
    sheet.frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h })),
    "rects == sheet",
  );
  assert.deepEqual(a.order, sheet.order, "the play order (with the hold) is the sheet's");
  assert.equal(a.order.length, 4, "the hold is kept");
  assert.equal(a.fps, sheet.fps);
  assert.equal(a.loop, sheet.loop);
  assert.equal(a.pixelsPerUnit, sheet.pixelsPerUnit);
  assert.deepEqual(a.pivot, sheet.pivot);
  // The placed PNG is the store's sheet, byte-for-byte — never repacked.
  assert.deepEqual(
    readFileSync(join(dir, "walk.png")),
    readFileSync(join(root, "hero", "actions", "walk", "walk.png")),
  );
  const cs = readFileSync(join(dir, "Editor", "BuildSpriteSheetsHero.cs"), "utf8");
  assert.equal(cs.includes(root), false, "no host path leaks into the builder");
  assert.equal(
    readCharacter(root, "hero").actions[0].artifacts.exports.unity.dependsOn,
    sheet.fingerprint,
  );
});

test("every current sheet of the character goes into one manifest; a stale one stays out", () => {
  const { root, gameRoot, dir } = setup("ss-unity-multi-");
  importFixtureTake(root, { actionId: "idle", count: 8, size: 96 });
  readyAction(root, "walk", [1, 2, 3]);
  readyAction(root, "idle", [4, 5]);
  const names = () =>
    JSON.parse(readFileSync(join(dir, "hero.slices.json"), "utf8")).actions.map((a) => a.name);
  go(root, gameRoot);
  assert.deepEqual(names(), ["idle", "walk"]);
  // Move idle's selection so its sheet goes stale; it must drop out of the next export.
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
  go(root, gameRoot);
  assert.deepEqual(names(), ["walk"], "the stale action is left out and the dir is replaced whole");
});

test("refusals write nothing: no Unity project, no If-Match, a stale tab, no sheet, a stale sheet", () => {
  const { root, gameRoot, dir } = setup("ss-unity-refuse-");
  const bare = join(gameRoot, "..", "not-a-game");
  mkdirSync(bare, { recursive: true });
  assert.throws(
    () => go(root, gameRoot, { gameRoot: bare }),
    (e) => e.code === "NO_GAME_PROJECT",
  );
  assert.throws(
    () => go(root, gameRoot, { ifMatchRev: undefined }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => go(root, gameRoot),
    (e) => e.code === "STALE_DEPENDENCY",
    "no sheet yet",
  );
  readyAction(root, "walk", [1, 2]);
  assert.throws(
    () => go(root, gameRoot, { ifMatchRev: rev(root) - 1 }),
    (e) => e.code === "REVISION_CONFLICT",
  );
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
    () => go(root, gameRoot),
    (e) => e.code === "STALE_DEPENDENCY",
    "stale sheet",
  );
  assert.equal(existsSync(dir), false, "nothing was written on any refusal");
});

test("a corrupt neutral file naming a traversal path is refused; nothing is written outside the target", () => {
  const { root, gameRoot, dir } = setup("ss-unity-exploit-");
  readyAction(root, "walk", [1, 2]);
  const marker = join(gameRoot, "ProjectSettings", "ProjectVersion.txt");
  const before = readFileSync(marker, "utf8");
  const metaPath = paths(root).sheetMeta("hero", "walk");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.page.image = "../../../ProjectSettings/ProjectVersion.txt";
  writeFileSync(metaPath, JSON.stringify(meta));
  assert.throws(
    () => go(root, gameRoot),
    (e) => e.code === "BAD_SHEET",
  );
  assert.equal(readFileSync(marker, "utf8"), before, "the project marker is untouched");
  assert.equal(existsSync(dir), false, "no sprite dir was written");
});

test("an escaping dest is refused BEFORE any write; a clean subpath lands where asked", () => {
  const { root, gameRoot } = setup("ss-unity-dest-");
  readyAction(root, "walk", [1, 2]);
  for (const bad of ["../loot", "/abs", "C:/win", "a/../../b"])
    assert.throws(
      () => go(root, gameRoot, { dest: bad }),
      (e) => e.code === "BAD_FIELD",
    );
  const r = go(root, gameRoot, { dest: "Assets/Sprites/hero" });
  assert.ok(existsSync(join(gameRoot, "Assets", "Sprites", "hero", "hero.slices.json")));
  assert.equal(r.files[0], "Assets/Sprites/hero/walk.png");
});
