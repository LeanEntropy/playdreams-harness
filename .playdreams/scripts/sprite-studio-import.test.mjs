import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ffmpegPreflight, listFrames } from "./jen-frames-ffmpeg.mjs";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import { framePng, makeClip, makeScratchRepo, writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip, parseImportArgs } from "./sprite-studio-import.mjs";
import { isTakeId, paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { listTakes, readTakeRecord, takeFrames, writeTakeRecord } from "./sprite-studio-takes.mjs";

test("a console frame folder becomes take t-001 with contiguous raw and clean copies", () => {
  const { root } = makeRepo("ss-imp-frames-");
  const r = importFixtureTake(root, { count: 6 });
  assert.deepEqual(r, {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    rawCount: 6,
    cleanCount: 6,
    sourceFps: 24,
  });
  const p = paths(root);
  for (const set of ["raw", "clean"])
    assert.equal(listFrames(p.frameSetDir("hero", "walk", "t-001", set)).length, 6, set);
  const action = readCharacter(root, "hero").actions.find((a) => a.id === "walk");
  assert.deepEqual(
    [action.selectedTake, action.takes, action.artifacts.clean.frameCount],
    ["t-001", ["t-001"], 6],
  );
  assert.match(action.artifacts.clean.recipeHash, /^[0-9a-f]{64}$/);
  const record = readTakeRecord(root, "hero", "walk", "t-001");
  assert.equal(record.source, "imported-frames");
  assert.equal(record.cleanRecipeHash, action.artifacts.clean.recipeHash);
  const [row] = listTakes(root);
  assert.deepEqual(
    [row.characterId, row.actionId, row.takeId, row.frameCount],
    ["hero", "walk", "t-001", 6],
  );
  assert.match(row.thumbUrl, /\/hero\/frame\/walk\/t-001\/clean\/1\.png$/);
  assert.deepEqual(
    takeFrames(root, { characterId: "hero", actionId: "walk", takeId: "t-001" }).frames.map(
      (f) => f.index,
    ),
    [1, 2, 3, 4, 5, 6],
  );
});

test("the clip list carries what the Sprites toolbar filters and sorts by", () => {
  const { root } = makeRepo("ss-imp-facts-");
  importFixtureTake(root, { count: 2 });
  const [imported] = listTakes(root);
  assert.equal(imported.origin, "imported-frames");
  assert.equal(typeof imported.createdAt, "string");
  assert.deepEqual([imported.model, imported.actor, imported.prompt], [null, null, null]);
  // A generated take's record is its job record: provenance names the model and the actor.
  const { source: _s, ...rec } = readTakeRecord(root, "hero", "walk", "t-001");
  writeTakeRecord(root, "hero", "walk", "t-001", {
    ...rec,
    kind: "take",
    request: { modelId: "veo-3", prompt: "a hero walks" },
    provenanceMeta: { modelId: "veo-3.1", actor: { type: "agent", name: "jen" } },
  });
  const [made] = listTakes(root);
  assert.deepEqual(
    [made.origin, made.model, made.actor, made.prompt],
    ["generated-video", "veo-3.1", "agent:jen", "a hero walks"],
  );
});

test("a second import is t-002 and current; t-001 stays whole; an unrecorded take directory is never reused", () => {
  const { root } = makeRepo("ss-imp-second-");
  importFixtureTake(root, { count: 4 });
  assert.equal(importFixtureTake(root, { count: 5 }).takeId, "t-002");
  assert.equal(listFrames(paths(root).frameSetDir("hero", "walk", "t-001", "clean")).length, 4);
  assert.deepEqual(
    listTakes(root).map((t) => t.takeId),
    ["t-002"],
  );
  mkdirSync(paths(root).takeDir("hero", "walk", "t-003"), { recursive: true });
  assert.equal(importFixtureTake(root, { count: 2 }).takeId, "t-004");
});

test("refusals happen before a take is allocated", () => {
  const { root } = makeRepo("ss-imp-refuse-");
  const broken = writeFrameFolder(makeTempDir("ss-imp-broken-"), 2);
  writeFileSync(join(broken, "f_003.png"), "not a png");
  const cases = [
    [{}, "USAGE"],
    [{ frames: makeTempDir("ss-imp-empty-") }, "BAD_FIELD"],
    [{ frames: broken }, "BAD_IMAGE"],
  ];
  for (const [args, code] of cases)
    assert.throws(
      () => importClip(root, { characterId: "hero", actionId: "walk", now: NOW, ...args }),
      (e) => e.code === code,
      code,
    );
  assert.deepEqual(listTakes(root), []);
});

test("take ids are canonical; fixture frames are transparent-ground and deterministic", () => {
  for (const ok of ["t-001", "t-999", "t-1000"]) assert.equal(isTakeId(ok), true, ok);
  for (const bad of ["t-1", "t-0001", "t-000", "T-001", "t-001/..", "", null])
    assert.equal(isTakeId(bad), false, String(bad));
  const a = decodePng(framePng(3, 32));
  assert.equal(a.data[3], 0, "corner is transparent");
  assert.deepEqual(framePng(3, 32), framePng(3, 32));
  assert.equal(decodePng(framePng(3, 32, { ground: [255, 0, 255, 255] })).data[0], 255);
});

test("parseImportArgs reads the automation flags", () => {
  assert.deepEqual(
    parseImportArgs([
      "--character",
      "hero",
      "--action",
      "walk",
      "--frames",
      "/f",
      "--fps",
      "12",
      "--repo",
      "/r",
    ]),
    {
      characterId: "hero",
      actionId: "walk",
      frames: "/f",
      repo: "/r",
      options: { fps: 12 },
    },
  );
  assert.throws(() => parseImportArgs(["--action", "walk"]), /--character/);
  assert.throws(() => parseImportArgs(["--nope"]), /unknown flag/);
});

test("a corrupt take record is an error row, never absence or a healthy clip", () => {
  const { root } = makeRepo("ss-imp-corrupt-rec-");
  importFixtureTake(root, { count: 3 });
  writeFileSync(paths(root).takeRecord("hero", "walk", "t-001"), "{ not json");
  const [row] = listTakes(root);
  assert.equal(row.takeId, "t-001");
  assert.ok(row.error, "the broken take carries an error state");
  assert.equal(row.source, null);
  assert.throws(
    () => takeFrames(root, { characterId: "hero", actionId: "walk", takeId: "t-001" }),
    (e) => e.code !== "NOT_FOUND",
    "a corrupt record must not read as an absent take",
  );
});

test("a qualifying take whose record file is missing is an error row, not a healthy clip", () => {
  const { root } = makeRepo("ss-imp-missing-rec-");
  importFixtureTake(root, { count: 2 });
  rmSync(paths(root).takeRecord("hero", "walk", "t-001"));
  const [row] = listTakes(root);
  assert.ok(row.error, "a take with clean frames but no record is broken, not healthy");
});

test("an unreadable character document is an error row, never silently dropped", () => {
  const { root } = makeRepo("ss-imp-corrupt-char-");
  importFixtureTake(root, { count: 2 });
  writeFileSync(paths(root).spriteSet("hero"), "{ not json");
  const rows = listTakes(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].characterId, "hero");
  assert.ok(rows[0].error);
});

