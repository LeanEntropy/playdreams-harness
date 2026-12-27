// LIVE proof that a published clip moves the same in Godot as in the studio. Godot's import removes
// position keys it finds small, in the rig's own unit: under a x100 armature that is centimetres of
// body movement. Opt-in: PD_GODOT_LIVE=1 and GODOT_BIN; unasked it SKIPS, asked without an engine
// it FAILS.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { game } from "./characters-godot-preview-live-fixture.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";

const { bin: BIN, skip } = liveGodot();

/** Every moving position in the GLB: { clip, node, times, values }. */
function moves(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, end));
  const read = (index, width) => {
    const { bufferView, byteOffset = 0, count } = doc.accessors[index];
    const at = end + 8 + (doc.bufferViews[bufferView].byteOffset ?? 0) + byteOffset;
    return Array.from({ length: count }, (_, i) =>
      Array.from({ length: width }, (_, k) => bytes.readFloatLE(at + (i * width + k) * 4)),
    );
  };
  return doc.animations.flatMap(({ name: clip, channels, samplers }) =>
    channels
      .filter((c) => c.target.path === "translation")
      .map(({ target, sampler }) => ({
        clip,
        node: doc.nodes[target.node].name,
        times: read(samplers[sampler].input, 1).flat(),
        values: read(samplers[sampler].output, 3),
      })),
  );
}

const PROBE = `extends SceneTree
func _initialize() -> void:
	var scene: Node = load("res://__GLB__").instantiate()
	var player: AnimationPlayer = scene.find_children("*", "AnimationPlayer", true, false)[0]
	var out := []
	for row in JSON.parse_string(FileAccess.get_file_as_string("res://moves.json")):
		var clip := player.get_animation(row["clip"])
		for i in clip.get_track_count():
			if clip.track_get_type(i) != Animation.TYPE_POSITION_3D: continue
			if String(clip.track_get_path(i).get_concatenated_subnames()) != row["node"].replace(".", "_"): continue
			for k in row["times"].size():
				var at := clip.position_track_interpolate(i, row["times"][k])
				out.append([row["clip"], row["node"], at.distance_to(Vector3(row["values"][k][0], row["values"][k][1], row["values"][k][2]))])
	print("[MOVES] ", JSON.stringify(out))
	quit()
`;

test("a published clip keeps its small body movements in Godot", {
  skip,
  timeout: 300000,
}, async (t) => {
  const g = await game(BIN);
  t.after(() => rmSync(g.root, { recursive: true, force: true, maxRetries: 5 }));
  const glb = `export/fox/fox.${g.model}.glb`;
  const wanted = moves(readFileSync(join(g.dir, glb)));
  g.put("moves.json", JSON.stringify(wanted));
  g.put("game.gd", "extends Node\nvar count := 0\n");
  g.put("probe.gd", PROBE.replace("__GLB__", glb));
  const imported = await runGodotImport({ godotBin: BIN, projectDir: g.dir });
  assert.equal(imported.ok, true, imported.reason);
  const { stdout, stderr } = spawnSync(
    BIN,
    ["--headless", "--path", g.dir, "-s", "res://probe.gd"],
    { encoding: "utf8", windowsHide: true },
  );
  const line = /^\[MOVES\] (.*)$/m.exec(stdout);
  assert(line, stderr);
  const rows = JSON.parse(line[1]);
  assert.ok(rows.length > 500, `${rows.length} keys compared`);
  const worst = rows.reduce((a, b) => (b[2] > a[2] ? b : a));
  t.diagnostic(
    `${rows.length} keys, the worst is off by ${(worst[2] * 100).toFixed(5)} m in the game`,
  );
  // The rig is scaled by 100, so this is 1 mm in the game.
  assert.ok(
    worst[2] < 1e-5,
    `${worst[0]} / ${worst[1]} is off by ${(worst[2] * 100).toFixed(3)} m`,
  );
});
