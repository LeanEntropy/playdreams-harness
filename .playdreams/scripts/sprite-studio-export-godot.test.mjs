import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import {
  callPicker,
  importFixtureTake,
  makeRepo,
  NOW,
  pickerCtx,
} from "./lib/sprite-studio-take-fixture.mjs";
import { tresFrameCount } from "./sprite-studio-emit-godot.mjs";
import { parseExportArgs, RUNNERS } from "./sprite-studio-export.mjs";
import { exportGodot } from "./sprite-studio-export-godot.mjs";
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
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  return { repo, root, gameRoot, dir: join(gameRoot, "art", "sprites", "hero") };
}

test("export places the sheet and a .tres whose regions and order are the sheet's", () => {
  const { root, gameRoot, dir } = setup("ss-godot-export-");
  const sheet = readyAction(root, "walk", [5, 2, 2, 7]);
  const r = exportGodot(root, {
    characterId: "hero",
    actionId: "walk",
    gameRoot,
    ifMatchRev: rev(root),
    now: NOW,
  });
  assert.deepEqual(r.files, ["art/sprites/hero/walk.png", "art/sprites/hero/hero.tres"]);
  assert.equal(r.resPath, "res://art/sprites/hero/hero.tres");
  assert.deepEqual(
    [r.animations[0].name, r.animations[0].frames, r.animations[0].fps, r.animations[0].loop],
    ["walk", 4, 8, true],
  );
  const tres = readFileSync(join(dir, "hero.tres"), "utf8");
  for (const f of sheet.frames)
    assert.ok(tres.includes(`region = Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})`));
  assert.equal(tresFrameCount(tres, "walk"), 4, "the hold is kept");
  assert.deepEqual(
    readFileSync(join(dir, "walk.png")),
    readFileSync(join(root, "hero", "actions", "walk", "walk.png")),
  );
  assert.equal(tres.includes(root), false);
  assert.equal(
    readCharacter(root, "hero").actions[0].artifacts.exports.godot.dependsOn,
    sheet.fingerprint,
  );
});

test("a godot export registers each written png as derived from the take's clip", () => {
  const { repo, root, gameRoot } = setup("ss-godot-prov-");
  readyAction(root, "walk", [1, 2, 3]);
  const clip = join(paths(root).takeDir("hero", "walk", "t-001"), "clip.mp4");
  writeFileSync(clip, "CLIPBYTES");
  const clipArtId = recordArt(repo, { files: [clip], origin: "generated" }).artId;
  RUNNERS.godot({ root, repoRoot: repo, characterId: "hero", actionId: "walk" });
  const derived = [...loadIndex(repo).records.values()].filter((r) => r.origin === "derived");
  assert.deepEqual(
    derived.map((r) => [r.file.path, r.parents, r.generator.tool, r.cost.basis]),
    [["game/art/sprites/hero/walk.png", [clipArtId], "sprite-studio-export", "free"]],
  );
  assert.equal(gameRoot, join(repo, "game"));
});

test("every current sheet of the character goes into one .tres; a stale one stays out", () => {
  const { root, gameRoot, dir } = setup("ss-godot-multi-");
  importFixtureTake(root, { actionId: "idle", count: 8, size: 96 });
  readyAction(root, "walk", [1, 2, 3]);
  readyAction(root, "idle", [4, 5]);
  assert.deepEqual(
    exportGodot(root, {
      characterId: "hero",
      actionId: "walk",
      gameRoot,
      ifMatchRev: rev(root),
      now: NOW,
    }).animations.map((a) => a.name),
    ["idle", "walk"],
  );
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
  assert.deepEqual(
    exportGodot(root, {
      characterId: "hero",
      actionId: "walk",
      gameRoot,
      ifMatchRev: rev(root),
      now: NOW,
    }).animations.map((a) => a.name),
    ["walk"],
  );
  assert.equal(existsSync(join(dir, "idle.png")), false, "the directory is replaced whole");
});

test("refusals write nothing: no Godot project, no If-Match, a stale tab, no sheet, a stale sheet", () => {
  const { root, gameRoot, dir } = setup("ss-godot-refuse-");
  const bare = join(gameRoot, "..", "not-a-game");
  mkdirSync(bare, { recursive: true });
  const go = (over) =>
    exportGodot(root, {
      characterId: "hero",
      actionId: "walk",
      gameRoot,
      ifMatchRev: rev(root),
      now: NOW,
      ...over,
    });
  assert.throws(
    () => go({ gameRoot: bare }),
    (e) => e.code === "NO_GAME_PROJECT",
  );
  assert.throws(
    () => go({ ifMatchRev: undefined }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => go({}),
    (e) => e.code === "STALE_DEPENDENCY",
    "no sheet yet",
  );
  readyAction(root, "walk", [1, 2]);
  assert.throws(
    () => go({ ifMatchRev: rev(root) - 1 }),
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
    () => go({}),
    (e) => e.code === "STALE_DEPENDENCY",
    "stale sheet",
  );
  assert.equal(existsSync(dir), false);
});

test("POST export needs If-Match, refuses a stale tab with 409, resolves the game directory itself", async () => {
  const { repo, root, dir } = setup("ss-godot-api-");
  readyAction(root, "walk", [5, 2, 7]);
  const ctx = pickerCtx(root, repo);
  const tab = String(rev(root));
  assert.equal(
    (await callPicker(ctx, "POST", "export/hero/walk", { engine: "godot" })).status,
    400,
  );
  // Unity is a real engine now (M4); with a valid If-Match but no Unity project in this Godot-only
  // box, it refuses with NO_GAME_PROJECT (409) — not the M3 "unimplemented engine" 400.
  assert.equal(
    (await callPicker(ctx, "POST", "export/hero/walk", { engine: "unity" }, { "if-match": tab }))
      .status,
    409,
  );
  const ok = await callPicker(
    ctx,
    "POST",
    "export/hero/walk",
    { engine: "godot" },
    { "if-match": tab },
  );
  assert.equal(ok.status, 200);
  assert.ok(existsSync(join(dir, "hero.tres")));
  assert.equal(JSON.stringify(ok.json).includes(repo), false);
  const stale = await callPicker(
    ctx,
    "POST",
    "export/hero/walk",
    { engine: "godot" },
    { "if-match": tab },
  );
  assert.deepEqual([stale.status, stale.json.code], [409, "REVISION_CONFLICT"]);
  assert.equal(
    parseExportArgs(["--character", "hero", "--action", "walk", "--engine", "godot"]).engine,
    "godot",
  );
});

test("a corrupt neutral file that names a traversal path is refused and writes nothing outside the target", () => {
  const { root, gameRoot, dir } = setup("ss-godot-exploit-");
  readyAction(root, "walk", [1, 2]);
  const project = join(gameRoot, "project.godot");
  const before = readFileSync(project, "utf8");
  // Tamper the stored neutral metadata so its page image escapes into the game root. The strict reader
  // (readSheet -> parseSheetMeta) must reject it before the adapter turns it into a placement path.
  const metaPath = paths(root).sheetMeta("hero", "walk");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.page.image = "../../../project.godot";
  writeFileSync(metaPath, JSON.stringify(meta));
  assert.throws(
    () =>
      exportGodot(root, {
        characterId: "hero",
        actionId: "walk",
        gameRoot,
        ifMatchRev: rev(root),
        now: NOW,
      }),
    (e) => e.code === "BAD_SHEET",
  );
  assert.equal(readFileSync(project, "utf8"), before, "project.godot is untouched");
  assert.equal(existsSync(dir), false, "no sprite dir was written");
});
