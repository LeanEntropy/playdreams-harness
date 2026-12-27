// LIVE determinism proof for named Godot shots, on a synthetic fixture project (never a game
// project). Opt-in: runs only with PD_GODOT_LIVE=1 and GODOT_BIN pointing at a Godot 4.6/4.7
// binary; unasked it SKIPS, asked without an engine it FAILS. The fixture is built to be hard to reproduce by
// accident: seeded-random rigid bodies falling under physics, a physics-driven spinner and shadows.
// Claim under test: the same shot captured twice is PIXEL-EXACT (tolerance 0). That holds because
// the driver pins the frame delta (--fixed-fps), seeds the global RNG, sends no input and draws one
// forced frame after a fixed frame count — the only remaining variables are the GPU/driver, which
// are constant on one machine. Across machines/drivers expect small rasterisation deltas; compare
// with compareRgba's channelTolerance there, and the sidecar's adapter/renderer fields say which.
// Sensitivity check: a different seed must produce a DIFFERENT frame, so the equality is not vacuous.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareRgba } from "./godot-shots.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import { DRIVER_GD, runShot } from "./run-capture-shot.mjs";

const { bin: BIN, skip } = liveGodot();
const CLI = fileURLToPath(new URL("./run-capture.mjs", import.meta.url));

const MAIN_GD = `extends Node3D

var _spin: MeshInstance3D


func _ready() -> void:
	var cam := Camera3D.new()
	cam.name = "Cam"
	add_child(cam)
	cam.position = Vector3(0, 6, 12)
	cam.look_at(Vector3(0, 1, 0))
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-50, 30, 0)
	sun.shadow_enabled = true
	add_child(sun)
	_add_body(StaticBody3D.new(), Vector3(20, 1, 20), Vector3(0, -0.5, 0), Color(0.3, 0.5, 0.3))
	for i in 12:
		var rb := RigidBody3D.new()
		var pos := Vector3(randf_range(-4, 4), 3 + i * 0.8, randf_range(-2, 2))
		_add_body(rb, Vector3.ONE * 0.8, pos, Color(randf(), randf(), randf()))
		rb.rotation = Vector3(randf(), randf(), randf()) * TAU
	_spin = MeshInstance3D.new()
	_spin.mesh = TorusMesh.new()
	_spin.position = Vector3(0, 3, -3)
	add_child(_spin)


func _add_body(body: PhysicsBody3D, size: Vector3, pos: Vector3, color: Color) -> void:
	var shape := CollisionShape3D.new()
	var box := BoxShape3D.new()
	box.size = size
	shape.shape = box
	body.add_child(shape)
	var mesh := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	var mat := StandardMaterial3D.new()
	mat.albedo_color = color
	bm.material = mat
	mesh.mesh = bm
	body.add_child(mesh)
	body.position = pos
	add_child(body)


func _physics_process(delta: float) -> void:
	_spin.rotate_y(delta * 2.0)
`;

function fixture() {
  const dir = makeTempDir("gshot-live-");
  writeFileSync(
    path.join(dir, "project.godot"),
    'config_version=5\n\n[application]\nconfig/name="ShotFixture"\nrun/main_scene="res://main.tscn"\n',
  );
  writeFileSync(path.join(dir, "main.gd"), MAIN_GD);
  writeFileSync(
    path.join(dir, "main.tscn"),
    '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node3D"]\nscript = ExtResource("1")\n',
  );
  const shot = (id, seed) => ({
    id,
    scene: "res://main.tscn",
    camera: { node: "Cam" },
    viewport: { width: 640, height: 360 },
    simTimeMs: 1500,
    seed,
  });
  writeFileSync(
    path.join(dir, "shots.json"),
    JSON.stringify({ version: 1, shots: [shot("drop", 7), shot("drop-b", 8)] }),
  );
  return dir;
}

function capture(dir, id, tag) {
  const r = spawnSync(process.execPath, [CLI, "--shot", id, "--project", dir, "--tag", tag], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 600000,
  });
  const line = r.stdout.trim().split(/\r?\n/).at(-1);
  const res = JSON.parse(line);
  assert.equal(res.status, "ok", `${id}/${tag}: ${line}\n${r.stderr}`);
  return res;
}

const decode = (p) => decodePng(readFileSync(p));

test("the same named shot captured twice is pixel-exact; another seed is not", { skip }, () => {
  const dir = fixture();
  const one = capture(dir, "drop", "run1");
  const two = capture(dir, "drop", "run2");
  const cmp = compareRgba(decode(one.pngPath), decode(two.pngPath));
  assert.equal(cmp.same, true, `differs: ${JSON.stringify(cmp)}`);
  assert.equal(one.pngSha256, two.pngSha256);
  assert.equal(readFileSync(one.sidecarPath, "utf8"), readFileSync(two.sidecarPath, "utf8"));
  assert.ok(one.pngPath.startsWith(dir), "output stays inside the project");
  const other = capture(dir, "drop-b", "run1");
  assert.equal(
    compareRgba(decode(one.pngPath), decode(other.pngPath)).same,
    false,
    "seed must matter",
  );
});

test("the driver, godot/shot_driver.gd, names what it could not find and saves no picture", {
  skip,
}, async () => {
  assert.match(DRIVER_GD, /[\\/]godot[\\/]shot_driver\.gd$/);
  const dir = fixture();
  const shot = { id: "s", scene: "res://main.tscn", frames: 2, fps: 30, seed: 1 };
  for (const [wrong, error] of [
    [{ scene: "res://gone.tscn" }, "scene_load_failed:res://gone.tscn"],
    [{ camera: { node: "Gone" } }, "camera_not_found:Gone"],
    [{ apply: "res://main.gd" }, "apply_missing_method:res://main.gd"],
  ]) {
    const outPath = path.join(dir, "failed.png");
    const r = await runShot({
      godotBin: BIN,
      projectDir: dir,
      resolved: { ...shot, ...wrong, viewport: { width: 320, height: 200 } },
      outPath,
      runId: "r1",
      timeoutMs: 60_000,
    });
    assert.deepEqual([r.status, r.error], ["error", error]);
    assert.equal(existsSync(outPath), false);
  }
});
