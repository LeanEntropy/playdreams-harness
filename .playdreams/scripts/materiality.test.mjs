import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  ASSET_ROOT,
  cellName,
  ENGINE_ARTIFACTS,
  levelRows,
  MATERIALITY_CONCEPTS,
  markdownTables,
  materialityVerdict,
  materialityWork,
  pieceFamilies,
  screenInventory,
} from "./materiality.mjs";

const CLI = fileURLToPath(new URL("./materiality.mjs", import.meta.url));

// A real project on disk. Every derivation reads design documents and an engine tree, so mocking
// the filesystem away would test something other than what runs.
const SCREENS = [
  "| # | Screen / popup | Kind | Status |",
  "|---|---|---|---|",
  "| S1 | **Home** | full screen | `[observed]` |",
  "| S2 | **Coin Shop** | full screen | `[observed]` |",
  "| P1 | **More Lives!** | modal card over Home | `[observed]` |",
  "| X1 | **Ticket booth** | Home prop, possibly a screen | `[unknown]` |",
].join("\n");

const GDD = [
  "The gameplay HUD carries the Balls badge.",
  "",
  "| Piece | Shape primitive | Mass |",
  "|---|---|---|",
  "| crate | box | 0.75 |",
  "| jar | cylinder | 0.48 |",
  "",
  "| Piece family | `break_impulse` |",
  "|---|---|",
  "| **jar** (glass) | 0.0 |",
  "| **stone block, tin can** (rigid) | high |",
].join("\n");

function project({
  engine = "godot",
  gameDir = "Game",
  screens = SCREENS,
  gdd = GDD,
  levels = "level,balls\n1,10\n2,12\n",
  files = null,
  extra = {},
} = {}) {
  const root = makeTempDir("materiality-");
  const put = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(".playdreams/config.json", JSON.stringify({ engine, gameDir }));
  if (screens !== null) put("docs/screens-flowchart.md", screens);
  if (gdd !== null) put("docs/GDD.md", gdd);
  if (levels !== null) put("docs/levels-reference.csv", levels);
  // The COMPLIANT tree: a scene per named screen and popup, a HUD, an object file and an image
  // per piece family, editable level data, and exactly one `art/` root inside the engine project.
  const compliant = {
    "project.godot": "config_version=5\n",
    "screens/home.tscn": "[gd_scene]\n",
    "screens/coin_shop.tscn": "[gd_scene]\n",
    "popups/more_lives.tscn": "[gd_scene]\n",
    "ui/hud.tscn": "[gd_scene]\n",
    "objects/crate.tscn": "[gd_scene]\n",
    "objects/jar.tscn": "[gd_scene]\n",
    "objects/block.tscn": "[gd_scene]\n",
    "objects/can.tscn": "[gd_scene]\n",
    "art/textures/crate.png": "png",
    "art/textures/jar.png": "png",
    "art/textures/block.png": "png",
    "art/textures/can.png": "png",
    "levels/levels.json": "[]",
  };
  for (const [rel, body] of Object.entries(files ?? compliant)) put(join(gameDir, rel), body);
  for (const [rel, body] of Object.entries(extra)) put(rel, body);
  return root;
}

const v = (root) => materialityVerdict({ root });
const byId = (verdict, id) => verdict.concepts.find((c) => c.concept === id);

// ── the property the whole file exists for ──────────────────────────────────
test("PASSES: a compliant tree satisfies every concept", () => {
  const r = v(project());
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
  assert.deepEqual(
    r.concepts.map((c) => c.concept),
    MATERIALITY_CONCEPTS,
  );
  assert.ok(r.concepts.every((c) => c.status === "satisfied"));
});

test("FIRES: a screen the flowchart names with no scene file is a violation", () => {
  const root = project();
  // Same tree, minus the Coin Shop scene.
  const bare = v(project({ files: { "project.godot": "config_version=5\n" } }));
  assert.equal(bare.ok, false);
  const s = byId(bare, "screen");
  assert.equal(s.status, "violated");
  assert.deepEqual(s.missing, ["S1 Home", "S2 Coin Shop"]);
  assert.match(s.why, /have NO \.tscn/);
  assert.equal(byId(v(root), "screen").status, "satisfied", "the control passes");
});

test("FIRES: a popup with no scene is reported apart from the screens", () => {
  const r = v(
    project({
      files: { "project.godot": "x", "screens/home.tscn": "s", "screens/coin_shop.tscn": "s" },
    }),
  );
  assert.equal(byId(r, "screen").status, "satisfied");
  assert.equal(byId(r, "popup").status, "violated");
  assert.deepEqual(byId(r, "popup").missing, ["P1 More Lives!"]);
});

test("a screen the design records as [unknown] is EXCLUDED, not demanded", () => {
  const r = v(project());
  assert.equal(r.excluded.length, 1);
  assert.equal(r.excluded[0].id, "X1");
  assert.ok(!byId(r, "screen").expected.some((e) => e.includes("Ticket")));
});

