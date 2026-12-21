import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { extractTarGz } from "./safe-extract.mjs";
import {
  buildTarGz,
  catalogEntry,
  collectPack,
  isPackExcluded,
  packTemplate,
} from "./template-pack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function mkTree(files) {
  const tmp = makeTempDir("template-pack-");
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(tmp, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return tmp;
}

test("pack -> extract round-trip preserves the game tree + injects template.json", () => {
  const src = mkTree({
    "project.godot": '[application]\nconfig/name="T"\n',
    "scripts/main.gd": "extends Node\n",
    "scenes/main.tscn": "[gd_scene]\n",
    ".git/HEAD": "ref: refs/heads/main\n", // excluded
    ".godot/cache.bin": "x", // excluded
    "screenshots/old.png": "x", // excluded
  });
  const out = makeTempDir("template-pack-out-");
  try {
    const r = packTemplate({
      id: "my-game",
      srcRoot: src,
      outDir: out,
      engine: "godot",
      engineVersion: "4.6",
      genreIds: ["puzzle/match"],
      keywords: ["match-3"],
    });
    assert.ok(existsSync(r.tarPath));
    // entry matches the tarball
    const tarGz = readFileSync(r.tarPath);
    assert.equal(r.entry.sha256, createHash("sha256").update(tarGz).digest("hex"));
    assert.equal(r.entry.tarballKey, "templates/my-game.tar.gz");
    assert.equal(r.entry.engineVersion, "4.6");
    // extract with the SAME extractor apply-template uses
    const dest = makeTempDir("template-pack-x-");
    try {
      extractTarGz(new Uint8Array(tarGz), dest);
      assert.ok(existsSync(join(dest, "project.godot")));
      assert.equal(readFileSync(join(dest, "scripts/main.gd"), "utf8"), "extends Node\n");
      const meta = JSON.parse(readFileSync(join(dest, "template.json"), "utf8"));
      assert.equal(meta.id, "my-game");
      assert.equal(meta.engineVersion, "4.6");
      assert.ok(!existsSync(join(dest, ".git")), "excluded dirs never packed");
      assert.ok(!existsSync(join(dest, "screenshots")));
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("buildTarGz is deterministic (same content -> same sha256)", () => {
  const files = { "b.txt": "bbb", "a/deep/c.gd": "extends Node\n" };
  const h = (b) => createHash("sha256").update(b).digest("hex");
  assert.equal(h(buildTarGz(files)), h(buildTarGz({ ...files })));
});

test("ustar prefix split handles >100-char paths", () => {
  const long = `${"a".repeat(60)}/${"b".repeat(60)}/file.gd`;
  const tarGz = buildTarGz({ [long]: "extends Node\n" });
  const dest = makeTempDir("template-pack-long-");
  try {
    extractTarGz(new Uint8Array(tarGz), dest);
    assert.ok(existsSync(join(dest, long)));
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
});

test("isPackExcluded: engine caches / harness / VCS out, game files in", () => {
  assert.equal(isPackExcluded(".godot/editor/cache"), true);
  assert.equal(isPackExcluded(".playdreams/config.json"), true);
  assert.equal(isPackExcluded("node_modules/x/y.js"), true);
  assert.equal(isPackExcluded("scripts/main.gd"), false);
  assert.equal(isPackExcluded("assets/sprites/hero.png"), false);
});

test("packTemplate refuses a non-Godot tree for engine=godot", () => {
  const src = mkTree({ "readme.md": "not a game" });
  const out = makeTempDir("template-pack-out-");
  try {
    assert.throws(
      () => packTemplate({ id: "x", srcRoot: src, outDir: out, engine: "godot" }),
      /project\.godot/,
    );
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("collectPack preserves an existing template.json's extra fields, normalizes id", () => {
  const src = mkTree({
    "project.godot": "x",
    "template.json": JSON.stringify({ customizableAreas: ["board"], id: "old-id" }),
  });
  try {
    const files = collectPack({
      srcRoot: src,
      id: "new-id",
      engine: "godot",
      engineVersion: "4.7",
    });
    const meta = JSON.parse(String(files["template.json"]));
    assert.equal(meta.customizableAreas[0], "board");
    assert.equal(meta.id, "old-id", "existing meta wins where it speaks");
    assert.equal(meta.engineVersion, "4.7");
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
});

test("catalogEntry shape matches the hosted index format", () => {
  const e = catalogEntry({
    id: "t",
    name: "T",
    engine: "web",
    engineVersion: "phaser-4",
    genreIds: ["arcade"],
    keywords: ["k"],
    summary: "s",
    tarGz: Buffer.from("data"),
  });
  for (const k of [
    "id",
    "name",
    "engine",
    "version",
    "engineVersion",
    "genreIds",
    "keywords",
    "summary",
    "sha256",
    "sizeBytes",
    "tarballKey",
  ])
    assert.ok(k in e, `entry has ${k}`);
});

// R9 (Sol review 2026-12-20): the pin comes from the SELECTED source and engine (never the cwd's
// config), an explicit flag wins over the source's own template.json, and the tarball's
// template.json and the catalog entry carry the SAME pin.
const PROJECT_46 = 'config_version=5\n[application]\nconfig/features=PackedStringArray("4.6")\n';
const packedMeta = (tarPath) => {
  const dest = makeTempDir("template-pack-x-");
  extractTarGz(readFileSync(tarPath), dest);
  return JSON.parse(readFileSync(join(dest, "template.json"), "utf8"));
};

test("packTemplate: an explicit pin beats the source's template.json, in both outputs", () => {
  const src = mkTree({ "project.godot": PROJECT_46, "template.json": '{"engineVersion":"4.8"}' });
  const r = packTemplate({
    id: "t",
    srcRoot: src,
    outDir: makeTempDir("tp-out-"),
    engineVersion: "4.6",
  });
  assert.equal(r.entry.engineVersion, "4.6");
  assert.equal(packedMeta(r.tarPath).engineVersion, "4.6");
});

test("packTemplate: no flag → the source's own project.godot version, in both outputs", () => {
  const src = mkTree({ "project.godot": PROJECT_46 });
  const r = packTemplate({ id: "t", srcRoot: src, outDir: makeTempDir("tp-out-") });
  assert.equal(r.entry.engineVersion, "4.6");
  assert.equal(packedMeta(r.tarPath).engineVersion, "4.6");
});

test("template-pack CLI --dir: the pin is the source's, never the cwd config's", () => {
  const cwd = mkTree({
    ".playdreams/config.json": '{"engine":"godot","engineVersions":{"godot":"4.8"}}',
  });
  const src = mkTree({ "project.godot": PROJECT_46 });
  const out = makeTempDir("tp-out-");
  const r = spawnSync(
    process.execPath,
    [join(HERE, "template-pack.mjs"), "--id", "t", "--dir", src, "--out", out],
    { cwd, encoding: "utf8", windowsHide: true, env: spawnEnvForTests() },
  );
  assert.equal(r.status, 0, r.stderr);
  const entry = JSON.parse(readFileSync(join(out, "t.entry.json"), "utf8"));
  assert.equal(entry.engineVersion, "4.6");
  assert.equal(packedMeta(join(out, "t.tar.gz")).engineVersion, "4.6");
});

// N3 (Sol re-check 2026-12-20): the SELECTED engine wins over an existing template.json's, so the
// tarball's template.json and the catalog entry name the same engine (as they do the version).
test("packTemplate --engine web over a template.json saying godot: web in both outputs", () => {
  const src = mkTree({
    "index.html": "<html></html>",
    "template.json": '{"engine":"godot","engineVersion":"4.7","customizableAreas":["board"]}',
  });
  const r = packTemplate({
    id: "t",
    srcRoot: src,
    outDir: makeTempDir("tp-out-"),
    engine: "web",
  });
  assert.equal(r.entry.engine, "web");
  const meta = packedMeta(r.tarPath);
  assert.equal(meta.engine, "web", "the archive names the selected engine");
  assert.equal(meta.engineVersion, "", "a godot pin is never carried over to web");
  assert.deepEqual(meta.customizableAreas, ["board"], "other fields kept");
});
