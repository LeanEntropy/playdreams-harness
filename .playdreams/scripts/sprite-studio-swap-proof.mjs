#!/usr/bin/env node
// Prove §5.9 END TO END in Godot: two actions of ONE character, exported into one SpriteFrames, sit on
// the SAME foot line across an idle->walk swap. Because registration is baked (5.9), every action's
// cells are exactly the shared canvas and the AnimatedSprite2D offset is identical for both — so the
// anchor point does not move when the animation changes. The proof: (1) a PURE check that the two
// sheets carry an identical canvas, pivot and node offset (the decidable core — always run), then
// (2) if Godot is present, load the exported .tres, play the anchor, swap to the other, and assert
// both animations' frames are the shared-canvas size and neither errored. No Godot -> unverifiable,
// never faked.
//
//   node .playdreams/scripts/sprite-studio-swap-proof.mjs --character hero --anchor idle --other walk [--repo <root>]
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
import { godotSpritesRel, nodeOffset } from "./sprite-studio-emit-godot.mjs";
import { projectGodot } from "./sprite-studio-godot-proof.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { readSheet } from "./sprite-studio-sheet.mjs";
import { absent, EXIT, line, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "sprite-studio-swap-proof";
const T = "\t";

// The decidable core of "zero foot-line movement": if two actions carry an identical canvas, pivot and
// node offset AND both are baked, the anchor point cannot move when the animation swaps. Returns null
// on agreement, or a sentence naming the first disagreement.
export function canvasMismatch(a, b) {
  if (JSON.stringify(a.canvas) !== JSON.stringify(b.canvas))
    return `canvas differs: ${JSON.stringify(a.canvas)} vs ${JSON.stringify(b.canvas)}`;
  if (JSON.stringify(a.pivot) !== JSON.stringify(b.pivot))
    return "pivot differs across the actions";
  if (JSON.stringify(nodeOffset(a)) !== JSON.stringify(nodeOffset(b)))
    return "the AnimatedSprite2D offset differs across the actions";
  if (!a.registration.baked || !b.registration.baked)
    return "registration is not baked into the pixels";
  return null;
}

export const swapProofScene = () =>
  [
    "[gd_scene load_steps=2 format=3]",
    "",
    '[ext_resource type="Script" path="res://swap.gd" id="1"]',
    "",
    '[node name="Swap" type="Node2D"]',
    'script = ExtResource("1")',
    "",
  ].join("\n");

// The scene plays the anchor, swaps to the other after a settle, then reports each animation's first
// frame size. Equal sizes prove both actions were emitted on the one shared canvas.
export function swapScript({ tresRes, anchor, other }) {
  return [
    "extends Node2D",
    `const A := &"${anchor}"`,
    `const B := &"${other}"`,
    "var _sprite: AnimatedSprite2D",
    "var _phase := 0",
    "var _t := 0",
    "",
    "func _ready() -> void:",
    `${T}_sprite = AnimatedSprite2D.new()`,
    `${T}_sprite.sprite_frames = load("${tresRes}")`,
    `${T}add_child(_sprite)`,
    `${T}_sprite.play(A)`,
    "",
    "func _process(_delta: float) -> void:",
    `${T}_t += 1`,
    `${T}if _t < 40: return`,
    `${T}if _phase == 0:`,
    `${T}${T}_sprite.play(B)`,
    `${T}${T}_phase = 1`,
    `${T}${T}return`,
    `${T}var fa := _sprite.sprite_frames.get_frame_texture(A, 0)`,
    `${T}var fb := _sprite.sprite_frames.get_frame_texture(B, 0)`,
    `${T}var eq := fa.get_size() == fb.get_size()`,
    `${T}print("[SWAP-PROOF] a=%dx%d b=%dx%d equal=%s" % [fa.get_width(), fa.get_height(), fb.get_width(), fb.get_height(), str(eq)])`,
    `${T}get_tree().quit()`,
    "",
  ].join("\n");
}

export function parseSwapLine(output) {
  const m = /\[SWAP-PROOF\] a=(\d+)x(\d+) b=(\d+)x(\d+) equal=(true|false)/.exec(String(output));
  if (!m) return null;
  return { a: [+m[1], +m[2]], b: [+m[3], +m[4]], equal: m[5] === "true" };
}

export function swapVerdict({ expected, output, exitCode }) {
  const fail = (reason) => verdict({ status: "fail", reason });
  const errors = scanForErrors(output);
  if (errors.length) return fail(`Godot reported: ${errors[0]}`);
  if (exitCode !== 0)
    return fail(`Godot exited ${exitCode === null ? "with no status (timeout?)" : exitCode}`);
  const got = parseSwapLine(output);
  if (!got) return fail(`the swap scene never reported (exit ${exitCode})`);
  if (!got.equal) return fail(`the two actions' frame sizes differ: ${got.a} vs ${got.b}`);
  if (got.a[0] !== expected.width || got.a[1] !== expected.height)
    return fail(
      `played frame ${got.a} is not the shared canvas ${expected.width}x${expected.height}`,
    );
  return verdict({
    status: "pass",
    checked: 1,
    of: 1,
    unit: "idle->walk swap on one shared canvas (zero foot-line movement)",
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

export function runSwapProof({
  repoRoot,
  characterId,
  anchorAction,
  otherAction,
  keep = false,
  deps = {},
}) {
  let a;
  let b;
  try {
    a = readSheet(storeRoot(repoRoot), { characterId, actionId: anchorAction });
    b = readSheet(storeRoot(repoRoot), { characterId, actionId: otherAction });
  } catch (e) {
    return {
      verdict: verdict({ status: "fail", reason: `a stored sheet is unreadable: ${e.message}` }),
    };
  }
  if (!a || !b) return { verdict: absent("both actions must have a built sheet in the store") };
  if (a.stale || b.stale)
    return { verdict: absent("a sheet is stale; rebuild and re-export both") };
  // The decidable core, always run: identical canvas/pivot/offset means the foot line cannot move.
  const mismatch = canvasMismatch(a.meta, b.meta);
  if (mismatch) return { verdict: verdict({ status: "fail", reason: mismatch }) };

  const rel = godotSpritesRel(characterId);
  const source = join(resolveGameRoot(repoRoot), rel);
  if (!existsSync(join(source, `${characterId}.tres`)))
    return {
      verdict: absent(`nothing exported at res://${rel}/${characterId}.tres; export first`),
    };
  const bin = deps.godotBin ?? process.env.GODOT_BIN ?? "godot";
  const spawnFn = deps.spawn ?? spawnSync;
  const dir = makeProjectTempDir("ss-swap-proof-");
  try {
    // projectGodot() names proof.tscn as main; this proof's main scene is swap.tscn.
    writeFileSync(
      join(dir, "project.godot"),
      projectGodot().replace(
        'run/main_scene="res://proof.tscn"',
        'run/main_scene="res://swap.tscn"',
      ),
    );
    writeFileSync(join(dir, "swap.tscn"), swapProofScene());
    writeFileSync(
      join(dir, "swap.gd"),
      swapScript({
        tresRes: `res://${rel}/${characterId}.tres`,
        anchor: anchorAction,
        other: otherAction,
      }),
    );
    mkdirSync(join(dir, rel), { recursive: true });
    for (const name of readdirSync(source))
      if (!name.startsWith(".")) copyFileSync(join(source, name), join(dir, rel, name));
    const imported = godot(spawnFn, bin, importArgs(dir));
    if (imported.error) {
      if (imported.error.code === "ENOENT")
        return { verdict: unverifiable(`no Godot executable at "${bin}"; set GODOT_BIN`) };
      if (imported.error.code === "ETIMEDOUT") return { verdict: unverifiable(LATE) };
      return {
        verdict: verdict({
          status: "fail",
          reason: `the Godot import pass failed: ${imported.error.code}`,
        }),
      };
    }
    const run = godot(spawnFn, bin, [
      "--headless",
      "--path",
      dir,
      "--fixed-fps",
      "60",
      "--quit-after",
      "300",
    ]);
    if (run.error?.code === "ETIMEDOUT") return { verdict: unverifiable(LATE) };
    return {
      verdict: swapVerdict({
        expected: { width: a.meta.canvas.width, height: a.meta.canvas.height },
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
  const anchorAction = flag("--anchor");
  const otherAction = flag("--other");
  if (!characterId || !anchorAction || !otherAction) {
    console.error(
      `usage: node .playdreams/scripts/${TOOL}.mjs --character <id> --anchor <a> --other <b> [--repo <root>] [--keep]`,
    );
    process.exit(1);
  }
  const harness = repoRootFrom(import.meta.url);
  loadEnvOrExit(harness);
  const repoRoot = flag("--repo") ? resolve(flag("--repo")) : harness;
  const r = runSwapProof({
    repoRoot,
    characterId,
    anchorAction,
    otherAction,
    keep: argv.includes("--keep"),
  });
  if (r.projectDir) console.log(`[${TOOL}] proof project kept at ${r.projectDir}`);
  console.log(line(TOOL, r.verdict));
  process.exit(EXIT[r.verdict.status]);
}
