// The containment RULES. The verdict is decided by resolving a reference, not by
// pattern-matching it, so the tests that matter most are the ones proving a `../` which
// comes back inside is fine and a `../` in prose is never extracted at all.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  escapingReferences,
  extractRefs,
  gameRootSwallowsHarness,
  harnessArtifactInside,
  isAbsoluteRef,
  isBareSpecifier,
  isPortableScheme,
  nameVerdict,
  referenceEscape,
} from "./game-containment.mjs";

// ── the primitives ────────────────────────────────────────────────────────────

test("isAbsoluteRef: every host-absolute form", () => {
  for (const r of [
    "C:/games/x.png",
    "C:\\games\\x.png",
    "/home/u/x.png",
    "//share/x",
    "file:///c/x",
  ])
    assert.equal(isAbsoluteRef(r), true, r);
  for (const r of ["../x.png", "./x.png", "res://x.png", "phaser"])
    assert.equal(isAbsoluteRef(r), false, r);
});

test("isAbsoluteRef: on WEB a leading / is a served-root URL, not a filesystem escape", () => {
  // Caught against the REAL shipped template: phaser-vite/index.html loads its entry with
  // <script src="/src/main.ts">, which Vite serves from the project root — portable. A rule
  // that flagged it would have false-blocked every prototype's index.html.
  assert.equal(isAbsoluteRef("/src/main.ts", "web"), false);
  assert.equal(referenceEscape("/src/main.ts", "index.html", "web"), null);
  // Still absolute on the native engines; a drive/UNC path is absolute everywhere.
  assert.equal(isAbsoluteRef("/src/main.ts", "godot"), true);
  assert.equal(isAbsoluteRef("C:/x.png", "web"), true);
  assert.equal(isAbsoluteRef("//host/share/x", "web"), true);
});

test("isPortableScheme: engine-internal schemes travel with the tree", () => {
  for (const r of [
    "res://scenes/main.tscn",
    "user://save.dat",
    "uid://abc",
    "https://cdn/x.js",
    "data:image/png;base64,AA",
  ])
    assert.equal(isPortableScheme(r), true, r);
  assert.equal(isPortableScheme("../x"), false);
});

test("isBareSpecifier: an npm package is not a path", () => {
  for (const r of ["phaser", "three", "@scope/pkg", "phaser/src/x"])
    assert.equal(isBareSpecifier(r), true, r);
  for (const r of ["./local", "../up", "/abs", "res://x"])
    assert.equal(isBareSpecifier(r), false, r);
});

// ── the resolver: the actual decision ─────────────────────────────────────────

test("referenceEscape: a ../ that comes BACK inside is allowed", () => {
  // src/scenes/main.tscn → ../art/x.png = src/art/x.png. Still inside. Not a violation.
  assert.equal(referenceEscape("../art/x.png", "src/scenes/main.tscn"), null);
  assert.equal(referenceEscape("../../src/a.ts", "src/deep/nested/b.ts"), null);
});

test("referenceEscape: a ../ that LEAVES the tree is the defect", () => {
  // From scenes/ (depth 1), ../../ climbs one level ABOVE the game root.
  const e = referenceEscape("../../shared/art/x.png", "scenes/main.tscn");
  assert.equal(e.why, "resolves OUTSIDE the game directory");
  assert.equal(e.resolvesTo, "../shared/art/x.png");
  assert.ok(referenceEscape("../outside.png", "main.tscn"));
  // Depth is what decides it: the SAME reference from one level deeper stays inside.
  assert.equal(referenceEscape("../../shared/art/x.png", "src/scenes/main.tscn"), null);
});

test("referenceEscape: an absolute path is always an escape", () => {
  assert.match(referenceEscape("C:/art/x.png", "src/a.gd").why, /absolute path/);
  assert.match(referenceEscape("/usr/share/x.png", "src/a.gd").why, /absolute path/);
});

test("referenceEscape: engine-internal and project-relative forms pass", () => {
  for (const r of [
    "res://scenes/main.tscn",
    "user://save.dat",
    "Assets/Art/x.png",
    "src/main.ts",
    "phaser",
  ])
    assert.equal(referenceEscape(r, "src/a.gd"), null, r);
});

// ── extraction: only real reference syntax becomes a candidate ────────────────

test("extractRefs: a ../ in a COMMENT is never extracted (the false-positive guard)", () => {
  const gd = [
    "extends Node",
    "# see ../docs/design.md for why this exists",
    "## the art used to live in ../../shared/art/",
    'var s = "just a ../string literal"',
    "func _ready(): pass",
  ].join("\n");
  assert.deepEqual(extractRefs("godot", "src/a.gd", gd), []);
  assert.deepEqual(escapingReferences("godot", "src/a.gd", gd), []);
});

