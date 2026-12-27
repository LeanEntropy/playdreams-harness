#!/usr/bin/env node
// Prove the Godot export plays. It copies EXACTLY what the adapter placed in the game — every file of
// <gameDir>/art/sprites/<character>/ — into a throwaway Godot project in the project tmp dir, runs Godot's
// import pass, then plays the named animation on a built-in AnimatedSprite2D, headless, at a fixed 60
// ticks per second for two full loops. The game itself is never written to. What Godot reports is
// checked against the neutral sheet in the store: every play position present, textured and shown,
// the sheet's speed and loop, at least one completed loop, no engine error, and the completion marker.
//
//   node .playdreams/scripts/sprite-studio-godot-proof.mjs --character hero --action walk [--repo <root>] [--keep]
import "./lib/script-run.mjs";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { importArgs, scanForErrors } from "./run-smoke.mjs";
import { godotSpritesRel } from "./sprite-studio-emit-godot.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { readSheet } from "./sprite-studio-sheet.mjs";
import { absent, EXIT, line, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "sprite-studio-godot-proof";
const TICKS_PER_SECOND = 60;
const T = "\t";

export const projectGodot = () =>
  [
    "config_version=5",
    "",
    "[application]",
    "",
    'config/name="sprite-studio-proof"',
    'run/main_scene="res://proof.tscn"',
    "",
  ].join("\n");

export const proofScene = () =>
  [
    "[gd_scene load_steps=2 format=3]",
    "",
    '[ext_resource type="Script" path="res://proof.gd" id="1"]',
    "",
    '[node name="Proof" type="Node2D"]',
    'script = ExtResource("1")',
    "",
  ].join("\n");

export function proofScript({ tresRes, animation, ticks }) {
  return [
    "extends Node2D",
    "",
    `const ANIM := &"${animation}"`,
    `const TICKS := ${ticks}`,
    "",
    "var _sprite: AnimatedSprite2D",
    "var _seen := {}",
    "var _ticks := 0",
    "var _loops := 0",
    "",
    "",
    "func _ready() -> void:",
    `${T}_sprite = AnimatedSprite2D.new()`,
    `${T}_sprite.sprite_frames = load("${tresRes}")`,
    `${T}add_child(_sprite)`,
    `${T}_sprite.animation_looped.connect(_on_looped)`,
    `${T}_sprite.play(ANIM)`,
    "",
    "",
    "func _on_looped() -> void:",
    `${T}_loops += 1`,
    "",
    "",
    "func _process(_delta: float) -> void:",
    `${T}_ticks += 1`,
    `${T}_seen[_sprite.frame] = true`,
    `${T}if _ticks < TICKS:`,
    `${T}${T}return`,
    `${T}var frames: SpriteFrames = _sprite.sprite_frames`,
    `${T}var textured := 0`,
    `${T}for i in frames.get_frame_count(ANIM):`,
    `${T}${T}if frames.get_frame_texture(ANIM, i) != null:`,
    `${T}${T}${T}textured += 1`,
    `${T}var report := "[SPRITE-PROOF] frames=%d textured=%d distinct=%d speed=%.3f loop=%s loops=%d"`,
    `${T}print(report % [frames.get_frame_count(ANIM), textured, _seen.size(), frames.get_animation_speed(ANIM), str(frames.get_animation_loop(ANIM)), _loops])`,
    `${T}get_tree().quit()`,
    "",
  ].join("\n");
}

/** Two full loops of the play order, plus half a second so the second wrap is observed. */
export const ticksFor = (positions, fps) =>
  Math.ceil((positions / fps) * TICKS_PER_SECOND * 2) + TICKS_PER_SECOND / 2;

export const runArgs = (dir, ticks) => [
  "--headless",
  "--path",
  dir,
  "--fixed-fps",
  String(TICKS_PER_SECOND),
  "--quit-after",
  String(ticks + 600),
];

export function parseProofLine(output) {
  const m =
    /\[SPRITE-PROOF\] frames=(\d+) textured=(\d+) distinct=(\d+) speed=([0-9.]+) loop=(true|false) loops=(\d+)/.exec(
      String(output),
    );
  if (!m) return null;
  return {
    frames: Number(m[1]),
    textured: Number(m[2]),
    distinct: Number(m[3]),
    speed: Number(m[4]),
    loop: m[5] === "true",
    loops: Number(m[6]),
  };
}

export function proofVerdict({ expected, output, exitCode }) {
  const fail = (reason) => verdict({ status: "fail", reason });
  const errors = scanForErrors(output);
  if (errors.length) return fail(`Godot reported: ${errors[0]}`);
  // A non-zero exit (or a timeout, which leaves exitCode null) is a FAILED run — never a pass, even if
  // a marker line slipped out before Godot fell over.
  if (exitCode !== 0)
    return fail(`Godot exited ${exitCode === null ? "with no status (timeout?)" : exitCode}`);
  const got = parseProofLine(output);
  if (!got) return fail(`the proof scene never reported (exit ${exitCode})`);
  if (got.frames !== expected.positions)
    return fail(`Godot read ${got.frames} of ${expected.positions} play positions`);
  if (got.textured !== expected.positions)
    return fail(`${expected.positions - got.textured} position(s) have no texture from the sheet`);
  if (got.distinct !== expected.positions)
    return fail(
      `AnimatedSprite2D showed ${got.distinct} of ${expected.positions} positions while playing`,
    );
  if (Math.abs(got.speed - expected.fps) > 0.001)
    return fail(`speed is ${got.speed}, the sheet says ${expected.fps}`);
  if (got.loop !== expected.loop)
    return fail(`loop is ${got.loop}, the sheet says ${expected.loop}`);
  if (expected.loop && got.loops < 1) return fail("the animation never completed a loop");
  return verdict({
    status: "pass",
    checked: got.distinct,
    of: expected.positions,
    unit: "play position(s) loaded, textured and shown",
  });
}

const LATE = "Godot did not finish in time, so nothing was judged";

function godot(spawnFn, bin, args) {
  const r = spawnFn(bin, args, {
    encoding: "utf8",
    timeout: timeLimits().startMs,
    windowsHide: true,
  });
  return { error: r.error, exitCode: r.status, output: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

export function runProof({ repoRoot, characterId, actionId, keep = false, deps = {} }) {
  let sheet;
  try {
    sheet = readSheet(storeRoot(repoRoot), { characterId, actionId });
  } catch (e) {
    // A stored sheet that will not read (BAD_SHEET: corrupt/invalid neutral JSON) is a broken exported
    // contract, NOT an absence — collapsing it to `absent` would hide a real corruption behind
    // "nothing exported". A corrupt contract fails the proof.
    return {
      verdict: verdict({
        status: "fail",
        reason: `the stored sprite sheet is unreadable or corrupt: ${e.message}`,
      }),
    };
  }
  if (!sheet)
    return { verdict: absent(`no sprite sheet for ${characterId}/${actionId} in the store`) };
  if (sheet.stale)
    return {
      verdict: absent(
        `the sprite sheet for ${characterId}/${actionId} is stale; rebuild and re-export`,
      ),
    };
  const rel = godotSpritesRel(characterId);
  const source = join(resolveGameRoot(repoRoot), rel);
  if (!existsSync(join(source, `${characterId}.tres`)))
    return {
      verdict: absent(
        `nothing exported at res://${rel}/${characterId}.tres; export to Godot first`,
      ),
    };
  const expected = {
    positions: sheet.meta.order.length,
    fps: sheet.meta.fps,
    loop: sheet.meta.loop,
  };
  const ticks = ticksFor(expected.positions, expected.fps);
  const bin = deps.godotBin ?? process.env.GODOT_BIN ?? "godot";
  const spawnFn = deps.spawn ?? spawnSync;
  const dir = makeProjectTempDir("ss-godot-proof-");
  try {
    writeFileSync(join(dir, "project.godot"), projectGodot());
    writeFileSync(join(dir, "proof.tscn"), proofScene());
    writeFileSync(
      join(dir, "proof.gd"),
      proofScript({ tresRes: `res://${rel}/${characterId}.tres`, animation: actionId, ticks }),
    );
    mkdirSync(join(dir, rel), { recursive: true });
    for (const name of readdirSync(source))
      if (!name.startsWith(".")) copyFileSync(join(source, name), join(dir, rel, name));
    const imported = godot(spawnFn, bin, importArgs(dir));
    if (imported.error) {
      // A missing executable or a time limit is unverifiable: nothing was looked at. Any other spawn
      // failure (a crash, a permissions error) is a real FAIL.
      if (imported.error.code === "ENOENT")
        return { verdict: unverifiable(`no Godot executable at "${bin}"; set GODOT_BIN`) };
      if (imported.error.code === "ETIMEDOUT") return { verdict: unverifiable(LATE) };
      return {
        verdict: verdict({
          status: "fail",
          reason: `the Godot import pass failed to run: ${imported.error.code ?? imported.error.message}`,
        }),
      };
    }
    const run = godot(spawnFn, bin, runArgs(dir, ticks));
    if (run.error?.code === "ETIMEDOUT") return { verdict: unverifiable(LATE) };
    return {
      verdict: proofVerdict({
        expected,
        output: `${imported.output}\n${run.output}`,
        exitCode: run.exitCode,
      }),
      projectDir: keep ? dir : undefined,
    };
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : undefined);
  const characterId = flag("--character");
  const actionId = flag("--action");
  if (!characterId || !actionId) {
    console.error(
      `usage: node .playdreams/scripts/${TOOL}.mjs --character <id> --action <id> [--repo <root>] [--keep]`,
    );
    process.exit(1);
  }
  const harness = repoRootFrom(import.meta.url);
  loadEnvOrExit(harness); // GODOT_BIN lives in the harness project's root config, wherever the game is
  const repoRoot = flag("--repo") ? resolve(flag("--repo")) : harness;
  const r = runProof({ repoRoot, characterId, actionId, keep: argv.includes("--keep") });
  if (r.projectDir) console.log(`[${TOOL}] proof project kept at ${r.projectDir}`);
  console.log(line(TOOL, r.verdict));
  process.exit(EXIT[r.verdict.status]);
}
