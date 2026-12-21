import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { exportGodot } from "./sprite-studio-export-godot.mjs";
import {
  parseProofLine,
  proofScript,
  proofVerdict,
  runArgs,
  runProof,
  ticksFor,
} from "./sprite-studio-godot-proof.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const EXPECT = { positions: 5, fps: 8, loop: true };
const out = (
  { frames = 5, textured = 5, distinct = 5, speed = "8.000", loop = "true", loops = 1 } = {},
  extra = "",
) =>
  `Godot Engine v4.7\n${extra}[SPRITE-PROOF] frames=${frames} textured=${textured} distinct=${distinct} speed=${speed} loop=${loop} loops=${loops}\n`;

test("the proof scene loads the exported .tres on a built-in AnimatedSprite2D and reports what Godot read", () => {
  const gd = proofScript({
    tresRes: "res://art/sprites/hero/hero.tres",
    animation: "walk",
    ticks: 90,
  });
  for (const s of [
    'load("res://art/sprites/hero/hero.tres")',
    "AnimatedSprite2D.new()",
    'const ANIM := &"walk"',
    "animation_looped.connect",
    "get_animation_speed(ANIM)",
    "get_animation_loop(ANIM)",
    "[SPRITE-PROOF]",
  ])
    assert.ok(gd.includes(s), s);
  assert.equal(/^ {2,}\S/m.test(gd), false, "GDScript indentation is tabs only");
  assert.equal(gd.includes('preload("res://scripts'), false, "no game script is involved");
});

test("the run lasts two full loops at 60 ticks per second, plus a margin", () => {
  assert.equal(ticksFor(6, 8), 120);
  assert.deepEqual(runArgs("/p", 120), [
    "--headless",
    "--path",
    "/p",
    "--fixed-fps",
    "60",
    "--quit-after",
    "720",
  ]);
});

test("pass needs every position, textured and shown, the sheet's speed and loop, a looped run and a clean log", () => {
  assert.deepEqual(parseProofLine(out()), {
    frames: 5,
    textured: 5,
    distinct: 5,
    speed: 8,
    loop: true,
    loops: 1,
  });
  assert.equal(proofVerdict({ expected: EXPECT, output: out(), exitCode: 0 }).status, "pass");
  for (const [label, output] of [
    ["missing frames", out({ frames: 4, textured: 4, distinct: 4 })],
    ["untextured", out({ textured: 3 })],
    ["never animated", out({ distinct: 1 })],
    ["wrong speed", out({ speed: "12.000" })],
    ["wrong loop", out({ loop: "false" })],
    ["never looped", out({ loops: 0 })],
    ["parse error", out({}, "SCRIPT ERROR: Parse Error: x\n")],
    ["no marker", "Godot Engine v4.7\n"],
  ])
    assert.equal(proofVerdict({ expected: EXPECT, output, exitCode: 0 }).status, "fail", label);
  // A non-zero exit (or a timeout, exitCode null) FAILS even with a clean marker — the run did not
  // complete cleanly, and exit code is not something a marker line can paper over.
  assert.equal(
    proofVerdict({ expected: EXPECT, output: out(), exitCode: 1 }).status,
    "fail",
    "non-zero exit",
  );
  assert.equal(
    proofVerdict({ expected: EXPECT, output: out(), exitCode: null }).status,
    "fail",
    "timeout (null exit)",
  );
});

test("nothing exported is absent; no Godot binary is unverifiable — neither is a pass", () => {
  const { repo, root } = makeRepo("ss-proof-refuse-");
  importFixtureTake(root, { count: 8, size: 96 });
  const gameRoot = join(repo, "game");
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  assert.equal(
    runProof({ repoRoot: repo, characterId: "hero", actionId: "walk" }).verdict.status,
    "absent",
  );
  const rev = () => readCharacter(root, "hero").rev;
  const base = { characterId: "hero", actionId: "walk" };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames: [1, 2, 2, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(),
    now: NOW,
  });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev(), now: NOW });
  buildSheet(root, { ...base, ifMatchRev: rev(), now: NOW });
  exportGodot(root, { ...base, gameRoot, ifMatchRev: rev(), now: NOW });
  const r = runProof({
    repoRoot: repo,
    characterId: "hero",
    actionId: "walk",
    deps: { godotBin: join(repo, "no-such-godot") },
  });
  assert.equal(r.verdict.status, "unverifiable");
});

test("a corrupt exported sheet is a FAIL, never absence", () => {
  const { repo, root } = makeRepo("ss-proof-corrupt-");
  importFixtureTake(root, { count: 8, size: 96 });
  const gameRoot = join(repo, "game");
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  const rev = () => readCharacter(root, "hero").rev;
  const base = { characterId: "hero", actionId: "walk" };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames: [1, 2, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(),
    now: NOW,
  });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev(), now: NOW });
  buildSheet(root, { ...base, ifMatchRev: rev(), now: NOW });
  exportGodot(root, { ...base, gameRoot, ifMatchRev: rev(), now: NOW });
  // Corrupt the stored neutral metadata in the store; the .tres still sits in the game dir.
  writeFileSync(paths(root).sheetMeta("hero", "walk"), "{ not json");
  const v = runProof({ repoRoot: repo, characterId: "hero", actionId: "walk" }).verdict;
  assert.equal(v.status, "fail");
});

test("a non-ENOENT Godot spawn failure is a FAIL; only a missing executable is unverifiable", () => {
  const { repo, root } = makeRepo("ss-proof-spawn-");
  importFixtureTake(root, { count: 8, size: 96 });
  const gameRoot = join(repo, "game");
  mkdirSync(gameRoot, { recursive: true });
  writeFileSync(join(gameRoot, "project.godot"), "config_version=5\n");
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "game" }));
  const rev = () => readCharacter(root, "hero").rev;
  const base = { characterId: "hero", actionId: "walk" };
  saveSelection(root, {
    ...base,
    takeId: "t-001",
    frames: [1, 2, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(),
    now: NOW,
  });
  approveClean(root, { ...base, takeId: "t-001", ifMatchRev: rev(), now: NOW });
  buildSheet(root, { ...base, ifMatchRev: rev(), now: NOW });
  exportGodot(root, { ...base, gameRoot, ifMatchRev: rev(), now: NOW });
  const run = (spawn) =>
    runProof({ repoRoot: repo, characterId: "hero", actionId: "walk", deps: { spawn } }).verdict
      .status;
  assert.equal(
    run(() => ({ error: { code: "EACCES", message: "denied" }, status: null })),
    "fail",
  );
  assert.equal(
    run(() => ({ error: { code: "ENOENT" }, status: null })),
    "unverifiable",
  );
});