test("a video drives the console extractor and cleaner at the measured rate, and keeps the clip", () => {
  const { root } = makeRepo("ss-imp-video-");
  const video = join(makeTempDir("ss-imp-clip-"), "walk.mp4");
  writeFileSync(video, "stub — extraction is injected");
  const calls = [];
  const deps = {
    preflight: () => ({ ok: true, bin: "ffmpeg" }),
    probe: () => ({ avgFrameRate: 24, width: 32, height: 32, durationS: 0.25 }),
    extract: ({ fps, outDir }) => {
      calls.push(fps);
      return listFrames(writeFrameFolder(outDir, 6, { ground: [255, 0, 255, 255] }));
    },
  };
  const r = importClip(root, { characterId: "hero", actionId: "walk", video, now: NOW, deps });
  assert.deepEqual([calls, r.sourceFps, r.cleanCount], [[24], 24, 6]);
  const clean = listFrames(paths(root).frameSetDir("hero", "walk", r.takeId, "clean"));
  assert.equal(
    decodePng(readFileSync(clean[0])).data[3],
    0,
    "the magenta ground was keyed out by the console cleaner",
  );
  assert.equal(readTakeRecord(root, "hero", "walk", r.takeId).source, "imported-video");
});

test("video refusals happen before a take is allocated", () => {
  const { root } = makeRepo("ss-imp-video-refuse-");
  const dir = makeTempDir("ss-imp-video-bad-");
  const gif = join(dir, "a.gif");
  const mp4 = join(dir, "a.mp4");
  writeFileSync(gif, "x");
  writeFileSync(mp4, "x");
  const noFfmpeg = {
    preflight: () => ({ ok: false, reason: "ffmpeg not found", hint: "install it" }),
  };
  for (const [args, code] of [
    [{ video: mp4, frames: dir }, "USAGE"],
    [{ video: gif }, "BAD_FIELD"],
    [{ video: join(dir, "none.mp4") }, "NOT_FOUND"],
    [{ video: mp4, deps: noFfmpeg }, "NO_FFMPEG"],
  ])
    assert.throws(
      () => importClip(root, { characterId: "hero", actionId: "walk", now: NOW, ...args }),
      (e) => e.code === code,
      code,
    );
  assert.deepEqual(listTakes(root), []);
});

test("a real clip imports end to end", { skip: !ffmpegPreflight().ok && "no ffmpeg" }, () => {
  const { root } = makeRepo("ss-imp-real-");
  const video = makeClip(join(makeTempDir("ss-imp-real-clip-"), "walk.mp4"));
  const r = importClip(root, { characterId: "hero", actionId: "walk", video, now: NOW });
  assert.ok(r.rawCount >= 11 && r.rawCount <= 13, `raw ${r.rawCount}`);
  assert.ok(Math.abs(r.sourceFps - 12) < 0.01, `fps ${r.sourceFps}`);
});

const hasGit = spawnSync("git", ["--version"], { windowsHide: true }).status === 0;
test("the scratch harness project is a real git repo with an ignored store, a game dir and one take", {
  skip: !hasGit && "no git",
}, () => {
  const dir = join(makeTempDir("ss-scratch-"), "repo");
  const { root } = makeScratchRepo(dir, { count: 4, size: 32 });
  assert.equal(
    readFileSync(join(dir, "game", "project.godot"), "utf8").startsWith("config_version=5"),
    true,
  );
  assert.deepEqual(
    listTakes(root).map((t) => t.frameCount),
    [4],
  );
});
