import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cameraVerdict,
  DEFAULT_MAX_RATIO,
  godotCameras,
  judgeCamera,
  lintCameras,
  unityCameras,
} from "./camera-depth-lint.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { EXIT } from "./verdict.mjs";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "camera-depth-lint.mjs");

// The scene shape from the incident: a telephoto Camera3D whose depth range was never touched, so
// nothing about `near`/`far` appears in the file at all.
const TSCN_NEVER_SET = `[gd_scene load_steps=2 format=3]

[node name="Main" type="Node3D"]

[node name="Camera3D" type="Camera3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 6, 24)
fov = 22.0
`;

const TSCN_SET = `[gd_scene load_steps=2 format=3]

[node name="Main" type="Node3D"]

[node name="Camera3D" type="Camera3D" parent="."]
fov = 22.0
near = 0.5
far = 200.0
`;

const TSCN_2D = `[gd_scene format=3]

[node name="Main" type="Node2D"]

[node name="Camera2D" type="Camera2D" parent="."]
`;

const UNITY_SCENE = `%YAML 1.1
--- !u!1 &519420028
GameObject:
  m_Name: Main Camera
--- !u!20 &519420032
Camera:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: 519420028}
  field of view: 22
  near clip plane: 0.01
  far clip plane: 4000
`;

// ── parsing ──────────────────────────────────────────────────────────────────

test("a Camera3D with no depth range parses as IMPLICIT, carrying the engine defaults", () => {
  const [cam] = godotCameras(TSCN_NEVER_SET);
  assert.equal(cam.node, "Camera3D");
  assert.equal(cam.nearExplicit, false);
  assert.equal(cam.farExplicit, false);
  assert.equal(cam.near, 0.05);
  assert.equal(cam.far, 4000);
});

test("a Camera3D that declares its range parses as explicit", () => {
  const [cam] = godotCameras(TSCN_SET);
  assert.deepEqual([cam.near, cam.far, cam.nearExplicit, cam.farExplicit], [0.5, 200, true, true]);
});

test("a 2D scene contributes no cameras — the lint has no subject there", () => {
  assert.deepEqual(godotCameras(TSCN_2D), []);
});

test("Unity clip planes are read off the YAML, and are always explicit", () => {
  const [cam] = unityCameras(UNITY_SCENE);
  assert.deepEqual([cam.near, cam.far, cam.nearExplicit], [0.01, 4000, true]);
});

// ── judging ──────────────────────────────────────────────────────────────────

// FIRES: this is the incident. Without the implicit-default branch the camera reads as
// "near=0.05, far=4000, fine" because both numbers are present in the parsed object — the defaults
// have to be judged AS defaults.
test("a never-set depth range is a VIOLATION and the reason says the ratio", () => {
  const j = judgeCamera(godotCameras(TSCN_NEVER_SET)[0]);
  assert.equal(j.status, "violation");
  assert.equal(Math.round(j.ratio), 80000);
  assert.match(j.reason, /never set/);
  assert.match(j.reason, /80000/);
});

test("a declared, narrow range passes; a declared but absurd one does not", () => {
  assert.equal(judgeCamera(godotCameras(TSCN_SET)[0]).status, "ok");
  const wide = judgeCamera({ near: 0.01, far: 4000, nearExplicit: true, farExplicit: true });
  assert.equal(wide.status, "violation");
  assert.match(wide.reason, /over the 10000 ceiling/);
  assert.equal(DEFAULT_MAX_RATIO, 10000);
});

test("a non-positive near is a violation, not a division", () => {
  const j = judgeCamera({ near: 0, far: 100, nearExplicit: true, farExplicit: true });
  assert.equal(j.status, "violation");
  assert.match(j.reason, /cannot be a depth range/);
});

// FIRES: without this branch a project that sets its clip planes in code would be reported as a
// hard FAILURE on evidence the lint cannot actually see. "We could not look" is a third state.
test("a scene-implicit range plus a code assignment is UNDECIDABLE, not a failure", () => {
  const j = judgeCamera(godotCameras(TSCN_NEVER_SET)[0], { codeAssignsRange: true });
  assert.equal(j.status, "undecidable");
  assert.match(j.reason, /a static read cannot say/);
});

