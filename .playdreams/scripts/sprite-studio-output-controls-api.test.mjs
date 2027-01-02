import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  callPicker as call,
  pickerCtx as ctxOf,
  importFixtureTake,
  makeRepo,
  NOW,
} from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const BG = [12, 34, 200, 255];
const KEY = { r: 12, g: 34, b: 200, tolerance: 5 };
const ifMatch = (r) => ({ "if-match": String(r) });

async function approvedTake(prefix) {
  const { repo, root } = makeRepo(prefix);
  const frames = writeFrameFolder(makeTempDir("ss-oc-src-"), 4, { size: 32, ground: BG });
  importClip(root, {
    characterId: "hero",
    actionId: "walk",
    frames,
    options: { fps: 24 },
    now: NOW,
  });
  const ctx = ctxOf(root, repo);
  const before = await call(ctx, "GET", "frames/hero/walk/t-001");
  const approved = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/approve",
    {},
    ifMatch(before.json.rev),
  );
  return { ctx, root, rev: approved.json.rev };
}

function gameRepo(prefix) {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 8, size: 96 });
  const gameRoot = join(repo, "game");
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  const base = { characterId: "hero", actionId: "walk" };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames: [1, 2, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: readCharacter(root, "hero").rev,
    now: NOW,
  });
  approveClean(root, {
    ...base,
    takeId: "t-001",
    ifMatchRev: readCharacter(root, "hero").rev,
    now: NOW,
  });
  buildSheet(root, { ...base, ifMatchRev: readCharacter(root, "hero").rev, now: NOW });
  return { repo, root, gameRoot, ctx: ctxOf(root, repo) };
}

test("(A) GET frames reports the clean frame size (cleanSize)", async () => {
  const { ctx } = await approvedTake("ss-oc-size-");
  const v = await call(ctx, "GET", "frames/hero/walk/t-001");
  assert.deepEqual(v.json.cleanSize, { width: 32, height: 32 });
});

test("(B) POST reclean accepts a maxdim and re-sizes the clean frames; cleanSize follows", async () => {
  const { ctx, rev } = await approvedTake("ss-oc-mx-");
  const r = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, maxdim: 16 },
    ifMatch(rev),
  );
  assert.equal(r.status, 200);
  assert.equal(r.json.cleanCount, 4);
  const v = await call(ctx, "GET", "frames/hero/walk/t-001");
  assert.deepEqual(v.json.cleanSize, { width: 16, height: 16 });
});

test("(B) POST reclean rejects an out-of-bounds or non-integer maxdim with 400 BAD_FIELD", async () => {
  const { ctx, rev } = await approvedTake("ss-oc-mxbad-");
  for (const maxdim of [8, 2000, 16.5]) {
    const r = await call(
      ctx,
      "POST",
      "frames/hero/walk/t-001/reclean",
      { ...KEY, maxdim },
      ifMatch(rev),
    );
    assert.equal(r.status, 400, `maxdim ${maxdim} should be 400`);
    assert.equal(r.json.code, "BAD_FIELD");
  }
});

test("(C) POST export accepts a dest subpath and writes the sprite there", async () => {
  const { gameRoot, ctx, root } = gameRepo("ss-oc-dest-");
  const tab = String(readCharacter(root, "hero").rev);
  const r = await call(
    ctx,
    "POST",
    "export/hero/walk",
    { engine: "godot", dest: "sprites/enemies/goblin" },
    { "if-match": tab },
  );
  assert.equal(r.status, 200);
  assert.equal(r.json.resPath, "res://sprites/enemies/goblin/hero.tres");
  assert.ok(existsSync(join(gameRoot, "sprites", "enemies", "goblin", "hero.tres")));
  assert.equal(JSON.stringify(r.json).includes(gameRoot), false, "no filesystem path on the wire");
});

test("(C) POST export refuses an escaping dest with 400 and writes nothing outside the game root", async () => {
  const { repo, gameRoot, ctx, root } = gameRepo("ss-oc-destbad-");
  const tab = String(readCharacter(root, "hero").rev);
  for (const dest of ["../loot", "/etc/pwn"]) {
    const r = await call(
      ctx,
      "POST",
      "export/hero/walk",
      { engine: "godot", dest },
      { "if-match": tab },
    );
    assert.equal(r.status, 400, `dest ${dest} should be 400`);
    assert.equal(r.json.code, "BAD_FIELD");
  }
  assert.equal(existsSync(join(gameRoot, "art", "sprites", "hero")), false);
  assert.equal(existsSync(join(repo, "loot")), false);
});
