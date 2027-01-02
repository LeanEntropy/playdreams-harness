import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { exportDest, exportGodot } from "./sprite-studio-export-godot.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const rev = (root) => readCharacter(root, "hero").rev;

function ready(root, actionId = "walk", frames = [1, 2, 3]) {
  const base = { characterId: "hero", actionId };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames,
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
  buildSheet(root, { ...base, ifMatchRev: rev(root), now: NOW });
}

function setup(prefix) {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 8, size: 96 });
  const gameRoot = join(repo, "game");
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  return { repo, root, gameRoot };
}

const doExport = (root, gameRoot, over) =>
  exportGodot(root, {
    characterId: "hero",
    actionId: "walk",
    gameRoot,
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });

test("exportDest resolves the default and a clean subpath, and refuses escapes as BAD_FIELD", () => {
  assert.equal(exportDest("hero", undefined), "art/sprites/hero");
  assert.equal(exportDest("hero", null), "art/sprites/hero");
  assert.equal(exportDest("hero", "sprites/enemies/goblin"), "sprites/enemies/goblin");
  assert.equal(exportDest("hero", "art\\sprites\\hero"), "art/sprites/hero");
  assert.equal(exportDest("hero", "sprites/goblin/"), "sprites/goblin");
  // Windows reserved device names and trailing-dot/space segments are refused BEFORE any write.
  for (const bad of [
    "../escape",
    "a/../../b",
    "/abs/path",
    "C:/win",
    "",
    "  ",
    5,
    "a/./b",
    "a//b",
    "art/con/x", // reserved device name mid-path
    "con", // reserved, bare
    "art/COM1/x", // reserved, case-insensitive
    "art/nul.txt/x", // reserved with an extension
    "art/foo./x", // trailing dot — Windows strips it, res:// keeps it
    "foo.", // trailing dot, single segment
    "art/foo /x", // trailing space
  ])
    assert.throws(
      () => exportDest("hero", bad),
      (e) => e.code === "BAD_FIELD",
      `expected BAD_FIELD for ${JSON.stringify(bad)}`,
    );
  // A word that merely STARTS with a reserved name is fine (console, communications, auxiliary).
  assert.equal(exportDest("hero", "art/console/x"), "art/console/x");
});

test("the default destination is unchanged: art/sprites/<character>", () => {
  const { root, gameRoot } = setup("ss-dest-default-");
  ready(root);
  const r = doExport(root, gameRoot);
  assert.deepEqual(r.files, ["art/sprites/hero/walk.png", "art/sprites/hero/hero.tres"]);
  assert.equal(r.resPath, "res://art/sprites/hero/hero.tres");
  assert.ok(existsSync(join(gameRoot, "art", "sprites", "hero", "hero.tres")));
});

test("a chosen in-game subpath is where the sheet + .tres land, and the .tres res:// paths match it", () => {
  const { root, gameRoot } = setup("ss-dest-chosen-");
  ready(root);
  const r = doExport(root, gameRoot, { dest: "sprites/enemies/goblin" });
  assert.deepEqual(r.files, [
    "sprites/enemies/goblin/walk.png",
    "sprites/enemies/goblin/hero.tres",
  ]);
  assert.equal(r.resPath, "res://sprites/enemies/goblin/hero.tres");
  const dir = join(gameRoot, "sprites", "enemies", "goblin");
  assert.ok(existsSync(join(dir, "hero.tres")), "the .tres landed in the chosen folder");
  const tres = readFileSync(join(dir, "hero.tres"), "utf8");
  assert.ok(
    tres.includes('path="res://sprites/enemies/goblin/walk.png"'),
    "the ext_resource res:// path is the chosen destination",
  );
  assert.equal(
    existsSync(join(gameRoot, "art", "sprites", "hero")),
    false,
    "nothing at the default path",
  );
});

test("an escaping destination is refused BEFORE any write — nothing lands in or out of the game root", () => {
  const { repo, root, gameRoot } = setup("ss-dest-escape-");
  ready(root);
  for (const bad of ["../loot", "/etc/pwn", "C:/pwn", "a/../../b"])
    assert.throws(
      () => doExport(root, gameRoot, { dest: bad }),
      (e) => e.code === "BAD_FIELD",
    );
  assert.equal(
    existsSync(join(gameRoot, "art", "sprites", "hero")),
    false,
    "no default dir written on a refusal",
  );
  assert.equal(existsSync(join(repo, "loot")), false, "nothing escaped the game root");
});

test("a symlinked destination resolving outside the game root is PATH_ESCAPE, nothing written", () => {
  const { repo, root, gameRoot } = setup("ss-dest-symlink-");
  ready(root);
  const outside = join(repo, "outside");
  mkdirSync(outside, { recursive: true });
  const linkParent = join(gameRoot, "linked");
  try {
    symlinkSync(outside, linkParent, "junction");
  } catch (e) {
    assert.ok(["EPERM", "EACCES", "ENOSYS"].includes(e.code), `unexpected: ${e.code}`);
    return;
  }
  assert.throws(
    () => doExport(root, gameRoot, { dest: "linked/goblin" }),
    (e) => e.code === "PATH_ESCAPE",
  );
  assert.equal(
    existsSync(join(outside, "goblin", "hero.tres")),
    false,
    "nothing was written outside the game root",
  );
});