// ── fail closed: unknown is a violation, never an exemption ─────────────────
test("FAILS CLOSED: an unparseable design document yields `unknown` and unknown is a violation", () => {
  const r = v(project({ screens: "there is no table here, only prose about screens" }));
  assert.equal(r.ok, false);
  for (const id of ["screen", "popup"]) {
    assert.equal(byId(r, id).status, "unknown");
    assert.match(byId(r, id).why, /no screen-inventory table found/);
  }
  assert.ok(
    r.violations.some((c) => c.concept === "screen"),
    "an unknown must appear in the violations, not beside them",
  );
});

test("FAILS CLOSED: an ABSENT design document is unknown, not a clean sheet", () => {
  const r = v(project({ screens: null, gdd: null }));
  assert.equal(r.ok, false);
  for (const id of ["screen", "popup", "gameplayObject", "texture"])
    assert.equal(byId(r, id).status, "unknown");
});

test("FAILS CLOSED: an unknown engine checks nothing and therefore passes nothing", () => {
  const r = v(project({ engine: "unreal" }));
  assert.equal(r.ok, false);
  assert.equal(r.concepts.length, MATERIALITY_CONCEPTS.length);
  assert.ok(r.concepts.every((c) => c.status === "unknown"));
  assert.match(r.concepts[0].why, /no artifact mapping exists/);
  assert.equal(r.violations.length, MATERIALITY_CONCEPTS.length);
});

// THE G36 INVERSION, asserted directly. tree-convention-gate did
// `if (!isEngineProject) return {block:false}` and was inert for this project's entire life.
test("FAILS CLOSED: no engine project under config.gameDir is the VIOLATION, never the off-switch", () => {
  const r = v(project({ files: {} })); // docs exist, engine tree does not
  assert.equal(r.ok, false);
  assert.equal(byId(r, "engineProject").status, "violated");
  assert.match(byId(r, "engineProject").why, /nothing-enumerated is a violation, never a pass/);
  assert.ok(
    r.violations.length >= 5,
    "an absent engine project must make EVERY artifact concept fail, not silently pass on an empty enumeration",
  );
});

test("an enumeration that comes out empty is undetermined, not clean", () => {
  const r = v(project({ gdd: "| Piece | Shape |\n|---|---|\n" }));
  assert.equal(byId(r, "gameplayObject").status, "unknown");
  assert.match(byId(r, "gameplayObject").why, /passes vacuously/);
});

// ── the one visual-asset root ───────────────────────────────────────────────
test("FIRES: two visual-asset roots is a violation naming both", () => {
  const root = project();
  mkdirSync(join(root, "Game", "assets", "ui"), { recursive: true });
  writeFileSync(join(root, "Game", "assets", "ui", "x.png"), "png");
  const a = byId(v(root), "assetRoot");
  assert.equal(a.status, "violated");
  assert.deepEqual(a.found.sort(), ["Game/art", "Game/assets"]);
  assert.match(a.why, /2 visual-asset roots exist/);
});

test("PASSES: `art/` alone inside the engine project", () => {
  assert.equal(byId(v(project()), "assetRoot").status, "satisfied");
});

