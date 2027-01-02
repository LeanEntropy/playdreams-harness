import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { usageIndex, usagesOf } from "./art-usages.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CTX = { gameDir: "Game", gameDirMode: "subdir", devRepo: false };
const CACHE = ".playdreams/var/art/registry/checkouts/w-main.usages.json";
const co = (root) => ({ id: "w-main", root });

function tree(files) {
  const root = makeTempDir("u1-usages-");
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), data);
  }
  return root;
}
const sorted = (list) =>
  [...list].sort((a, b) => (a.file + a.line + a.kind < b.file + b.line + b.kind ? -1 : 1));

const GODOT = {
  "Game/project.godot": "config_version=5\n",
  "Game/art/hero.png": "png",
  "Game/art/hero.png.import": '[remap]\n\nimporter="texture"\nuid="uid://b7k2hero"\n',
  "Game/art/other.png": "png",
  "Game/scenes/main.tscn": [
    '[gd_scene load_steps=2 format=3 uid="uid://scene1"]',
    "",
    '[ext_resource type="Texture2D" uid="uid://b7k2hero" path="res://art/hero.png" id="1_a"]',
    "",
    '[node name="Main" type="Sprite2D"]',
    'texture = ExtResource("1_a")',
  ].join("\n"),
  "Game/res/theme.tres": '[gd_resource type="Theme" format=3]\nicon = "uid://b7k2hero"\n',
  "Game/scripts/hud.gd": [
    'const HERO = preload("res://art/hero.png")',
    "",
    'var other = load("res://art/hero.png")',
    'var unrelated = load("res://art/other.png")',
  ].join("\n"),
  "Game/notes.txt": "res://art/hero.png is not a reference file type\n",
};

test("godot: res:// paths and uid:// from the .import, with line numbers", () => {
  const root = tree(GODOT);
  const index = usageIndex(root, co(root), { ctx: CTX });
  assert.equal(index.complete, true);
  const got = sorted(usagesOf(index, root, "Game/art/hero.png"));
  assert.deepEqual(got, [
    { file: "Game/res/theme.tres", line: 2, kind: "uid" },
    { file: "Game/scenes/main.tscn", line: 3, kind: "res" },
    { file: "Game/scripts/hud.gd", line: 1, kind: "res" },
    { file: "Game/scripts/hud.gd", line: 3, kind: "res" },
  ]);
});

test("godot: .gd preload/load strings name their own targets only", () => {
  const root = tree(GODOT);
  const index = usageIndex(root, co(root), { ctx: CTX });
  assert.deepEqual(usagesOf(index, root, "Game/art/other.png"), [
    { file: "Game/scripts/hud.gd", line: 4, kind: "res" },
  ]);
  assert.deepEqual(usagesOf(index, root, "Game/art/missing.png"), []);
});

test("unity: the asset's GUID from .meta found in a .prefab", () => {
  const guid = "0123456789abcdef0123456789abcdef";
  const root = tree({
    "Game/ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.0.1f1\n",
    "Game/Assets/Art/hero.png": "png",
    "Game/Assets/Art/hero.png.meta": `fileFormatVersion: 2\nguid: ${guid}\n`,
    "Game/Assets/Prefabs/Hero.prefab": [
      "%YAML 1.1",
      "--- !u!212 &1",
      "SpriteRenderer:",
      "  m_Enabled: 1",
      `  m_Sprite: {fileID: 21300000, guid: ${guid}, type: 3}`,
    ].join("\n"),
    "Game/Assets/Prefabs/Other.prefab":
      "  m_Sprite: {fileID: 1, guid: ffffffffffffffffffffffffffffffff}\n",
  });
  const index = usageIndex(root, co(root), { ctx: CTX });
  assert.equal(index.complete, true);
  assert.deepEqual(usagesOf(index, root, "Game/Assets/Art/hero.png"), [
    { file: "Game/Assets/Prefabs/Hero.prefab", line: 5, kind: "guid" },
  ]);
});

