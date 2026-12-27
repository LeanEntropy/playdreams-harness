import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditProject,
  auditScript,
  changedAreaFraction,
  functionBody,
  idleVerdict,
  mainSceneOf,
  parseAutoloads,
  runBehavioural,
} from "./player-driven.mjs";

// ── The DEFECT, verbatim in shape ────────────────────────────────────────────
// This is what the proof build's device_perf_probe.gd `_ready()` did before the fix:
// register as a normal autoload, and unconditionally start the sampler AND run the
// conformance driver against the live board. Pressing Play played the game for you.
const DEFECTIVE = `extends Node

const CONFORMANCE_DRIVER: String = "res://pipeline/conformance_driver.gd"

func _ready() -> void:
	set_process(true)
	print("[PD_DEVPERF] sampling")
	_run_conformance()

func _run_conformance() -> void:
	var driver_script: Resource = load(CONFORMANCE_DRIVER)
	var driver: Object = driver_script.new()
	add_child(driver)
	for id in ["valid_match", "termination"]:
		driver.run_scenario(id)
`;

// The fix: parse the command line first, bail when the flag is absent, activate only after.
const FIXED = `extends Node

const ENABLE_FLAG: String = "--pd-probe"
var _enabled: bool = false

func _ready() -> void:
	set_process(false)
	_parse_args()
	if not _enabled:
		return
	set_process(true)
	_run_conformance()

func _parse_args() -> void:
	for arg in OS.get_cmdline_user_args() + OS.get_cmdline_args():
		if arg == ENABLE_FLAG:
			_enabled = true

func _run_conformance() -> void:
	var driver: Object = load("res://pipeline/conformance_driver.gd").new()
	driver.run_scenario("valid_match")
`;

// A perfectly ordinary autoload: config, no activation at all.
const INERT = `extends Node

var high_score: int = 0

func _ready() -> void:
	high_score = int(ProjectSettings.get_setting("game/high_score", 0))
`;

test("the gate REJECTS the defective self-playing autoload", () => {
  const r = auditScript(DEFECTIVE);
  assert.equal(r.verdict, "unguarded");
  const ids = r.unguarded.map((u) => u.activation).sort();
  assert.deepEqual(ids, ["driver-instantiation", "process-enable", "scenario-drive"]);
  assert.ok(r.unguarded.every((u) => u.entry === "_ready"));
});

test("the gate ACCEPTS the same file once the command-line guard is in front", () => {
  const r = auditScript(FIXED);
  assert.equal(r.verdict, "guarded");
  assert.ok(
    r.activations.length > 0,
    "the activations are still there — they are just guarded now",
  );
  assert.equal(r.unguarded.length, 0);
});

test("an autoload that activates nothing is inert", () => {
  assert.equal(auditScript(INERT).verdict, "inert");
});

// THE SHARED RESOLVER (gdscript-symbols.mjs). This matcher's own hop understood exactly one
// shape — `const SCREAMING: String = "…"` — while the art-binding matcher's hop understood const
// AND var, any case. Same script, two answers. Now both read one resolver, so every shape a
// GDScript author actually writes hides a driver from neither.
test("a driver named through `:=`, through a lowercase var, or in single quotes is still caught", () => {
  for (const decl of [
    'const DRIVER := "res://pipeline/autoplay_driver.gd"',
    'var driver_path = "res://pipeline/autoplay_driver.gd"',
    "var driver_path := 'res://pipeline/autoplay_driver.gd'",
  ]) {
    const name = decl.match(/(?:const|var)\s+(\w+)/)[1];
    const r = auditScript(`extends Node

${decl}

func _ready() -> void:
	var d: Object = load(${name}).new()
	add_child(d)
`);
    assert.equal(r.verdict, "unguarded", `not caught: ${decl}`);
    assert.deepEqual(
      r.unguarded.map((u) => u.activation),
      ["driver-instantiation"],
    );
  }
});

test("a guard AFTER the activation does not count — order is the whole rule", () => {
  const tooLate = `extends Node
func _ready() -> void:
	set_process(true)
	for arg in OS.get_cmdline_args():
		if arg == "--probe":
			return
`;
  assert.equal(auditScript(tooLate).verdict, "unguarded");
});

test("synthetic input injection on the entry path is an activation", () => {
  const bot = `extends Node
func _ready() -> void:
	var ev := InputEventAction.new()
	Input.parse_input_event(ev)
`;
  const r = auditScript(bot);
  assert.equal(r.verdict, "unguarded");
  assert.ok(r.unguarded.some((u) => u.activation === "synthetic-input"));
});

