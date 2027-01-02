// @policy-exempt: end-to-end route proof on a temp project; the full suite runs it
// reference-unity-contract — the Arc 2 END-TO-END PROOF. One temp UNITY-shaped project whose scope
// ledger is written by the route's REAL init call (spawnSync of scope-state.mjs's initState+saveState,
// exactly as start-from-reference.md step 2 spells it — never a hand-built ledger), driven through the
// real Unity modules built in Tasks 2.3/2.4/2.6/2.7: the isolation probe reads the Unity project
// marker; the Unity scene binder wires a slot through GUID + fileID + field and refuses a binary scene;
// the Unity static player-driven audit passes an inert script and fails an autoplay/RuntimeInitialize
// driver; the idle burst is player-driven; the route ends done-unvalidated because Unity's capture path
// is agent-mediated; and the production gate refuses Unity source. The Godot negatives re-run here so a
// port that unified the two engines cannot silently break one. Every consequence is code from Arc 2.
//
// WHAT STAYS HONESTLY UNVERIFIABLE WITHOUT A LIVE EDITOR (Task 2.10). The serialization shapes here are
// TRIMMED from the read-only samples under __fixtures__/unity/ (Task 2.2); this file proves the modules
// behave over those shapes, NOT that they match a live project. So it makes NO claim about: the Unity
// MCP screenshot's real timing/size/provenance; the `tests-run` PlayMode payload shapes; the real 32-hex
// `.meta` GUIDs a live import assigns; or whether the C# activation shapes (Awake/Start/OnEnable,
// [RuntimeInitializeOnLoadMethod], the namespaced attribute form) match every real driver. Those are the
// live-editor validation Task 2.10 owns; the fixtures are calibration, not ground truth.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decide } from "../hooks/reference-production-gate.mjs";
import { bindProject } from "./art-scene-binding.mjs";
import { bindProjectUnity } from "./art-scene-binding-unity.mjs";
import { evaluateArtWiring, flatColourFact } from "./art-wired.mjs";
import { designProvenanceVerdict } from "./design-provenance.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, repoRoot } from "./paths.mjs";
import { auditProject, idleVerdict } from "./player-driven.mjs";
import { auditUnityProject, listProjectFiles } from "./player-driven-unity.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { absenceVerdict } from "./reference-absence.mjs";
import { adapterFor, skipDirRe } from "./reference-engine-adapter.mjs";
import { probeMarker } from "./reference-isolation.mjs";
import { completionVerdict, runRoute } from "./reference-route.mjs";
import { loadStateStrict, saveState } from "./scope-state.mjs";
import { loadSlots } from "./slots.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const HARNESS_ROOT = repoRoot(import.meta.url);
const SCOPE = ".playdreams/var/state/scope-state.json";
const MEASUREMENTS = ".playdreams/var/reference/measurements.json";
const ABSENCE = ".playdreams/var/reference/absence-list.json";
const okExec = () => "ok\n";

// 32-hex GUIDs — trimmed to a legible repeat; a live import assigns real ones (Task 2.10, header).
const G_BOARD = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const G_CAR = "cccccccccccccccccccccccccccccccc";
const G_IMG = "dddddddddddddddddddddddddddddddd";
const G_HUD = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const LEDGER = {
  schemaVersion: 2,
  measurements: [
    {
      id: "M-001",
      what: "HUD band top",
      value: 120,
      kind: "layout",
      aspect: "20:9",
      resolution: "1080x2400",
      citation: cite,
      evidenceImage: "evidence/M-001.png",
    },
  ],
};
const ABSENCE_COMPLETE = {
  schemaVersion: 1,
  dimension: "2d",
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [{ id: "gameplay", citation: cite }],
  families: [
    { id: "tile-face", coverageArgument: { rule: "x", dischargingEvent: "y", citation: cite } },
  ],
  gaps: [
    {
      id: "tray-capacity",
      question: "how many slots?",
      limitKind: "coverage",
      remedy: "film it",
      disposition: "supplied",
    },
  ],
};

// An 8-colour, non-flat PNG (clears art-wired's FLAT_COLOUR_CEILING of 6).
function eightColourPng() {
  const w = 4,
    h = 2,
    data = Buffer.alloc(w * h * 4);
  const cols = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [255, 255, 0],
    [0, 255, 255],
    [255, 0, 255],
    [128, 64, 32],
    [10, 200, 90],
  ];
  for (let i = 0; i < 8; i++) {
    const o = i * 4;
    data[o] = cols[i][0];
    data[o + 1] = cols[i][1];
    data[o + 2] = cols[i][2];
    data[o + 3] = 255;
  }
  return encodePng({ width: w, height: h, data });
}

