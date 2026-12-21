import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canvasMismatch,
  parseSwapLine,
  swapScript,
  swapVerdict,
} from "./sprite-studio-swap-proof.mjs";

// Two actions on ONE shared canvas: identical canvas, pivot, cell size and (therefore) node offset.
const meta = (over = {}) => ({
  cellWidth: 96,
  cellHeight: 96,
  pivot: { x: 0.5, y: 0.875 },
  canvas: { width: 96, height: 96, anchorType: "foot", anchorX: 48, anchorY: 84 },
  registration: { baked: true },
  ...over,
});

test("canvasMismatch is null when two actions share the canvas, pivot and offset; it names the first drift", () => {
  assert.equal(canvasMismatch(meta(), meta()), null);
  assert.match(
    canvasMismatch(meta(), meta({ canvas: { ...meta().canvas, anchorY: 80 } })),
    /canvas differs/,
  );
  assert.match(canvasMismatch(meta(), meta({ pivot: { x: 0.5, y: 0.9 } })), /pivot differs/);
  // A differing cell size moves the node offset even if the canvas record somehow matched.
  assert.match(canvasMismatch(meta(), meta({ cellWidth: 64 })), /offset differs/);
  assert.match(canvasMismatch(meta(), meta({ registration: { baked: false } })), /not baked/);
});

test("swapScript loads the .tres, plays the anchor then swaps, and reports frame sizes; tabs only", () => {
  const gd = swapScript({
    tresRes: "res://art/sprites/hero/hero.tres",
    anchor: "idle",
    other: "walk",
  });
  for (const s of [
    'load("res://art/sprites/hero/hero.tres")',
    'const A := &"idle"',
    'const B := &"walk"',
    "_sprite.play(A)",
    "_sprite.play(B)",
    "get_frame_texture(A, 0)",
    "[SWAP-PROOF]",
  ])
    assert.ok(gd.includes(s), s);
  assert.equal(/^ {2,}\S/m.test(gd), false, "GDScript indentation is tabs only");
});

test("swapVerdict passes only on equal shared-canvas frames, a clean log and a zero exit", () => {
  const ok = "Godot Engine v4.6\n[SWAP-PROOF] a=96x96 b=96x96 equal=true\n";
  const expected = { width: 96, height: 96 };
  assert.equal(parseSwapLine(ok).equal, true);
  assert.equal(swapVerdict({ expected, output: ok, exitCode: 0 }).status, "pass");
  for (const [label, output, exit] of [
    ["unequal sizes", "[SWAP-PROOF] a=96x96 b=64x64 equal=false\n", 0],
    ["wrong canvas", "[SWAP-PROOF] a=64x64 b=64x64 equal=true\n", 0],
    ["engine error", `${ok}SCRIPT ERROR: boom\n`, 0],
    ["no marker", "Godot Engine v4.6\n", 0],
    ["non-zero exit", ok, 1],
    ["timeout", ok, null],
  ])
    assert.equal(swapVerdict({ expected, output, exitCode: exit }).status, "fail", label);
});