test("a driver named through a CONSTANT is still a driver (regression: literal-only missed it)", () => {
  // The real defect wrote `load(CONFORMANCE_DRIVER)`. A detector matching only string literals
  // reported that file clean — an instrument measuring nothing, which is the failure mode this
  // whole gate exists to stop. DEFECTIVE uses exactly that shape.
  const ids = auditScript(DEFECTIVE).unguarded.map((u) => u.activation);
  assert.ok(ids.includes("driver-instantiation"), "the const must be resolved before matching");
  const literalOnly = auditScript(DEFECTIVE.replace(/const CONFORMANCE_DRIVER[^\n]*\n/, ""));
  assert.ok(
    !literalOnly.unguarded.some((u) => u.activation === "driver-instantiation"),
    "with the const gone there is nothing to resolve — the honest limit, stated as a test",
  );
});

test("a callee's INTERNAL return does not guard a later activation (regression)", () => {
  // Found by running the audit against the real canonical probe at HEAD. `_parse_args()` supplies
  // the cmdline read, and `_run_conformance()`'s own headless early return supplied a `return` —
  // so every activation after it read as guarded while `_ready` was in fact wide open. Only a
  // return in the ENTRY function's own body means "this launch stops here".
  const calleeReturn = `extends Node
const DRIVER: String = "res://pipeline/conformance_driver.gd"

func _ready() -> void:
	_parse_args()
	set_process(true)
	_run_conformance()

func _parse_args() -> void:
	for arg in OS.get_cmdline_args():
		if arg.begins_with("--pd-run-id="):
			pass

func _run_conformance() -> void:
	if DisplayServer.get_name() == "headless":
		return
	var driver: Object = load(DRIVER).new()
`;
  const r = auditScript(calleeReturn);
  assert.equal(r.verdict, "unguarded");
  assert.deepEqual(
    r.unguarded.map((u) => u.activation).sort(),
    ["driver-instantiation", "process-enable"],
    "the callee's own early return must not launder the driver instantiation into 'guarded'",
  );
});

test("a commented-out activation is not an activation", () => {
  const commented = `extends Node
func _ready() -> void:
	# set_process(true)  # deliberately off
	pass
`;
  assert.equal(auditScript(commented).verdict, "inert");
});

test("parseAutoloads reads the [autoload] block and stops at the next section", () => {
  const cfg = `[application]
run/main_scene="res://scenes/main.tscn"

[autoload]

Screenshot="*res://autoloads/screenshot.gd"
PdDevicePerfProbe="*res://pipeline/device_perf_probe.gd"

[display]
window/size/viewport_width=720
`;
  assert.deepEqual(
    parseAutoloads(cfg).map((a) => a.name),
    ["Screenshot", "PdDevicePerfProbe"],
  );
  assert.equal(parseAutoloads(cfg)[1].resPath, "res://pipeline/device_perf_probe.gd");
  assert.equal(mainSceneOf(cfg), "res://scenes/main.tscn");
});

test("auditProject fails the defective project and passes the fixed one", () => {
  const cfg = `[autoload]\nProbe="*res://pipeline/probe.gd"\n`;
  const bad = auditProject({ projectGodot: cfg, readScript: () => DEFECTIVE });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /can drive the game on a bare launch/);
  assert.match(bad.reason, /Probe/);

  const good = auditProject({ projectGodot: cfg, readScript: () => FIXED });
  assert.equal(good.ok, true);
  assert.match(good.reason, /all inert or command-line guarded/);
});

test("an unreadable autoload fails CLOSED — absent evidence is not all-clear", () => {
  const r = auditProject({
    projectGodot: `[autoload]\nGhost="*res://ghost.gd"\n`,
    readScript: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /unreadable/);
});

// ── The behavioural check ────────────────────────────────────────────────────

const W = 40;
const H = 40;
// A frame whose left `fill` columns are white and the rest black — sweeping `fill`
// models a board progressively clearing itself.
function frame(fill) {
  const data = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const v = x < fill ? 255 : 0;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  return { width: W, height: H, data };
}

// A frame with a small pulsing widget in one corner — idle animation.
function idleFrame(phase) {
  const f = frame(0);
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      const o = (y * W + x) * 4;
      f.data[o] = phase;
      f.data[o + 1] = phase;
      f.data[o + 2] = phase;
    }
  return f;
}

