// G2: per-checkout build scope over a temp Godot tree (plan 2026-11-20 §4.1, §10).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildScope, inGame } from "./art-build-scope.mjs";
import { classifyLocation } from "./art-registry-media.mjs";
import { usageIndex } from "./art-usages.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const PRESETS = `[preset.0]

name="Web"
platform="Web"
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="assets/art/tiles/*/_raw/*"

[preset.1]

name="Android"
platform="Android"
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="assets/art/tiles/*/_raw/*"

[preset.2]

name="iOS"
platform="iOS"
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="assets/art/tiles/*/_raw/*, scenes/debug/*"
`;

const RESOURCES = `[preset.0]

name="Web"
platform="Web"
export_filter="resources"
export_files=PackedStringArray("res://scenes/main.tscn")
include_filter=""
exclude_filter=""
`;

const PROJECT = `config_version=5

[autoload]

Global="*res://autoload/global.gd"
`;

function write(root, rel, text = "x") {
  const abs = join(root, rel);
  fs.mkdirSync(dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function tree({ presets = PRESETS, targets = ["web", "android", "ios"], engine = "godot" } = {}) {
  const root = makeTempDir("g2-scope-");
  write(
    root,
    ".playdreams/config.json",
    JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }),
  );
  if (targets) write(root, ".playdreams/var/state/scope-state.json", JSON.stringify({ targets }));
  if (engine === "godot") {
    write(root, "Game/project.godot", PROJECT);
    if (presets) write(root, "Game/export_presets.cfg", presets);
  } else if (engine === "unity") fs.mkdirSync(join(root, "Game/Assets"), { recursive: true });
  write(root, "Game/art/a.png");
  write(root, "Game/art/a.png.import", 'importer="texture"\n');
  write(root, "Game/art/fresh.png"); // no .import yet: export imports it first
  write(root, "Game/candidates/.gdignore", "");
  write(root, "Game/candidates/x.png");
  write(root, "Game/.godot/imported/y.png");
  write(root, "Game/art/skip.png");
  write(root, "Game/art/skip.png.import", 'importer="skip"\n');
  write(root, "Game/clip.mp4");
  write(root, "Game/assets/art/tiles/t1/_raw/r.png");
  write(root, "Game/scenes/debug/d.png");
  write(root, "art/wip/z.png");
  return root;
}

const q = (scope, rel) => inGame(scope, rel);

test("presets: gdignore, .godot, skip, mp4 and outside res are never in game", () => {
  const root = tree();
  const scope = buildScope(root);
  assert.equal(q(scope, "Game/art/a.png").inGame, true);
  assert.equal(q(scope, "Game/art/a.png").basis, "godot-presets");
  assert.equal(q(scope, "Game/art/a.png").approximate, false);
  assert.deepEqual(q(scope, "Game/art/a.png").presets, ["Web", "Android", "iOS"]);
  assert.match(q(scope, "Game/art/a.png").reason, /In game: Web, Android, iOS/);
  assert.equal(q(scope, "Game/art/fresh.png").inGame, true);
  assert.equal(q(scope, "Game/candidates/x.png").inGame, false);
  assert.match(q(scope, "Game/candidates/x.png").reason, /\.gdignore/);
  assert.equal(q(scope, "Game/.godot/imported/y.png").inGame, false);
  assert.equal(q(scope, "Game/art/skip.png").inGame, false);
  assert.match(q(scope, "Game/art/skip.png").reason, /skip/);
  assert.equal(q(scope, "Game/clip.mp4").inGame, false);
  assert.equal(q(scope, "Game/assets/art/tiles/t1/_raw/r.png").inGame, false);
  assert.match(q(scope, "Game/assets/art/tiles/t1/_raw/r.png").reason, /_raw/);
  assert.equal(q(scope, "art/wip/z.png").inGame, false);
  assert.match(q(scope, "art/wip/z.png").reason, /outside res:\/\//);
  assert.equal(q(scope, "Game/data/credits.md").inGame, true);
});

test("targets come from scope-state: iOS only drops scenes/debug, all targets keep it", () => {
  const all = buildScope(tree());
  assert.equal(q(all, "Game/scenes/debug/d.png").inGame, true);
  assert.deepEqual(q(all, "Game/scenes/debug/d.png").presets, ["Web", "Android"]);
  const ios = buildScope(tree({ targets: ["ios"] }));
  assert.equal(q(ios, "Game/scenes/debug/d.png").inGame, false);
  assert.deepEqual(q(ios, "Game/art/a.png").presets, ["iOS"]);
  const none = buildScope(tree({ targets: null }));
  assert.deepEqual(q(none, "Game/art/a.png").presets, ["Web", "Android", "iOS"]);
  const passed = buildScope(tree(), { targets: ["android"] });
  assert.deepEqual(q(passed, "Game/art/a.png").presets, ["Android"]);
});

test("no export_presets.cfg: every importable file, basis godot-no-presets", () => {
  const scope = buildScope(tree({ presets: null }));
  const a = q(scope, "Game/art/a.png");
  assert.equal(a.inGame, true);
  assert.equal(a.basis, "godot-no-presets");
  assert.match(a.reason, /no export presets/);
  assert.equal(q(scope, "Game/candidates/x.png").inGame, false);
  assert.equal(q(scope, "Game/art/skip.png").inGame, false);
  assert.equal(q(scope, "Game/clip.mp4").inGame, false);
});

test("an .import switching to importer=skip changes the next query, presets untouched", () => {
  const root = tree();
  const scope = buildScope(root);
  assert.equal(q(scope, "Game/art/a.png").inGame, true);
  write(root, "Game/art/a.png.import", 'importer="skip"\n');
  assert.equal(q(buildScope(root), "Game/art/a.png").inGame, false);
  assert.equal(q(scope, "Game/art/a.png").inGame, false);
});

test("resources mode: a dependency edge added in a scene changes the next query", () => {
  const root = tree({ presets: RESOURCES });
  write(root, "Game/scenes/main.tscn", "[gd_scene]\n");
  write(root, "Game/autoload/global.gd", 'const T = preload("res://art/auto.png")\n');
  write(root, "Game/art/auto.png");
  write(root, "Game/art/b.png");
  const checkout = { id: "w-main", root };
  const scope1 = buildScope(root, { usages: usageIndex(root, checkout) });
  assert.equal(q(scope1, "Game/scenes/main.tscn").inGame, true);
  assert.equal(q(scope1, "Game/art/b.png").inGame, false);
  assert.equal(q(scope1, "Game/art/auto.png").inGame, true, "autoloads are exported roots");
  assert.equal(q(scope1, "Game/autoload/global.gd").inGame, true);
  write(root, "Game/scenes/main.tscn", '[gd_scene]\n[ext_resource path="res://art/b.png"]\n');
  const usages2 = usageIndex(root, checkout);
  const scope2 = buildScope(root, { usages: usages2 });
  assert.equal(q(scope2, "Game/art/b.png").inGame, true);
  assert.match(q(scope2, "Game/art/b.png").reason, /dependency/);
  assert.notEqual(scope1.signature, scope2.signature, "usage index revision is in the signature");
});

function counting() {
  const reads = new Map();
  const fsLike = {
    ...fs,
    readFileSync(p, ...rest) {
      const name = String(p).replace(/\\/g, "/").split("/").pop();
      reads.set(name, (reads.get(name) ?? 0) + 1);
      return fs.readFileSync(p, ...rest);
    },
  };
  return { fsLike, reads };
}

test("memo: presets parsed once, invalidated by export_presets.cfg; .gdignore read per query", () => {
  const root = tree();
  const { fsLike, reads } = counting();
  const s1 = buildScope(root, { fsLike });
  const s2 = buildScope(root, { fsLike });
  assert.equal(reads.get("export_presets.cfg"), 1);
  assert.equal(s1.signature, s2.signature);
  write(root, "Game/export_presets.cfg", PRESETS.replace("scenes/debug/*", "art/*"));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(join(root, "Game/export_presets.cfg"), later, later);
  const s3 = buildScope(root, { fsLike });
  assert.equal(reads.get("export_presets.cfg"), 2);
  assert.notEqual(s3.signature, s1.signature);
  assert.deepEqual(q(s3, "Game/art/a.png").presets, ["Web", "Android"]);
  write(root, "Game/art/.gdignore", "");
  assert.equal(q(buildScope(root, { fsLike }), "Game/art/a.png").inGame, false);
  assert.equal(reads.get("export_presets.cfg"), 2, ".gdignore never re-parses the presets");
});

test("census revision is part of the signature", () => {
  const root = tree();
  const a = buildScope(root, { census: { gen: 1 } });
  const b = buildScope(root, { census: { gen: 2 } });
  assert.notEqual(a.signature, b.signature);
});

test("Unity and web roots use the game-dir rule, approximate", () => {
  for (const engine of ["unity", "web"]) {
    const scope = buildScope(tree({ engine }));
    const v = q(scope, "Game/art/a.png");
    assert.equal(v.inGame, true, engine);
    assert.equal(v.approximate, true);
    assert.equal(v.basis, "game-dir");
    assert.match(v.reason, /approximate/);
    assert.equal(q(scope, "art/wip/z.png").inGame, false);
  }
});

// Fix 2 (plan 2026-12-13 gallery flood): web = served folders, Unity = Assets/ + Packages/.
function engineRepo(cfg) {
  const root = makeTempDir("g2-served-");
  write(root, ".playdreams/config.json", JSON.stringify(cfg));
  return root;
}

test("web workspace: only a prototype's public/, src/ and assets/ are in game", () => {
  const ws = { engine: "web", gameDir: ".", gameDirMode: "prototypes-workspace" };
  const scope = buildScope(engineRepo(ws));
  assert.equal(q(scope, "prototypes/x/captures/a.png").inGame, false);
  for (const rel of [
    "prototypes/x/public/assets/a.png",
    "prototypes/x/src/art/a.png",
    "prototypes/x/assets/a.png",
  ])
    assert.equal(q(scope, rel).inGame, true, rel);
  const v = q(scope, "prototypes/x/public/a.png");
  assert.equal(v.approximate, true);
  assert.match(v.reason, /prototypes\/x\/public/);
  assert.match(q(scope, "prototypes/x/captures/a.png").reason, /not a served folder/);
  // captures/ is a screenshot tree (owner request 2026-12-16): its own Gallery chip, never In Game.
  assert.equal(classifyLocation("prototypes/x/captures/a.png", ws), "screenshot");
  assert.equal(classifyLocation("prototypes/x/public/a.png", ws), "build");
});

test("web subdir and Unity subdir: served folders only", () => {
  const web = buildScope(engineRepo({ engine: "web", gameDir: "game", gameDirMode: "subdir" }));
  assert.equal(q(web, "game/public/a.png").inGame, true);
  assert.equal(q(web, "game/shots/a.png").inGame, false);
  const unity = buildScope(engineRepo({ engine: "unity", gameDir: "Game", gameDirMode: "subdir" }));
  assert.equal(q(unity, "Game/Assets/a.png").inGame, true);
  assert.equal(q(unity, "Game/Packages/p/a.png").inGame, true);
  assert.equal(q(unity, "Game/Builds/a.png").inGame, false);
  assert.equal(q(unity, "Game/Recordings/a.png").inGame, false);
});

test("godot: a configured engine leaves every verdict byte-identical", () => {
  const rels = ["Game/art/a.png", "Game/art/fresh.png", "Game/candidates/x.png", "art/wip/z.png"];
  const plain = tree();
  const configured = tree();
  write(
    configured,
    ".playdreams/config.json",
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  const a = buildScope(plain);
  const b = buildScope(configured);
  assert.ok(rels.length > 0);
  for (const rel of rels) assert.equal(JSON.stringify(q(b, rel)), JSON.stringify(q(a, rel)), rel);
});
