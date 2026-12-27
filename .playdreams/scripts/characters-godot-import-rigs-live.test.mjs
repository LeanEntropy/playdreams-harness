// LIVE proof on a small rig under a x100 armature: looping clips, whose names Godot shortens, keep their
// small body movements too, with no more keys than they need. What the import script cannot match is
// named in a warning. Opt-in: PD_GODOT_LIVE=1 and GODOT_BIN; unasked it SKIPS, asked without an engine
// it FAILS.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importSidecar } from "./characters-godot-proof-scene.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const { bin: BIN, skip } = liveGodot();
const ADDONS = fileURLToPath(
  new URL("../studio-plugins/characters/engines/godot/addons", import.meta.url),
);

const FPS = 30;
const TIMES = Array.from({ length: 2 * FPS + 1 }, (_, i) => i / FPS);
const WIDTH = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 };
/** The hips sway 2 cm and the root walks 3 m, both in the rig's unit (1/100 of a metre each). */
const hips = (t) => [
  0.0001 * Math.sin(Math.PI * 2 * t),
  0.01 + 0.0002 * Math.sin(Math.PI * 4 * t),
  0,
];
const root = (t) => [0, 0, 0.015 * t];
const chest = (t) => [0, 0.003 + 0.0001 * Math.sin(Math.PI * 2 * t), 0];

/** A one-triangle GLB on three bones under an armature scaled by 100, with these clips. `breathes`: the
 *  chest moves too. The armature lies on its back, as in files from Blender, when `turned`. */
function rig(clips, { breathes, turned } = {}) {
  const [bytes, bufferViews, accessors] = [[], [], []];
  let length = 0;
  const add = (type, values, more = {}) => {
    const joints = more.componentType === 5121;
    const data = Buffer.from((joints ? new Uint8Array(values) : new Float32Array(values)).buffer);
    bytes.push(data);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: data.length });
    length += data.length;
    const count = values.length / WIDTH[type];
    return (
      accessors.push({
        bufferView: bufferViews.length - 1,
        componentType: 5126,
        count,
        type,
        ...more,
      }) - 1
    );
  };
  const attributes = {
    POSITION: add("VEC3", [0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], {
      min: [0, 0, 0],
      max: [0.01, 0.01, 0],
    }),
    JOINTS_0: add("VEC4", [0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0], { componentType: 5121 }),
    WEIGHTS_0: add("VEC4", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  };
  const binds = [0, 0.01, 0.013].flatMap((y) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -y, 0, 1]);
  const inverseBindMatrices = add("MAT4", binds);
  const input = add("SCALAR", TIMES, { min: [0], max: [2] });
  const samplers = [root, hips, ...(breathes ? [chest] : [])].map((move) => ({
    input,
    output: add("VEC3", TIMES.flatMap(move)),
  }));
  const channels = samplers.map((_, sampler) => ({
    sampler,
    target: { node: sampler + 1, path: "translation" },
  }));
  const json = JSON.stringify({
    asset: { version: "2.0" },
    ...{
      scene: 0,
      scenes: [{ nodes: [0] }],
      buffers: [{ byteLength: length }],
      bufferViews,
      accessors,
    },
    nodes: [
      {
        ...{ name: "Armature", scale: [100, 100, 100], children: [1, 4] },
        ...(turned && { rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] }),
      },
      { name: "Root", children: [2] },
      { name: "Hips", translation: [0, 0.01, 0], children: [3] },
      { name: "Chest", translation: [0, 0.003, 0] },
      { name: "Body", mesh: 0, skin: 0 },
    ],
    skins: [{ joints: [1, 2, 3], inverseBindMatrices }],
    meshes: [{ primitives: [{ attributes }] }],
    animations: clips.map((name) => ({ name, samplers, channels })),
  });
  const text = json.padEnd(Math.ceil(json.length / 4) * 4);
  const words = (...all) => Buffer.from(new Uint32Array(all).buffer);
  return Buffer.concat([
    words(0x46546c67, 2, 28 + text.length + length, text.length, 0x4e4f534a),
    ...[Buffer.from(text), words(length, 0x004e4942), ...bytes],
  ]);
}