test("a game that plays itself is caught: broad permanent divergence with zero input", () => {
  const frames = [0, 6, 13, 20, 27, 34, 40].map(frame);
  const v = idleVerdict(frames);
  assert.equal(v.verdict, "self-driving");
  assert.equal(v.ok, false);
  assert.equal(v.returnedToOrigin, false);
  assert.match(v.reason, /drove ITSELF with zero input/);
});

test("a still screen passes", () => {
  const v = idleVerdict([frame(0), frame(0), frame(0), frame(0)]);
  assert.equal(v.verdict, "player-driven");
  assert.equal(v.ok, true);
});

test("idle animation passes — it returns to the frame it started on", () => {
  // A small widget pulsing 0 -> 255 -> 0: motion, but bounded and it comes back.
  const v = idleVerdict([idleFrame(0), idleFrame(255), idleFrame(128), idleFrame(0)]);
  assert.equal(v.verdict, "player-driven");
  assert.equal(v.returnedToOrigin, true);
  assert.match(v.reason, /returned to its starting frame/);
});

test("a large but LOCAL animation passes — area is what separates it from progression", () => {
  // Every frame differs a lot in a 4x4 corner (0.4% of the screen) and never returns.
  const frames = [0, 60, 120, 200, 255].map(idleFrame);
  const v = idleVerdict(frames);
  assert.equal(v.verdict, "player-driven");
  assert.ok(v.changedArea.at(-1) < 0.02);
});

test("fewer than two frames is UNVERIFIED, never a pass", () => {
  const v = idleVerdict([frame(0)]);
  assert.equal(v.verdict, "unverified");
  assert.notEqual(v.ok, true);
});

test("changedAreaFraction measures area, not magnitude", () => {
  assert.equal(changedAreaFraction(frame(0), frame(0)), 0);
  assert.equal(changedAreaFraction(frame(0), frame(W)), 1);
  assert.equal(changedAreaFraction(frame(0), frame(W / 2)), 0.5);
});