test("web: an import in src/main.ts and a path in index.html", () => {
  const root = tree({
    "Game/package.json": '{ "name": "p1" }\n',
    "Game/index.html": '<html>\n<link rel="icon" href="/public/art/hero.png">\n</html>\n',
    "Game/public/art/hero.png": "png",
    "Game/src/main.ts": [
      'import Phaser from "phaser";',
      'import heroUrl from "../public/art/hero.png";',
      'this.load.image("bg", "art/background.png");',
    ].join("\n"),
    "Game/node_modules/x/index.js": 'require("hero.png");\n',
  });
  const index = usageIndex(root, co(root), { ctx: CTX });
  assert.equal(index.complete, true);
  assert.deepEqual(sorted(usagesOf(index, root, "Game/public/art/hero.png")), [
    { file: "Game/index.html", line: 2, kind: "path" },
    { file: "Game/src/main.ts", line: 2, kind: "path" },
  ]);
});

function countingFs() {
  const reads = [];
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      if (/\.(tscn|tres|gd)$/.test(String(p))) reads.push(String(p));
      return nodeFs.readFileSync(p, ...a);
    },
  };
  return { reads, fsLike };
}

test("unchanged files are not re-read; a changed or removed file is", () => {
  const root = tree(GODOT);
  const first = countingFs();
  usageIndex(root, co(root), { ctx: CTX, fsLike: first.fsLike });
  assert.equal(first.reads.length, 3);
  const second = countingFs();
  const again = usageIndex(root, co(root), { ctx: CTX, fsLike: second.fsLike });
  assert.equal(second.reads.length, 0);
  assert.equal(usagesOf(again, root, "Game/art/hero.png").length, 4);

  writeFileSync(join(root, "Game/scripts/hud.gd"), 'var x = load("res://art/other.png")\n');
  rmSync(join(root, "Game/res/theme.tres"));
  const third = countingFs();
  const after = usageIndex(root, co(root), { ctx: CTX, fsLike: third.fsLike });
  assert.equal(third.reads.length, 1);
  assert.deepEqual(usagesOf(after, root, "Game/art/hero.png"), [
    { file: "Game/scenes/main.tscn", line: 3, kind: "res" },
  ]);
});

test("budget: an expired deadline stops early, progress persists, later calls resume", () => {
  const files = { ...GODOT };
  for (let i = 0; i < 12; i++)
    files[`Game/scenes/s${i}/level.tscn`] = `[ext_resource path="res://art/hero.png" id="1"]\n`;
  const root = tree(files);
  const opts = { ctx: CTX, deadline: 0, now: () => 1 };
  let index = usageIndex(root, co(root), opts);
  assert.equal(index.complete, false);
  let calls = 1;
  let reads = 0;
  while (!index.complete && calls < 200) {
    const c = countingFs();
    index = usageIndex(root, co(root), { ...opts, fsLike: c.fsLike });
    reads += c.reads.length;
    calls++;
  }
  assert.equal(index.complete, true);
  assert.ok(calls > 2, `took ${calls} calls`);
  assert.ok(reads <= 15, `each reference file read at most once after the first call (${reads})`);
  assert.equal(usagesOf(index, root, "Game/art/hero.png").length, 16);
});

function snapshot(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      const st = statSync(join(root, rel));
      if (st.isDirectory()) walk(rel);
      else out.set(rel, `${st.size}:${st.mtimeMs}`);
    }
  };
  walk("");
  return out;
}

test("writes nothing but its own cache file", () => {
  const root = tree(GODOT);
  const before = snapshot(root);
  usageIndex(root, co(root), { ctx: CTX });
  const after = snapshot(root);
  const changed = [...after].filter(([rel, v]) => before.get(rel) !== v).map(([rel]) => rel);
  assert.deepEqual(changed, [CACHE]);
  assert.deepEqual(
    [...before.keys()].filter((rel) => !after.has(rel)),
    [],
  );
});

test("an invalid checkout id is refused", () => {
  const root = tree(GODOT);
  assert.throws(() => usageIndex(root, { id: "../x", root }, { ctx: CTX }), /checkout id/);
});
