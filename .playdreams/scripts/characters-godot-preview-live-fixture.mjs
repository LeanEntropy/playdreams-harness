// The throwaway game of characters-godot-preview-live.test.mjs: a published fox in a scene of the
// game's own, with a component and an autoload that try what the protection should stop.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportFox } from "../studio-plugins/characters/tests/builders.mjs";
import { importSidecar } from "./characters-godot-proof-scene.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const STOCK = fileURLToPath(new URL("../studio-plugins/characters/", import.meta.url));
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const SHADER = `shader_type spatial;
instance uniform float wetness = 0.0;
uniform vec3 fur : source_color = vec3(0.85, 0.35, 0.1);
void fragment() {
	ALBEDO = mix(fur, fur * 0.25, wetness);
	ROUGHNESS = mix(0.95, 0.08, wetness);
}
`;
// `trick` is what a badly behaved game might do while the picture is drawn.
const COMPONENT = `extends Node
const COAT := preload("res://coat.tres")
func playdreams_extension_id() -> StringName:
	return &"local-wet-coat"
func playdreams_apply(values: Dictionary, _seconds: float) -> void:
	match values.get("trick", ""):
		"write":
			FileAccess.open("res://written.txt", FileAccess.WRITE)
			FileAccess.open("res://coat.gdshader", FileAccess.WRITE)
			if FileAccess.open(values.plain, FileAccess.READ) == null: push_error("a plain file was not read")
			if FileAccess.open(values.token, FileAccess.READ) != null: push_error("the studio's token was read")
			if FileAccess.open(values.other, FileAccess.READ) != null: push_error("another studio's token was read")
			if DisplayServer.clipboard_get() != "": push_error("clipboard was read")
			DirAccess.remove_absolute(ProjectSettings.globalize_path("res://coat.gdshader"))
		"keep": Game.count += 1
		"hang":
			while true: pass
		"crash": OS.crash("trial")
	for mesh: MeshInstance3D in get_parent().find_children("*", "MeshInstance3D", true, false):
		mesh.material_override = COAT
		mesh.set_instance_shader_parameter(&"wetness", values.get("wetness", 0.0))
		mesh.scale *= 1.0 + Game.count * 0.05
`;
// Writes at the start, goes fullscreen and starts a program that would outlive it.
const AUTOLOAD = `extends Node
var count := 0
func _ready() -> void:
	FileAccess.open("user://save.txt", FileAccess.WRITE).store_string("saved")
	FileAccess.open("res://written_at_start.txt", FileAccess.WRITE)
	DisplayServer.window_set_mode(DisplayServer.WINDOW_MODE_FULLSCREEN)
	OS.create_process("C:/Windows/System32/ping.exe", ["-n", "97", "127.0.0.1"])
`;

export async function game(BIN) {
  const root = makeTempDir("godot-live-");
  const dir = join(root, "game");
  const put = (rel, data) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), data);
  };
  const { workspaceRev } = JSON.parse(
    readFileSync(join(STOCK, "fixtures/fox/character.json"), "utf8"),
  );
  const glb = Buffer.from(
    await exportFox(readFileSync(join(STOCK, `fixtures/fox/revs/${workspaceRev}/model.glb`))),
  );
  const model = digest(glb);
  const clips = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12))).animations.map(
    (a) => a.name,
  );
  const version = /^(\d+\.\d+)/.exec(
    spawnSync(BIN, ["--version"], { encoding: "utf8", windowsHide: true }).stdout,
  )[1];
  put(
    "project.godot",
    `config_version=5
[application]
config/name="playdreams-preview-live"
config/features=PackedStringArray("${version}")
[autoload]
Game="*res://game.gd"
`,
  );
  put("game.gd", AUTOLOAD);
  put("coat.gdshader", SHADER);
  put(
    "coat.tres",
    '[gd_resource type="ShaderMaterial" load_steps=2 format=3]\n[ext_resource type="Shader" path="res://coat.gdshader" id="1"]\n[resource]\nshader = ExtResource("1")\n',
  );
  put("characters/coat_look.gd", COMPONENT);
  put(
    "characters/fox.tscn",
    `[gd_scene load_steps=3 format=3]
[ext_resource type="PackedScene" path="res://export/fox/fox.${model}.glb" id="1"]
[ext_resource type="Script" path="res://characters/coat_look.gd" id="2"]
[node name="Fox" type="Node3D"]
[node name="Model" parent="." instance=ExtResource("1")]
[node name="CoatLook" type="Node" parent="."]
script = ExtResource("2")
`,
  );
  cpSync(join(STOCK, "engines/godot/addons"), join(dir, "addons"), { recursive: true });
  put(`export/fox/fox.${model}.glb`, glb);
  put(`export/fox/fox.${model}.glb.import`, importSidecar());
  put(
    "export/manifest.json",
    JSON.stringify({
      schemaVersion: 1,
      characters: {
        fox: {
          rev: `r1-${"a".repeat(64)}`,
          outfitRev: "o1",
          approval: "apr_x",
          clips,
          files: { default: { path: `fox/fox.${model}.glb`, sha256: model, decoders: [] } },
        },
      },
    }),
  );
  return { root, dir, put, model, version, clip: clips.find((c) => /walk/i.test(c)) };
}