test("a burst that never produced frames is UNVERIFIED, never a pass", async () => {
  const r = await runBehavioural({
    projectDir: "/x",
    godotBin: "godot",
    scene: "res://main.tscn",
    captureFn: async () => ({ status: "timeout" }),
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.ok, false);
  assert.match(r.reason, /never a pass/);
});

test("runBehavioural launches the REAL main scene with no game args and judges the burst", async () => {
  let seen = null;
  const frames = [0, 10, 20, 30].map(frame);
  const r = await runBehavioural({
    projectDir: "/x",
    godotBin: "godot",
    scene: "res://scenes/main.tscn",
    burst: 4,
    captureFn: async (a) => {
      seen = a;
      return { status: "ok", pngPaths: ["a.png", "b.png", "c.png", "d.png"] };
    },
    decodeFn: (p) => frames[["a.png", "b.png", "c.png", "d.png"].indexOf(p.split(/[\\/]/).pop())],
  });
  assert.equal(seen.scene, "res://scenes/main.tscn");
  assert.deepEqual(seen.extraArgs, [], "no project flags — a player launch carries none");
  assert.equal(seen.burst, 4);
  assert.equal(r.verdict, "self-driving");
});

// ── The SHIPPED canonical probe's arming contract ────────────────────────────
// This is the template every produced game receives. Its `_ready()` once drove the live board
// unconditionally; these tests are what stop that from being reintroduced, and they read the REAL
// shipped file rather than a fixture, because a fixture cannot regress.

import { readFileSync as _readFileSync } from "node:fs";
import { join as _join } from "node:path";
import { launchIntentArgs } from "./local-launch-smoke.mjs";

const PROBE_PATH = _join(import.meta.dirname, "godot", "device_perf_probe.gd");
const probeSource = () => _readFileSync(PROBE_PATH, "utf8");

test("the SHIPPED device_perf_probe.gd is inert on a bare launch", () => {
  const r = auditScript(probeSource());
  assert.equal(
    r.verdict,
    "guarded",
    "the canonical probe must never self-start — it is installed into every produced game",
  );
  assert.equal(r.unguarded.length, 0);
});

// The dual arming, defended in CODE. The probe must arm on EVERY `--pd-*` flag the launcher
// actually injects. local-launch-smoke's intent passes ONLY `--pd-run-id`, never `--pd-probe`, so
// making the flag the sole arming path would turn the device conformance read into silence:
// conformance-run.mjs would exit 2 `unverifiable` instead of failing loudly — a gate that silently
// stops gating. Derived from the launcher, so it keeps holding if the launcher's flags change.
test("the probe arms on every --pd-* flag local-launch-smoke actually injects", () => {
  const intent = launchIntentArgs({ pkg: "com.x.y", activity: "com.x.y/.Main", runId: "RID123" });
  const injected = [
    ...new Set(
      (intent ?? [])
        .filter((a) => typeof a === "string" && a.startsWith("--pd-"))
        .map((a) => a.split("=")[0]),
    ),
  ];
  assert.ok(injected.length > 0, "the launcher must inject at least one --pd-* flag");
  assert.ok(
    injected.includes("--pd-run-id"),
    "guard for this test itself: the launcher is expected to inject --pd-run-id",
  );

  const src = probeSource();
  const parseArgs = functionBody(src, "_parse_args").join("\n");
  assert.match(parseArgs, /_enabled\s*=\s*true/, "_parse_args must be able to arm the probe");

  for (const flag of injected) {
    // The branch that recognises this flag must set `_enabled = true` before the next branch.
    const idx = parseArgs.indexOf(flag);
    assert.notEqual(idx, -1, `the probe does not recognise ${flag}, which the launcher injects`);
    const branch = parseArgs.slice(idx, parseArgs.indexOf("\n\telif", idx + 1) + 1 || undefined);
    assert.match(
      branch,
      /_enabled\s*=\s*true/,
      `${flag} is injected by local-launch-smoke's launch intent but does NOT arm the probe. ` +
        `Making --pd-probe the sole arming path makes the device conformance read go silent — ` +
        `conformance-run.mjs exits 2 "unverifiable" rather than failing. Keep the dual arming.`,
    );
  }
});

test("the probe still arms on the explicit flag too (both paths, not either/or)", () => {
  const src = probeSource();
  assert.match(src, /const ENABLE_FLAG:\s*String\s*=\s*"--pd-probe"/);
  const parseArgs = functionBody(src, "_parse_args").join("\n");
  assert.match(parseArgs, /arg\s*==\s*ENABLE_FLAG/);
});

import { spawnSync as _spawn } from "node:child_process";
// ── The engine-switched CLI (Task 2.3: split into player-driven-cli.mjs) ──────
// The entry guard now delegates to player-driven-cli.mjs, which switches the static audit on the
// project's engine. This proves the behavioural `--frames` half runs on a UNITY project that has NO
// project.godot — the whole point of the split: a Godot-only CLI would have exited 2 reading it.
import { writeFileSync as _writeFile } from "node:fs";
import { makeTempDir as _makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng as _encodePng } from "./png-codec.mjs";

test("CLI: --frames judges a burst on a UNITY project with no project.godot (engine-switched static)", () => {
  const dir = _makeTempDir("pd-unity-");
  const still = { width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 0) };
  for (let i = 0; i < 4; i++) still.data[i * 4 + 3] = 255; // opaque alpha; still (player-driven) frames
  const pngs = ["a.png", "b.png", "c.png"].map((n) => {
    const p = _join(dir, n);
    _writeFile(p, _encodePng(still));
    return p;
  });
  const cli = _join(import.meta.dirname, "player-driven.mjs");
  const r = _spawn(
    process.execPath,
    [cli, "--engine", "unity", "--project", dir, "--frames", ...pngs, "--json"],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\n${r.stderr}\n${r.stdout}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.engine, "unity");
  assert.equal(out.static.ok, true, "no startup scripts in the temp project -> static passes");
  assert.equal(out.behavioural.verdict, "player-driven");
  assert.equal(out.ok, true);
});

test("CLI: --help prints usage via the CLI module (proves the entry guard delegates)", () => {
  const cli = _join(import.meta.dirname, "player-driven.mjs");
  const r = _spawn(process.execPath, [cli, "--help"], { windowsHide: true, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: player-driven\.mjs/);
});

test("a colour code in a string hides no activation after it; a real comment still does", () => {
  const verdict = (line) => auditScript(`extends Node\nfunc _ready():\n\t${line}\n`).verdict;
  const start = 'add_child(load("res://tests/conformance_driver.gd").new())';
  assert.equal(verdict(start), "unguarded", "the activation itself is known");
  assert.equal(verdict(`var c = "#ff0000"; ${start}`), "unguarded");
  assert.equal(verdict(`var c = "#ff0000" # ${start}`), "inert");
});