const INERT_BOARD =
  "using UnityEngine;\npublic class Board : MonoBehaviour {\n  void Update() { }\n}\n";
const AUTOPLAY = `using UnityEngine;\npublic class Board : MonoBehaviour {\n  void Awake() { InvokeRepeating("Tick", 0f, 0.1f); StartCoroutine("RunAutoplay"); }\n}\n`;
const RUNTIME_INIT =
  'using UnityEngine;\npublic static class Boot {\n  [RuntimeInitializeOnLoadMethod]\n  static void Go() { UnityEngine.Object.Instantiate(Resources.Load("AutoplayDriver")); }\n}\n';

// THE ROUTE'S REAL INIT (start-from-reference.md step 2), run in its own node process with cwd = the
// temp project, so saveState writes the ledger to the temp tree exactly as the command does.
function realInit(root) {
  const url = pathToFileURL(join(SCRIPTS, "scope-state.mjs")).href;
  const code = `import(${JSON.stringify(url)}).then(m=>m.saveState(m.initState({name:'R',mode:'reference',lane:'production'})))`;
  const r = spawnSync(process.execPath, ["-e", code], {
    windowsHide: true,
    cwd: root,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(r.status, 0, `real init failed: ${r.stderr}`);
}

const w = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

// The full Unity-shaped project: marker, %YAML scene/prefabs, C# + .meta guids, an 8-colour image, the
// slots/provenance the art-wiring evaluator reads, and the ledger the REAL init writes then stamps.
function unityProject() {
  const root = makeTempDir("ruc-");
  w(root, "Game/ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.30f1\n");
  w(root, "Game/Assets/Scripts/Board.cs", INERT_BOARD);
  w(root, "Game/Assets/Scripts/Board.cs.meta", `guid: ${G_BOARD}\n`);
  w(
    root,
    "Game/Assets/Scripts/Car.cs",
    "using UnityEngine;\npublic class Car : MonoBehaviour {\n  // @art-slot entity=car piece=car-body\n  [SerializeField] private Sprite body;\n}\n",
  );
  w(root, "Game/Assets/Scripts/Car.cs.meta", `guid: ${G_CAR}\n`);
  w(
    root,
    "Game/Assets/Scripts/Hud.cs",
    "using UnityEngine;\npublic class Hud : MonoBehaviour {\n  public Sprite body;\n  void Update() { }\n}\n",
  );
  w(root, "Game/Assets/Scripts/Hud.cs.meta", `guid: ${G_HUD}\n`);
  mkdirSync(join(root, "Game/Assets/art"), { recursive: true });
  writeFileSync(join(root, "Game/Assets/art/car_body.png"), eightColourPng());
  w(
    root,
    "Game/Assets/art/car_body.png.meta",
    `fileFormatVersion: 2\nguid: ${G_IMG}\nTextureImporter:\n`,
  );
  w(
    root,
    "Game/Assets/Scenes/Main.unity",
    `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!1 &1\nGameObject:\n  m_Name: Board\n--- !u!114 &2\nMonoBehaviour:\n  m_GameObject: {fileID: 1}\n  m_Script: {fileID: 11500000, guid: ${G_BOARD}, type: 3}\n`,
  );
  w(
    root,
    "Game/Assets/Prefabs/Car.prefab",
    `%YAML 1.1\n--- !u!114 &2\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_CAR}, type: 3}\n  body: {fileID: 21300000, guid: ${G_IMG}, type: 3}\n`,
  );
  w(
    root,
    "Game/Assets/Prefabs/Hud.prefab",
    `%YAML 1.1\n--- !u!114 &3\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_HUD}, type: 3}\n  body: {fileID: 21300000, guid: ${G_IMG}, type: 3}\n`,
  );
  w(root, "slots.json", JSON.stringify({ slots: [{ id: "car-body", accepts: "image" }] }));
  w(
    root,
    "art-provenance.json",
    JSON.stringify({ slots: { "car-body": { rung: "extract", file: "Assets/art/car_body.png" } } }),
  );
  w(
    root,
    ".playdreams/config.json",
    JSON.stringify({ engine: "unity", gameDir: "Game", gameDirMode: "subdir" }),
  );
  realInit(root);
  const s = loadStateStrict(join(root, SCOPE));
  s.engine = { engineGate: "resolved", engine: "unity" };
  s.referenceIntake = { status: "validated" };
  s.templateScan = { status: "matched" };
  saveState(s, join(root, SCOPE));
  w(root, MEASUREMENTS, JSON.stringify(LEDGER));
  w(root, ABSENCE, JSON.stringify(ABSENCE_COMPLETE));
  w(root, "docs/game-brief.md", "# Core loop\n- pieces circulate until matched\n");
  return root;
}

// ── Assertion 1: the isolation probe reads the Unity project marker, per engine ─────────────────────
test("the isolation probe path is the Unity project marker (ProjectSettings/ProjectVersion.txt)", () => {
  const root = unityProject();
  assert.equal(probeMarker(root), "ProjectSettings/ProjectVersion.txt");
  // Engine-driven, not hard-coded: a Godot config resolves the Godot marker instead.
  const g = makeTempDir("ruc-g-");
  w(
    g,
    ".playdreams/config.json",
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  realInit(g);
  const gs = loadStateStrict(join(g, SCOPE));
  gs.engine = { engineGate: "resolved", engine: "godot" };
  saveState(gs, join(g, SCOPE));
  assert.equal(probeMarker(g), "project.godot");
});

// ── Assertion 2: the Unity scene binder wires the slot; a foreign class does not; binary → exit 2 ───
test("bindProjectUnity binds car-body; a foreign-class body does not change it; the art-wiring is ok", () => {
  const root = unityProject();
  const { bindings, unsupported } = bindProjectUnity(join(root, "Game"));
  assert.equal(unsupported.length, 0);
  assert.equal(bindings["car-body"].boundBy, "scene");
  assert.match(
    bindings["car-body"].from,
    /Car\.prefab/,
    "Hud.prefab's `body` belongs to Hud, not Car",
  );
  assert.deepEqual(bindings["car-body"].resourcePaths, ["Assets/art/car_body.png"]);

  const slots = loadSlots(join(root, "slots.json"));
  const provenance = JSON.parse(readFileSync(join(root, "art-provenance.json"), "utf8"));
  const facts = {
    "Assets/art/car_body.png": flatColourFact(
      readFileSync(join(root, "Game/Assets/art/car_body.png")),
    ),
  };
  const v = evaluateArtWiring({ slots, provenance, facts, bindings });
  assert.equal(v.ok, true, JSON.stringify(v.items));
});

test("a binary (non-%YAML) scene makes the art-wired CLI exit 2 — UNVERIFIABLE, never a silent pass", () => {
  const root = unityProject();
  w(root, "binproj/Assets/Scenes/Bin.unity", "not a yaml text asset\n");
  const r = spawnSync(
    process.execPath,
    [
      join(SCRIPTS, "art-wired.mjs"),
      "--slots",
      join(root, "slots.json"),
      "--provenance",
      join(root, "art-provenance.json"),
      "--project",
      join(root, "binproj"),
    ],
    { windowsHide: true, cwd: root, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /binary|unsupported|NOT CHECKED/i);
});

// ── Assertion 3: the Unity static player-driven audit — inert passes, drivers fail ──────────────────
test("auditUnityProject passes an inert startup script and fails autoplay / RuntimeInitialize drivers", () => {
  const root = unityProject();
  const skipRe = skipDirRe(adapterFor("unity"));
  const clean = auditUnityProject({
    projectRoot: join(root, "Game"),
    read: (p) => readFileSync(p, "utf8"),
    list: () => listProjectFiles(join(root, "Game"), { readdirSync, statSync, skipRe }),
  });
  assert.equal(clean.ok, true, clean.reason);

  const io = (board) => {
    const files = {
      "Assets/Scenes/Main.unity": `%YAML 1.1\n--- !u!114 &1\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_BOARD}, type: 3}\n`,
      "Assets/Scripts/Board.cs.meta": `guid: ${G_BOARD}\n`,
      "Assets/Scripts/Board.cs": board,
      "Assets/Scripts/Boot.cs.meta": `guid: ${G_HUD}\n`,
      "Assets/Scripts/Boot.cs": "public class Boot : MonoBehaviour { void Update() {} }",
    };
    return {
      read: (p) => {
        const k = p.replaceAll("\\", "/").replace(/^\/p\//, "");
        if (!(k in files)) throw new Error("ENOENT");
        return files[k];
      },
      list: () => Object.keys(files).map((k) => `/p/${k}`),
    };
  };
  assert.equal(
    auditUnityProject({ projectRoot: "/p", ...io(AUTOPLAY) }).ok,
    false,
    "autoplay on Awake",
  );
  // A [RuntimeInitializeOnLoadMethod] driver runs with no scene at all, yet is still an entry point.
  const rt = auditUnityProject({
    projectRoot: "/p",
    read: (p) =>
      ({
        "Assets/Scripts/Boot.cs.meta": `guid: ${G_BOARD}\n`,
        "Assets/Scripts/Boot.cs": RUNTIME_INIT,
      })[p.replaceAll("\\", "/").replace(/^\/p\//, "")],
    list: () => ["/p/Assets/Scripts/Boot.cs", "/p/Assets/Scripts/Boot.cs.meta"],
  });
  assert.equal(rt.ok, false, "a RuntimeInitializeOnLoadMethod driver is unguarded");
});

// ── Assertion 4: idle burst is player-driven; the CLI --frames … --record writes the Unity verdict ──
test("idleVerdict is player-driven over 8 idle frames, and the CLI --frames … --record exits 0", () => {
  const root = unityProject();
  const png = eightColourPng();
  const frames = [];
  for (let k = 0; k < 8; k++) {
    const p = join(root, "frames", `f${k}.png`);
    w(root, `frames/f${k}.png`, png);
    frames.push(p);
  }
  const decoded = frames.map((p) => decodePng(readFileSync(p)));
  assert.equal(idleVerdict(decoded).verdict, "player-driven");

  // The CLI writes its record to ITS OWN harness root (writeVerifyRecord resolves it from the module,
  // not --project — a real coupling, noted for Task 2.10). Run it from a private copy of the scripts
  // so the record lands there, never in the live checkout's var/state/ that concurrent tests share.
  const fvPath = join(HARNESS_ROOT, FEATURE_VERIFY);
  const live = existsSync(fvPath) ? readFileSync(fvPath, "utf8") : null;
  const copy = makeTempDir("ruc-harness-");
  cpSync(SCRIPTS, join(copy, ".playdreams", "scripts"), {
    recursive: true,
    filter: (src) => !/[\\/]node_modules([\\/]|$)|\.test\.mjs$/.test(src),
  });
  const r = spawnSync(
    process.execPath,
    [
      join(copy, ".playdreams", "scripts", "player-driven.mjs"),
      "--engine",
      "unity",
      "--project",
      join(root, "Game"),
      "--frames",
      ...frames,
      "--record",
    ],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rec = JSON.parse(readFileSync(join(copy, FEATURE_VERIFY), "utf8")).playerDriven;
  assert.equal(rec.staticVerdict, "clean", "the Unity static audit was clean");
  assert.equal(rec.verdict, "player-driven");
  assert.equal(rec.ok, true);
  const after = existsSync(fvPath) ? readFileSync(fvPath, "utf8") : null;
  assert.equal(after, live, "the live checkout's record is untouched");
});

// ── Assertion 5: the route ends done-unvalidated with exactly three agent-mediated rows (Unity) ─────
// Reuses the reference-route.test.mjs pattern (project()/okExec/completionVerdict): the provenance-
// sensitive rows still RUN and pass on their pixels, but Unity's editor-MCP capture path pins no
// provenance, so each is overlaid UNVERIFIED [agent-mediated].
function unityRouteProject() {
  const root = makeTempDir("ruc-route-");
  mkdirSync(join(root, "art"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "Game"), { recursive: true });
  w(
    root,
    ".playdreams/config.json",
    JSON.stringify({ engine: "unity", gameDir: "Game", gameDirMode: "subdir" }),
  );
  w(
    root,
    SCOPE,
    JSON.stringify({ mode: "reference", engine: { engineGate: "resolved", engine: "unity" } }),
  );
  w(
    root,
    "slots.json",
    JSON.stringify({
      slots: [{ id: "tile-face-symbol", indexAddressed: true }, { id: "button-icon" }],
    }),
  );
  w(root, "art/tile-face-symbol-00.png", "x");
  w(root, "art/button-icon.png", "x");
  w(root, "art-provenance.json", "{}");
  w(root, "art-face-identity.json", "{}");
  w(root, "icon-role-bindings.json", "{}");
  w(
    root,
    "measurements.json",
    JSON.stringify({
      schemaVersion: 1,
      measurements: [
        {
          id: "M-001",
          citation: { clip: "clip-01", frame: "f_00300", extraction: "native", fps: 30 },
        },
      ],
    }),
  );
  w(root, "absence-list.json", "{}");
  w(root, "content-roles.json", "{}");
  w(root, "pinned.json", "{}");
  w(root, "capture.png", "x");
  w(root, "Game/main.gd", "extends Node");
  w(
    root,
    "Game/play-witness.json",
    JSON.stringify({
      schemaVersion: 1,
      witnesses: [
        {
          id: "tap-scores",
          action: { type: "click" },
          expect: { path: "GameState.score", op: "gt", value: 0 },
        },
      ],
    }),
  );
  w(
    root,
    "results/reference-comparison.json",
    JSON.stringify({
      referenceComparison: {
        status: "PASS",
        screen: "gameplay",
        evidenceDir: "evidence",
        invariants: [],
      },
    }),
  );
  mkdirSync(join(root, "evidence"), { recursive: true });
  w(root, "docs/GDD.md", "# GDD");
  const route = {
    buildManifest: ["Game", "art", "docs"],
    slots: "slots.json",
    assetsRoot: "art",
    provenance: "art-provenance.json",
    identityManifest: "art-face-identity.json",
    roleBindings: "icon-role-bindings.json",
    measurements: "measurements.json",
    absenceList: "absence-list.json",
    docs: "docs",
    capture: "capture.png",
    contentRoles: "content-roles.json",
    buildRoot: "Game",
    pinnedFrames: "pinned.json",
    screen: "gameplay",
    playerDrivenArgs: ["--run"],
  };
  return { root, route };
}

test("runRoute (Unity) ends done-unvalidated with exactly three agent-mediated unverified rows", () => {
  const { root, route } = unityRouteProject();
  const r = runRoute(route, { root, exec: okExec });
  assert.deepEqual(r.problems, [], "every declared check still RAN and passed on its pixels");
  assert.deepEqual(
    r.unverified
      .filter((u) => u.class === "agent-mediated")
      .map((u) => u.id)
      .sort(),
    ["playerDriven", "referenceComparison", "runtimeCapture"],
  );
  assert.equal(r.mayClaimVerified, false);
  assert.equal(
    completionVerdict(r, { fingerprint: r.fingerprint.fingerprint }).terminal,
    "done-unvalidated",
  );
});

// ── Assertion 6: the production gate refuses Unity source; the brief stays a writable repair ────────
test("the production gate blocks Unity .cs/.prefab; docs/game-brief.md stays writable (repair)", () => {
  const root = unityProject();
  const gate = (file, absence) =>
    decide(
      { tool_input: { file_path: file } },
      () => loadStateStrict(join(root, SCOPE)),
      () => absence,
      () => "unity",
      { absence: absenceVerdict, design: (s) => designProvenanceVerdict({ root, state: s }) },
    );
  // No absence list: an evidence gap blocks code and scenes.
  assert.equal(gate("Game/Assets/Scripts/Board.cs", null).block, true);
  assert.equal(gate("Game/Assets/Prefabs/Car.prefab", null).block, true);
  // Absence complete but the brief's mechanics bullet is untagged: code/scenes block naming `design`,
  // while the brief itself is the repair that clears it and stays writable.
  const b1 = gate("Game/Assets/Scripts/Board.cs", ABSENCE_COMPLETE);
  assert.equal(b1.block, true);
  assert.match(b1.reason, /design/);
  assert.equal(gate("Game/Assets/Prefabs/Car.prefab", ABSENCE_COMPLETE).block, true);
  assert.equal(
    gate("docs/game-brief.md", ABSENCE_COMPLETE).block,
    false,
    "the brief is never gated by design",
  );
});

// ── Assertion 7: the Godot negatives re-run in the SAME file — the port must not break Godot ─────────
const DEFECTIVE_AUTOLOAD = `extends Node
func _ready() -> void:
	set_process(true)
	var driver: Object = load("res://pipeline/driver.gd").new()
	add_child(driver)
	driver.run_scenario("valid_match")
`;
test("Godot still binds through bindProject and still fails the defective self-playing autoload", () => {
  const g = makeTempDir("ruc-godot-");
  w(
    g,
    "scripts/tile.gd",
    "extends Node2D\n## @art-slot entity=tile piece=tile-body\n@export var tile_body: Texture2D\n",
  );
  w(
    g,
    "scenes/tile.tscn",
    '[gd_scene load_steps=3 format=3]\n[ext_resource type="Script" path="res://scripts/tile.gd" id="1_scr"]\n[ext_resource type="Texture2D" path="res://art/tile-body.png" id="2_body"]\n[node name="Tile" type="Node2D"]\nscript = ExtResource("1_scr")\ntile_body = ExtResource("2_body")\n',
  );
  w(g, "art/tile-body.png", "x");
  const { bindings } = bindProject(g);
  assert.equal(bindings["tile-body"].boundBy, "scene");
  assert.deepEqual(bindings["tile-body"].resourcePaths, ["res://art/tile-body.png"]);

  const bad = auditProject({
    projectGodot: '[autoload]\nProbe="*res://probe.gd"\n',
    readScript: () => DEFECTIVE_AUTOLOAD,
  });
  assert.equal(bad.ok, false, "an autoload that plays the game for you is never all-clear");
});