test("extractRefs: Godot preload / ext_resource / export_presets", () => {
  assert.deepEqual(extractRefs("godot", "a.gd", 'var x = preload("res://scenes/m.tscn")'), [
    "res://scenes/m.tscn",
  ]);
  assert.deepEqual(
    extractRefs(
      "godot",
      "m.tscn",
      '[ext_resource type="Texture2D" path="../../shared/x.png" id="1"]',
    ),
    ["../../shared/x.png"],
  );
  assert.ok(
    extractRefs("godot", "export_presets.cfg", 'export_path="../../builds/game.apk"').includes(
      "../../builds/game.apk",
    ),
  );
});

test("extractRefs: web imports, tsconfig, vite and package.json file: deps", () => {
  assert.deepEqual(
    extractRefs(
      "web",
      "src/main.ts",
      'import Phaser from "phaser";\nimport { a } from "../../shared/a";',
    ),
    ["phaser", "../../shared/a"],
  );
  assert.ok(
    extractRefs("web", "tsconfig.json", '{"extends":"../../tsconfig.base.json"}').includes(
      "../../tsconfig.base.json",
    ),
  );
  assert.ok(
    extractRefs(
      "web",
      "package.json",
      '{"dependencies":{"shared":"file:../../packages/shared"}}',
    ).includes("../../packages/shared"),
  );
  assert.ok(
    extractRefs("web", "tsconfig.json", '{"include":["src","../../shared"]}').includes(
      "../../shared",
    ),
  );
});

test("extractRefs: Unity asmdef and csproj", () => {
  assert.ok(
    extractRefs(
      "unity",
      "Game.Core.asmdef",
      '{"name":"Game.Core","reference":"../../Other/X.asmdef"}',
    ).includes("../../Other/X.asmdef"),
  );
  assert.ok(
    extractRefs("unity", "G.csproj", "<HintPath>../../libs/x.dll</HintPath>").includes(
      "../../libs/x.dll",
    ),
  );
});

test("extractRefs: a file the engine does not treat as reference-bearing yields nothing", () => {
  assert.deepEqual(extractRefs("godot", "README.md", 'preload("../../x.png")'), []);
  assert.deepEqual(extractRefs("web", "notes.txt", 'import x from "../../y"'), []);
});

// ── end to end ────────────────────────────────────────────────────────────────

test("escapingReferences: the real shapes that break a move", () => {
  const godot = escapingReferences(
    "godot",
    "scenes/main.tscn",
    '[ext_resource type="Texture2D" path="../../shared-art/hero.png" id="1"]\n[ext_resource type="Script" path="res://scripts/p.gd" id="2"]',
  );
  assert.equal(godot.length, 1);
  assert.equal(godot[0].ref, "../../shared-art/hero.png");

  const web = escapingReferences(
    "web",
    "src/main.ts",
    'import Phaser from "phaser";\nimport cfg from "../../../tooling/cfg";\nimport { a } from "./local";',
  );
  assert.equal(web.length, 1);
  assert.equal(web[0].ref, "../../../tooling/cfg");
});

test("escapingReferences: a fully self-contained file is clean", () => {
  const clean = [
    'import Phaser from "phaser";',
    'import { Boot } from "./scenes/Boot";',
    'import cfg from "../config/game";',
  ].join("\n");
  assert.deepEqual(escapingReferences("web", "src/deep/main.ts", clean), []);
});

// ── direction IN: harness files inside the game ───────────────────────────────

test("harnessArtifactInside: harness state in the game tree is a violation", () => {
  assert.equal(harnessArtifactInside(".playdreams/config.json"), ".playdreams");
  assert.equal(harnessArtifactInside("sub/.claude/settings.json"), ".claude");
  assert.equal(harnessArtifactInside("CLAUDE.md"), "CLAUDE.md");
  assert.equal(harnessArtifactInside("scripts/player.gd"), null);
  assert.equal(harnessArtifactInside("art/CLAUDE.md.png"), null, "a substring is not a match");
});

test("gameRootSwallowsHarness: a game dir of '.' cannot be separated", () => {
  const present = new Set([".playdreams", "docs", "project.godot"]);
  assert.equal(gameRootSwallowsHarness(".", present), ".playdreams");
  assert.equal(gameRootSwallowsHarness("Game", present), null, "a subdir does not swallow it");
  assert.equal(
    gameRootSwallowsHarness(".", new Set(["project.godot"])),
    null,
    "no harness present",
  );
});

// ── the name PREFERENCE ───────────────────────────────────────────────────────

test("nameVerdict: Game/ preferred for Godot+Unity, ANY name fine for web", () => {
  assert.equal(nameVerdict("godot", "Game").ok, true);
  assert.equal(nameVerdict("unity", "Game").ok, true);
  const off = nameVerdict("godot", "MyGame");
  assert.equal(off.ok, false);
  assert.match(off.reason, /a preference, not a requirement/);
  // Web has no preferred name at all — prototypes/<id>/ is correct as-is.
  assert.equal(nameVerdict("web", "prototypes/orbit-runner").ok, true);
  assert.equal(nameVerdict("web", "anything").ok, true);
});
