// LIVE Godot proof of Stage 4 on a synthetic fixture project (never a game project). Opt-in: runs only
// with PD_GODOT_LIVE=1 and GODOT_BIN pointing at an existing Godot 4.6/4.7 binary; otherwise every
// test SKIPS with the reason. Flow: propose + approve a reference of the approved build, then the
// scenario and timing checks pass on that build and FAIL when the bloom is sped up or a node
// reappears. The pure-core equivalents run always (sequence-verdict / feature-reference tests).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run as checks } from "./feature-checks.mjs";
import { run as reference } from "./feature-reference.mjs";
import {
  contract,
  FID,
  ownerFeedback,
  SCENARIO,
  scenarioCheck,
} from "./lib/feature-checks-fixture.mjs";
import { readEvents } from "./lib/feature-events-store.mjs";
import { scenarioRel } from "./lib/feature-scenario.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

const BIN = process.env.GODOT_BIN;
const skip =
  process.env.PD_GODOT_LIVE !== "1"
    ? "set PD_GODOT_LIVE=1 (and GODOT_BIN) to run the live Godot proof"
    : !BIN || !existsSync(BIN)
      ? `GODOT_BIN ${BIN ?? "(unset)"} does not exist`
      : false;

const sceneScript = ({ speed = 1, petal = false }) => `extends Node2D

const SPEED := ${speed.toFixed(1)}
const PETAL := ${petal}
var _t := 0.0
var _started := false
var _ended := false
var _lotus := ColorRect.new()
var _petal := ColorRect.new()


func _ready() -> void:
	var bg := ColorRect.new()
	bg.color = Color(0.1, 0.2, 0.4)
	bg.size = Vector2(720, 1280)
	add_child(bg)
	var stripe := ColorRect.new()
	stripe.color = Color(0.9, 0.8, 0.2)
	stripe.position = Vector2(0, 1000)
	stripe.size = Vector2(720, 120)
	add_child(stripe)
	_lotus.color = Color(0.95, 0.75, 0.85)
	add_child(_lotus)
	_petal.color = Color(1, 0, 0)
	_petal.position = Vector2(540, 60)
	_petal.size = Vector2(140, 140)
	_petal.visible = false
	add_child(_petal)
	_layout(0.0)


func _process(delta: float) -> void:
	_t += delta
	var p := clampf((_t - 0.3) * SPEED / 0.6, 0.0, 1.0)
	if not _started and _t >= 0.3:
		_started = true
		Screenshot.feature_event("bloom_start")
	if _started and not _ended and p >= 1.0:
		_ended = true
		Screenshot.feature_event("bloom_end")
		_petal.visible = PETAL
	_layout(p)


func _layout(p: float) -> void:
	var half := 60.0 + 200.0 * p
	_lotus.position = Vector2(360.0 - half, 640.0 - half)
	_lotus.size = Vector2(half * 2.0, half * 2.0)
`;

function fixture() {
  const root = makeTempDir("pd-fchk-live-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(
      path.join(root, rel),
      typeof body === "string" ? body : JSON.stringify(body, null, 2),
    );
  };
  const harness = repoRoot(import.meta.url);
  for (const f of ["screenshot.gd", "capture_flow.gd", "capture_rects.gd", "feature_markers.gd"]) {
    mkdirSync(path.join(root, "Game/autoloads"), { recursive: true });
    copyFileSync(path.join(harness, "autoloads", f), path.join(root, "Game/autoloads", f));
  }
  w(".playdreams/config.json", { engine: "godot", gameDir: "Game" });
  w(
    "Game/project.godot",
    '[application]\nconfig/name="PD Feature Live"\nrun/main_scene="res://scenes/bloom.tscn"\nconfig/features=PackedStringArray("4.6")\n\n[autoload]\nScreenshot="*res://autoloads/screenshot.gd"\n\n[display]\nwindow/size/viewport_width=720\nwindow/size/viewport_height=1280\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n',
  );
  w(
    "Game/scenes/bloom.tscn",
    '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scenes/bloom.gd" id="1"]\n\n[node name="Bloom" type="Node2D"]\nscript = ExtResource("1")\n',
  );
  w("Game/scenes/bloom.gd", sceneScript({}));
  const checksList = [
    scenarioCheck(),
    {
      id: "bloom.timing",
      kind: "timing",
      required: true,
      target: scenarioRel(FID, "bloom"),
      clauses: ["R1.1"],
    },
  ];
  w(
    `docs/features/${FID}.md`,
    `# Bloom\n\n**Status:** in progress\n**Contract:** ${FID}.contract.json\n`,
  );
  w(`docs/features/${FID}.contract.json`, contract(checksList));
  const spec = {
    ...SCENARIO,
    entry: { scene: "res://scenes/bloom.tscn" },
    seed: undefined,
    burst: { frames: 20, intervalFrames: 2 },
    tolerances: { frameDelta: 10, maxDiffFraction: 0.01, eventMs: 70 },
    stages: [{ from: "bloom_start", to: "bloom_end", minMs: 400 }],
  };
  w(scenarioRel(FID, "bloom"), spec);
  return { root, setBuild: (o) => w("Game/scenes/bloom.gd", sceneScript(o)) };
}

const run = (root, extra = []) =>
  checks(["run", "--feature", FID, "--root", root, "--no-record", "--json", ...extra], {
    inject: { events: readEvents(root) },
  });

test("LIVE: a scenario check passes on the approved build and fails when sped up or a node reappears", {
  skip,
  timeout: 900000,
}, async () => {
  const { root, setBuild } = fixture();
  const p = await reference(["propose", "--feature", FID, "--scenario", "bloom", "--root", root]);
  assert.equal(p.code, 0, p.err);
  const a = await reference([
    "approve",
    "--feature",
    FID,
    "--candidate",
    "1",
    "--source",
    String(ownerFeedback(root)),
    "--root",
    root,
  ]);
  assert.equal(a.code, 0, a.err);
  const ok = await run(root);
  assert.equal(ok.code, 0, ok.out);
  setBuild({ speed: 2 });
  const fast = await run(root);
  assert.equal(fast.code, 1, fast.out);
  const r = JSON.parse(fast.out).results;
  assert.equal(r.find((x) => x.check === "bloom.sequence").status, "fail");
  assert.equal(r.find((x) => x.check === "bloom.timing").status, "fail");
  setBuild({ petal: true });
  const petal = await run(root, ["--check", "bloom.sequence"]);
  assert.equal(petal.code, 1, petal.out);
  assert.match(petal.out, /pixels differ/);
});