const PROBE = `extends SceneTree
func _initialize() -> void:
	var out := {}
	for id in DirAccess.get_directories_at("res://export"):
		for file in DirAccess.get_files_at("res://export/" + id):
			if not file.ends_with(".glb"): continue
			var scene: Node = load("res://export/" + id + "/" + file).instantiate()
			var player: AnimationPlayer = scene.find_children("*", "AnimationPlayer", true, false)[0]
			var clips := {}
			for clip_name in player.get_animation_list():
				var clip := player.get_animation(clip_name)
				for i in clip.get_track_count():
					if clip.track_get_type(i) != Animation.TYPE_POSITION_3D or not String(clip.track_get_path(i)).ends_with(":Hips"): continue
					var at := []
					for k in ${TIMES.length}:
						var v := clip.position_track_interpolate(i, k / ${FPS}.0)
						at.append([v.x, v.y, v.z])
					clips[clip_name] = {"keys": clip.track_get_key_count(i), "at": at, "loop": clip.loop_mode}
			out[id] = clips
	print("[RIGS] ", JSON.stringify(out))
	quit()
`;
const BONE_MAP = `[gd_resource type="BoneMap" load_steps=2 format=3]
[sub_resource type="SkeletonProfileHumanoid" id="1"]
[resource]
profile = SubResource("1")
bone_map/Root = &"Root"
bone_map/Hips = &"Hips"
bone_map/Chest = &"Chest"
`;
const RETARGET = `_subresources={
"nodes": {
"PATH:Armature/Skeleton3D": {
"retarget/bone_map": Resource("res://map.tres")
}
}
}
`;

test("looping clips keep their movements, and what cannot be matched is named", {
  skip,
  timeout: 300000,
}, (t) => {
  const dir = makeTempDir("godot-rigs-");
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const put = (rel, data) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), data);
  };
  cpSync(ADDONS, join(dir, "addons"), { recursive: true });
  put("project.godot", 'config_version=5\n[application]\nconfig/name="rigs"\n');
  put("map.tres", BONE_MAP);
  put("probe.gd", PROBE);
  const loops = ["Walk", "Run-loop", "Jump_loop", "Spin-cycle", "Turn-loop2", "Fall-loop_mode"];
  const characters = {};
  for (const [id, clips, more, how] of [
    ["loops", loops, ""],
    ["twins", ["Walk", "Walk-loop"], ""],
    ["retarget", ["Walk", "Run-loop"], RETARGET, { turned: true }],
    ["breathing", ["Walk", "Run-loop"], RETARGET, { breathes: true }],
  ]) {
    const glb = rig(clips, how);
    const sha256 = createHash("sha256").update(glb).digest("hex");
    const path = `${id}/${id}.${sha256}.glb`;
    put(`export/${path}`, glb);
    put(`export/${path}.import`, importSidecar() + more);
    const files = { default: { path, sha256, decoders: [] } };
    characters[id] = { rev: "r1", outfitRev: "o1", approval: "a", clips: [], files };
  }
  put("export/manifest.json", JSON.stringify({ schemaVersion: 1, characters }));
  const run = (...args) =>
    spawnSync(BIN, ["--headless", "--path", dir, ...args], { encoding: "utf8", windowsHide: true });
  const imported = run("--import");
  const said = `${imported.stdout}\n${imported.stderr}`;
  const probed = run("-s", "res://probe.gd");
  const line = /^\[RIGS\] (.*)$/m.exec(probed.stdout);
  assert(line, probed.stderr);
  const rigs = JSON.parse(line[1]);
  // Every clip there is, against the GLB. A retargeted rig is in metres, and lies as its armature did.
  const metres = { loops: 100, twins: 100, retarget: 1, breathing: 1 };
  const names = Object.fromEntries(
    Object.entries(rigs).map(([id, c]) => [id, Object.keys(c).sort()]),
  );
  assert.deepEqual(names, {
    ...{ loops: ["Fall", "Jump", "Run", "Spin", "Turn2", "Walk"], twins: ["Walk", "Walk-loop"] },
    ...{ retarget: ["Run", "Walk"], breathing: ["Run", "Walk"] },
  });
  for (const [id, clips] of Object.entries(rigs))
    for (const [name, { at, keys }] of Object.entries(clips)) {
      const off = TIMES.map((time, k) => {
        const [x, y, z] = hips(time).map((v) => v * 100);
        const wanted = id === "retarget" ? [x, z, -y] : [x, y, z];
        return Math.hypot(...at[k].map((v, i) => v * metres[id] - wanted[i]));
      });
      assert.ok(Math.max(...off) < 0.0001, `${id} ${name} is off by ${Math.max(...off)} m`);
      assert.ok(keys <= TIMES.length, `${id} ${name} has ${keys} keys for ${TIMES.length}`);
    }
  // Godot's retargeting drops the chest's movement on purpose: said, and nothing else is.
  const warnings = said.split("\n").filter((l) => l.includes("PlayDreams: small body"));
  assert.equal(warnings.length, 1, warnings.join("\n"));
  assert.match(
    warnings[0],
    /breathing\..*Run-loop \(movement of Chest\), Walk \(movement of Chest\)/,
  );
  assert.doesNotMatch(said, /SCRIPT ERROR/);
});
