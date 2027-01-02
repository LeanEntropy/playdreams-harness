import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scaffoldFromTscn } from "./ui-spec-scaffold.mjs";

const ENGINE = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "engine-maps", "godot.json"),
    "utf8",
  ),
);

const TSCN = `[gd_scene load_steps=2 format=3]
[sub_resource type="StyleBoxFlat" id="s1"]
bg_color = Color(0.1, 0.1, 0.1, 1)
[node name="PauseScreen" type="CanvasLayer"]
[node name="ColorRect" type="ColorRect" parent="."]
color = Color(0, 0, 0, 0.5)
[node name="Panel" type="PanelContainer" parent="."]
[node name="VBox" type="VBoxContainer" parent="Panel"]
[node name="Title" type="Label" parent="Panel/VBox"]
text = "Paused"
[node name="Resume" type="Button" parent="Panel/VBox"]
text = "Resume"
`;

test("scaffoldFromTscn turns a .tscn node tree into a SEMANTIC skeleton (best-effort)", () => {
  const out = scaffoldFromTscn(TSCN, ENGINE);
  // CanvasLayer root -> screen type hint (not an element)
  assert.equal(out.type, "overlay");
  // top-level = root's children, with Godot types reverse-mapped to semantic nodes
  const panel = out.elements.find((e) => e.id === "panel");
  assert.equal(panel.node, "panel");
  const vbox = panel.children.find((e) => e.id === "v_box");
  assert.equal(vbox.node, "vstack");
  const title = vbox.children.find((e) => e.node === "text");
  assert.equal(title.text, "Paused");
  assert.equal(vbox.children.find((e) => e.node === "button").text, "Resume");
  // it labels itself a scaffold to review (never claims to be a faithful decompile)
  assert.ok(out.warnings.some((w) => /scaffold|verify|review/i.test(w)));
});

test("an unmapped Godot type degrades to a 'box' with a warning, not a crash", () => {
  const t = `[node name="Root" type="CanvasLayer"]
[node name="Weird" type="GraphEdit" parent="."]
`;
  const out = scaffoldFromTscn(t, ENGINE);
  assert.equal(out.elements[0].node, "box");
  assert.ok(out.warnings.some((w) => /GraphEdit|unmapped/i.test(w)));
});
