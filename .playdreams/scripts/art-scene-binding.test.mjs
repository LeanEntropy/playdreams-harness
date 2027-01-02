import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseAssignments,
  parseExtResources,
  parsePreloadDefaults,
  resPathToFile,
  scriptPropertyBindings,
  symbolInitializer,
} from "./art-scene-binding.mjs";

const SCENE = `[gd_scene load_steps=4 format=3 uid="uid://abc"]

[ext_resource type="Script" path="res://scripts/tile.gd" id="1_scr"]
[ext_resource type="Texture2D" uid="uid://x" path="res://art/tile-body.png" id="2_body"]
[ext_resource type="Texture2D" path="res://art/greybox/tile-face.png" id="3_face"]

[node name="Tile" type="Node2D"]
script = ExtResource("1_scr")
tile_body = ExtResource("2_body")
tile_face = ExtResource("3_face")
symbols = [ExtResource("2_body"), ExtResource("3_face")]
modulate = Color(1, 1, 1, 1)
`;

test("ext_resource ids resolve to their paths (uid attribute does not confuse it)", () => {
  const res = parseExtResources(SCENE);
  assert.equal(res.get("2_body").path, "res://art/tile-body.png");
  assert.equal(res.get("3_face").path, "res://art/greybox/tile-face.png");
  assert.equal(res.get("1_scr").type, "Script");
});

test("assignments resolve to the files the SCENE actually loads", () => {
  const a = parseAssignments(SCENE);
  const byProp = Object.fromEntries(a.map((x) => [x.property, x.resourcePaths]));
  assert.deepEqual(byProp.tile_body, ["res://art/tile-body.png"]);
  assert.deepEqual(byProp.tile_face, ["res://art/greybox/tile-face.png"]);
  // An array export binds several files through ONE property.
  assert.deepEqual(byProp.symbols, ["res://art/tile-body.png", "res://art/greybox/tile-face.png"]);
});

test("a non-resource assignment is not a binding", () => {
  const props = parseAssignments(SCENE).map((a) => a.property);
  assert.ok(!props.includes("modulate"), "Color(...) references no resource");
});

test("section headers are never read as assignments", () => {
  const props = parseAssignments(SCENE).map((a) => a.property);
  assert.ok(!props.some((p) => p.startsWith("gd_scene") || p.startsWith("ext_resource")));
});

test("a preload default on the export IS a binding (no scene required)", () => {
  const gd = `extends Node2D

## @art-slot entity=tile piece=tile-shadow
@export var tile_shadow: Texture2D = preload("res://art/tile-shadow.png")

## @art-slot entity=tile piece=symbols
@export var symbols: Array[Texture2D] = [preload("res://art/a.png"), preload("res://art/b.png")]
`;
  const d = parsePreloadDefaults(gd);
  assert.deepEqual(d.get("tile_shadow"), ["res://art/tile-shadow.png"]);
  assert.deepEqual(d.get("symbols"), ["res://art/a.png", "res://art/b.png"]);
});

test("an export with NO default yields no preload binding — that is the orphan case", () => {
  const gd = `@export var tile_shadow: Texture2D\n`;
  assert.equal(parsePreloadDefaults(gd).size, 0);
});

test("resPathToFile strips the res:// scheme", () => {
  assert.equal(resPathToFile("res://art/x.png"), "art/x.png");
  assert.equal(resPathToFile(null), "");
});

// ── Code assignment (the false positive found on the real proof build) ───────
// `hud.gd` assigns a slot's exported property from a const dictionary of preloads. That is a
// normal Godot pattern for N buttons sharing one component, and it read as an ORPHAN.

const HUD = `extends Control

const ICON_TEXTURES: Dictionary = {
	"back": preload("res://assets/button-icon_00.png"),
	"settings": preload("res://assets/button-icon_01.png"),
	"tool_left": preload("res://assets/button-icon_02.png"),
	"tool_centre": preload("res://assets/button-icon_00.png"),
}

func _add(icon_key: String) -> void:
	var btn: ActionButton = ActionButton.new()
	btn.icon_texture = ICON_TEXTURES.get(icon_key, null)
`;

test("a const dictionary of preloads assigned at runtime binds to ALL its files", () => {
  const b = scriptPropertyBindings(HUD, ["icon_texture"]);
  const got = b.get("icon_texture");
  assert.equal(got.resolvable, true);
  assert.deepEqual(got.paths.sort(), [
    "res://assets/button-icon_00.png",
    "res://assets/button-icon_01.png",
    "res://assets/button-icon_02.png",
  ]);
});

test("symbolInitializer spans a multi-line dictionary until its braces balance", () => {
  const init = symbolInitializer(HUD, "ICON_TEXTURES");
  assert.match(init, /button-icon_00/);
  assert.match(init, /tool_centre/);
  assert.ok(!init.includes("func _add"), "it must stop at the end of the initializer");
});

test("a direct preload on the right-hand side binds without a symbol hop", () => {
  const src = `func _f() -> void:\n\tbtn.icon_texture = preload("res://art/direct.png")\n`;
  assert.deepEqual(scriptPropertyBindings(src, ["icon_texture"]).get("icon_texture").paths, [
    "res://art/direct.png",
  ]);
});

test("a setter body alone does NOT make a property resolvable", () => {
  // The Godot setter assigns the backing var from `value` — inherently unresolvable. On its own it
  // must not vouch for the property; art-wired then reports binding-unresolvable, not bound.
  const onlySetter = `@export var icon_texture: Texture2D = null:
	set(value):
		icon_texture = value
`;
  const got = scriptPropertyBindings(onlySetter, ["icon_texture"]);
  assert.equal(got.get("icon_texture")?.resolvable, false);
});

test("a setter body does not SUPPRESS a real assignment elsewhere in the file", () => {
  const both = `@export var icon_texture: Texture2D = null:
	set(value):
		icon_texture = value

func _f() -> void:
	icon_texture = preload("res://art/real.png")
`;
  const got = scriptPropertyBindings(both, ["icon_texture"]);
  assert.equal(got.resolvable ?? got.get("icon_texture").resolvable, true);
  assert.deepEqual(got.get("icon_texture").paths, ["res://art/real.png"]);
});

test("a computed path is UNRESOLVABLE, never guessed bound", () => {
  const computed = `func _f(n: int) -> void:\n\ticon_texture = load("res://art/icon_%d.png" % n)\n`;
  const got = scriptPropertyBindings(computed, ["icon_texture"]);
  assert.equal(got.get("icon_texture").resolvable, false, "an interpolated path names no file");
});

test("a DECLARATION is not an assignment", () => {
  const decl = `@export var icon_texture: Texture2D\nvar other = 1\n`;
  assert.equal(scriptPropertyBindings(decl, ["icon_texture"]).size, 0);
});