test("FIRES: `assets/` alone is a violation naming the required rename", () => {
  const files = { "project.godot": "x", "assets/textures/jar.png": "png" };
  const a = byId(v(project({ files })), "assetRoot");
  assert.equal(a.status, "violated");
  assert.match(a.why, /rename it to `Game\/art`/);
  assert.match(a.why, /Unity's project root is mandatorily `Assets\/`/);
});

test("FIRES: an `art/` outside the engine project cannot be imported by the engine", () => {
  const files = { "project.godot": "x" };
  const root = project({ files, extra: { "art/tiles/x.png": "png" } });
  const a = byId(v(root), "assetRoot");
  assert.equal(a.status, "violated");
  assert.match(a.why, /sits OUTSIDE the engine project/);
});

test("`art/textures/` is the PRESCRIBED layout and must not read as a second root", () => {
  assert.equal(byId(v(project()), "assetRoot").found.length, 1);
});

// ── the remaining concepts ──────────────────────────────────────────────────
test("FIRES: a piece family with no object file, and a material is not an object file", () => {
  const files = {
    "project.godot": "x",
    // The bake's material resources — real, useful, and NOT gameplay objects.
    "art/materials/piece_jar.tres": "[gd_resource]",
    "art/materials/piece_crate.tres": "[gd_resource]",
  };
  const r = v(project({ files }));
  const g = byId(r, "gameplayObject");
  assert.equal(g.status, "violated");
  assert.deepEqual(g.missing, ["block", "can", "crate", "jar"]);
});

test("multi-word families reduce to their head noun — `stone block` and `tin can` are block and can", () => {
  const f = pieceFamilies(GDD);
  assert.deepEqual(f.families, ["block", "can", "crate", "jar"]);
});

test("FIRES: a texture that lives only as a runtime Image is a violation", () => {
  const files = {
    "project.godot": "x",
    "objects/jar.tscn": "s",
    "objects/crate.tscn": "s",
    "objects/block.tscn": "s",
    "objects/can.tscn": "s",
  };
  const t = byId(v(project({ files })), "texture");
  assert.equal(t.status, "violated");
  assert.deepEqual(t.missing, ["block", "can", "crate", "jar"]);
});

test("FIRES: levels defined in code rather than as editable parameters", () => {
  const files = { "project.godot": "x", "scripts/levels.gd": "const LEVELS = [1,2,3]\n" };
  const l = byId(v(project({ files })), "level");
  assert.equal(l.status, "violated");
  assert.match(l.why, /no editable level data/);
});

test("FIRES: a design that names a HUD and a build with no HUD scene", () => {
  const files = { "project.godot": "x" };
  const h = byId(v(project({ files })), "hud");
  assert.equal(h.status, "violated");
  assert.match(h.why, /a HUD must be a scene or prefab/);
});

test("a CAPTURE of a texture is not a texture — screenshots/ is never counted as content", () => {
  const files = {
    "project.godot": "x",
    "screenshots/tex-jar.png": "png",
    "screenshots/tex-crate.png": "png",
  };
  assert.equal(byId(v(project({ files })), "texture").status, "violated");
});

// ── the per-engine mapping ──────────────────────────────────────────────────
test("Unity: a prefab is a scene, and the asset root is Assets/art", () => {
  const files = {
    "ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.0.1f1\n",
    "Assets/Screens/Home.prefab": "p",
    "Assets/Screens/CoinShop.prefab": "p",
    "Assets/UI/MoreLives.prefab": "p",
    "Assets/UI/Hud.prefab": "p",
    "Assets/Objects/Crate.prefab": "p",
    "Assets/Objects/Jar.prefab": "p",
    "Assets/Objects/Block.prefab": "p",
    "Assets/Objects/Can.prefab": "p",
    "Assets/art/Textures/crate.png": "png",
    "Assets/art/Textures/jar.png": "png",
    "Assets/art/Textures/block.png": "png",
    "Assets/art/Textures/can.png": "png",
    "Assets/Levels/levels.asset": "a",
  };
  const r = v(project({ engine: "unity", files }));
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
  assert.equal(byId(r, "assetRoot").found[0], "Game/Assets/art");
});

test("Web: a serialised scene is JSON or a DOM description, and levels are JSON", () => {
  const files = {
    "package.json": JSON.stringify({ dependencies: { phaser: "3" } }),
    "screens/home.json": "{}",
    "screens/coin-shop.html": "<div></div>",
    "screens/more-lives.json": "{}",
    "ui/hud.html": "<div></div>",
    "objects/crate.json": "{}",
    "objects/jar.json": "{}",
    "objects/block.json": "{}",
    "objects/can.json": "{}",
    "art/crate.png": "png",
    "art/jar.png": "png",
    "art/block.png": "png",
    "art/can.png": "png",
    "levels/levels.json": "[]",
  };
  const r = v(project({ engine: "web", files }));
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
});

test("every supported engine declares every artifact kind", () => {
  for (const [engine, spec] of Object.entries(ENGINE_ARTIFACTS))
    for (const kind of ["scene", "object", "image", "level", "markers"])
      assert.ok(spec[kind]?.length, `${engine} declares no ${kind}`);
});

// ── the bridge into workRemaining ───────────────────────────────────────────
test("every violation becomes outstanding work, and none of it is `implemented`", () => {
  const w = materialityWork(v(project({ files: {} })));
  assert.ok(w.length >= 5);
  assert.ok(w.every((s) => ["missing", "unknown"].includes(s.status)));
  assert.ok(w.every((s) => s.id.startsWith("materiality:") && s.mechanic && s.why));
  assert.deepEqual(materialityWork(v(project())), [], "a compliant tree owes nothing");
});

// ── parsers ─────────────────────────────────────────────────────────────────
test("markdown tables, cell names and level rows parse the shapes the docs actually use", () => {
  assert.equal(markdownTables(SCREENS).length, 1);
  assert.equal(markdownTables(SCREENS)[0].rows.length, 4);
  assert.equal(cellName("**Ticket booth (`…KETS`)** `[unknown]`"), "Ticket booth");
  assert.deepEqual(levelRows("level,balls\n1,10\n2,12\n"), { ok: true, levels: 2 });
  assert.equal(levelRows(null).ok, false);
  assert.equal(screenInventory(null).ok, false);
});

// ── the CLI contract ────────────────────────────────────────────────────────
const cli = (args, cwd) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, cwd, encoding: "utf8" });

test("CLI: exit 0 on a compliant tree, exit 1 on a violating one", () => {
  assert.equal(cli(["--root", project()], process.cwd()).status, 0);
  const bad = cli(["--root", project({ files: {} })], process.cwd());
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /\[materiality\] \d+ violation\(s\)/);
});

test("CLI: --json writes the verdict, and an unrecognised flag exits nonzero with usage", () => {
  const root = project({ files: {} });
  const out = join(root, "out", "materiality.json");
  assert.equal(cli(["--root", root, "--json", out], process.cwd()).status, 1);
  const doc = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(doc.ok, false);
  assert.ok(doc.violations.length);

  const bad = cli(["--root", root, "--wat"], process.cwd());
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unrecognised flag\(s\): --wat/);
  assert.match(bad.stderr, new RegExp(ASSET_ROOT));
});
