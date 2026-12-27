import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCanonicalTree } from "./figma-canonical.mjs";
import { emitTscn, GODOT_CAPS } from "./figma-emit-godot.mjs";
import { planTree } from "./figma-plan.mjs";
import { FRAME, layer, solid } from "./figma-testkit.mjs";

const emit = (frame, opts = {}) =>
  emitTscn(planTree(buildCanonicalTree(frame), GODOT_CAPS), { sceneName: "main_menu", ...opts });
const scene = emit(FRAME);
const nodeOf = (tscn, name) => {
  const start = tscn.indexOf(`[node name="${name}"`);
  assert.ok(start >= 0, `${name} missing`);
  return tscn.slice(start, tscn.indexOf("\n\n", start));
};
const root = (children, props) => layer("FRAME", "Root", [0, 0, 400, 300], { children, ...props });

test("nested layers get offsets from their own parent", () => {
  const body = nodeOf(scene, "Body");
  assert.match(body, /parent="Card\/Clip\/Inner_Panel"/);
  assert.match(body, /offset_left = 30\noffset_top = 20\n/);
});

test("the frame is the full-rect scene root and constraints become anchors", () => {
  assert.match(nodeOf(scene, "main_menu"), /anchors_preset = 15/);
  const badge = nodeOf(scene, "Sale_Badge");
  assert.match(badge, /anchor_left = 1\nanchor_right = 1\noffset_left = -220/);
  assert.match(badge, /rotation = 0\.261799/); // 15 degrees clockwise
  assert.match(nodeOf(scene, "Flipped"), /scale = Vector2\(1, -1\)/);
});

test("auto-layout frames use real containers; floating layers stay outside the box", () => {
  assert.match(nodeOf(scene, "Coins"), /type="PanelContainer"/);
  assert.match(nodeOf(scene, "Coin"), /parent="Top_Bar\/Layout\/Coins\/Layout"/);
  assert.match(nodeOf(scene, "Slot_A"), /size_flags_horizontal = 3/);
  assert.match(nodeOf(scene, "Dot"), /parent="Buttons\/Layout\/Row"/);
});

test("opacity, zero opacity, visibility, corners, stroke, shadow and clipping are written", () => {
  assert.match(nodeOf(scene, "Inner_Panel"), /modulate = Color\(1, 1, 1, 0\.5\)/);
  assert.match(nodeOf(scene, "Hidden"), /visible = false/);
  assert.match(nodeOf(scene, "Clip"), /clip_children = 2/);
  assert.match(scene, /corner_radius_top_left = 40/);
  assert.match(scene, /expand_margin_left = 10/);
  assert.match(scene, /shadow_offset = Vector2\(0, 16\)/);
  const ghost = layer("RECTANGLE", "Ghost", [0, 0, 9, 9], { opacity: 0, fills: [solid(1, 1, 1)] });
  assert.match(nodeOf(emit(root([ghost])), "Ghost"), /modulate = Color\(1, 1, 1, 0\)/);
});

test("image fills are scaled the way Figma scales them", () => {
  const files = new Map([["fill:1a", "res://x/_1a.png"]]);
  const img = (scaleMode) =>
    layer("RECTANGLE", scaleMode, [0, 0, 9, 9], {
      fills: [{ type: "IMAGE", scaleMode, imageRef: "1a" }],
    });
  const tscn = emit(root([img("FILL"), img("FIT"), img("STRETCH")]), { files });
  assert.match(nodeOf(tscn, "FILL"), /stretch_mode = 6/);
  assert.match(nodeOf(tscn, "FIT"), /stretch_mode = 5/);
  assert.match(nodeOf(tscn, "STRETCH"), /stretch_mode = 0/);
});

test("Figma text and names cannot break out of the scene file", () => {
  const evil = '"]\n[node name="PWNED" type="Node"]';
  const t = layer("TEXT", evil, [0, 0, 9, 9], { characters: evil, style: { fontFamily: evil } });
  const tscn = emit(root([t, layer("RECTANGLE", evil, [0, 0, 9, 9])]), { fonts: new Map() });
  assert.doesNotMatch(tscn, /^\[node name="PWNED"/m);
  assert.equal(tscn.match(/^\[node /gm).length, 3);
});