test("the ceiling is configurable and the judgement moves with it", () => {
  const cam = { near: 0.1, far: 5000, nearExplicit: true, farExplicit: true };
  assert.equal(judgeCamera(cam, { maxRatio: 100000 }).status, "ok");
  assert.equal(judgeCamera(cam, { maxRatio: 10000 }).status, "violation");
});

// ── the verdict ──────────────────────────────────────────────────────────────

test("ZERO cameras is unverifiable, never a pass", () => {
  const v = cameraVerdict(lintCameras([]));
  assert.equal(v.status, "unverifiable");
  assert.equal(v.of, 0);
  assert.match(v.reason, /no 3D camera was found/);
});

test("a mixed set reports the decided count against the discovered count", () => {
  const res = lintCameras(
    [
      { file: "a.tscn", node: "A", near: 0.5, far: 200, nearExplicit: true, farExplicit: true },
      { file: "b.tscn", node: "B", near: 0.05, far: 4000, nearExplicit: false, farExplicit: false },
    ],
    { codeAssignsRange: true },
  );
  const v = cameraVerdict(res);
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 1);
  assert.equal(v.of, 2);
});

test("a violation anywhere fails, and the verdict names the file and node", () => {
  const res = lintCameras([
    {
      file: "scenes/main.tscn",
      node: "Camera3D",
      near: 0.05,
      far: 4000,
      nearExplicit: false,
      farExplicit: false,
    },
  ]);
  const v = cameraVerdict(res);
  assert.equal(v.status, "fail");
  assert.match(v.reason, /scenes\/main\.tscn:Camera3D/);
});

// ── the CLI, end to end ──────────────────────────────────────────────────────

function project(files, config = { engine: "godot", gameDir: "." }) {
  const dir = makeTempDir("camlint-");
  mkdirSync(join(dir, ".playdreams"), { recursive: true });
  writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify(config));
  for (const [rel, body] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return dir;
}

function runCli(args) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8" }),
    };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

test("CLI: the incident scene FAILS (exit 1) with the ratio in the message", () => {
  const dir = project({ "scenes/main.tscn": TSCN_NEVER_SET });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.fail);
    assert.match(r.out, /\[X\] FAIL/);
    assert.match(r.out, /80000/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: the same scene with a declared range PASSES, and prints its denominator", () => {
  const dir = project({ "scenes/main.tscn": TSCN_SET });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.pass);
    assert.match(r.out, /\[V\] PASS: 1 of 1 camera\(s\) decided/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: a 2D project is unverifiable (2), not green", () => {
  const dir = project({ "scenes/main.tscn": TSCN_2D });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.unverifiable);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: a Unity scene's clip planes are judged the same way", () => {
  const dir = project({ "Assets/Main.unity": UNITY_SCENE }, { engine: "unity", gameDir: "." });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.fail);
    assert.match(r.out, /over the 10000 ceiling/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: the lint looks inside the declared gameDir, not just the repo root", () => {
  const dir = project(
    { "Game/scenes/main.tscn": TSCN_NEVER_SET },
    { engine: "godot", gameDir: "Game" },
  );
  try {
    assert.equal(runCli([dir]).code, EXIT.fail);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: --max-ratio overrides the ceiling", () => {
  const dir = project({ "scenes/main.tscn": TSCN_NEVER_SET });
  try {
    // Even a ceiling above the ratio does not rescue it: the range was never DECLARED, and that is
    // a separate violation from being too wide.
    const r = runCli([dir, "--max-ratio", "999999"]);
    assert.equal(r.code, EXIT.fail);
    assert.match(r.out, /never set/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: --json prints the per-camera rows beside the verdict", () => {
  const dir = project({ "scenes/main.tscn": TSCN_SET });
  try {
    const r = runCli([dir, "--json"]);
    // The verdict LINE follows the JSON on stdout (report() prints a pass to stdout), so the
    // machine-readable half is everything before it.
    const parsed = JSON.parse(r.out.slice(0, r.out.indexOf("[camera-depth-lint]")));
    assert.equal(parsed.verdict.status, "pass");
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].status, "ok");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
