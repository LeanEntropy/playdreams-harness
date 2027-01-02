import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  attachSourcePaths,
  classifyEntry,
  importFingerprintOf,
  isArtEntry,
  parseImportText,
  readArtifactManifest,
  sourceBoundManifest,
} from "./asset-manifest.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const md5hex = (b) => createHash("md5").update(b).digest("hex");
const MAGIC = 0x43504447;

// Minimal v3 PCK builder (layout verified in the artifact-binding spike; full round-trip coverage
// lives in pck-parse.test.mjs — duplicated here so neither test file imports the other's tests).
function buildPck({ files, packFlags = 2, version = 3, sparse = false }) {
  const flags = sparse ? packFlags | 4 : packFlags;
  const datas = sparse ? [] : files.map((f) => f.bytes);
  const offsets = [];
  let off = 0;
  for (const f of files) {
    offsets.push(sparse ? 0 : off);
    if (!sparse) off += f.bytes.length;
  }
  const dataBuf = Buffer.concat(datas.length ? datas : [Buffer.alloc(0)]);
  const parts = [Buffer.alloc(4)];
  parts[0].writeUInt32LE(files.length, 0);
  files.forEach((f, i) => {
    const p = Buffer.from(f.path, "utf8");
    const padded = Math.ceil(p.length / 4) * 4;
    const b = Buffer.alloc(4 + padded + 36);
    b.writeUInt32LE(padded, 0);
    p.copy(b, 4);
    b.writeBigUInt64LE(BigInt(offsets[i]), 4 + padded);
    b.writeBigUInt64LE(BigInt(f.bytes.length), 4 + padded + 8);
    createHash("md5")
      .update(f.bytes)
      .digest()
      .copy(b, 4 + padded + 16);
    b.writeUInt32LE(f.flags ?? 0, 4 + padded + 32);
    parts.push(b);
  });
  const dir = Buffer.concat(parts);
  const head = Buffer.alloc(104);
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(version, 4);
  head.writeUInt32LE(4, 8);
  head.writeUInt32LE(6, 12);
  head.writeUInt32LE(2, 16);
  head.writeUInt32LE(flags, 20);
  head.writeBigUInt64LE(104n, 24);
  head.writeBigUInt64LE(BigInt(104 + dataBuf.length), 32);
  return Buffer.concat([head, dataBuf, dir]);
}

// Minimal STORED-only ZIP builder (local headers + central directory + EOCD).
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(0, 8); // method: STORE
    lh.writeUInt32LE(e.bytes.length, 18);
    lh.writeUInt32LE(e.bytes.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const local = Buffer.concat([lh, name, e.bytes]);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0, 10); // method
    ch.writeUInt32LE(e.bytes.length, 20);
    ch.writeUInt32LE(e.bytes.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    off += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const CTEX = Buffer.from("CTEX-BYTES");
const IMPORT_TEXT = `[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\npath="res://.godot/imported/sprite.png-aa.ctex"\n\n[deps]\n\nsource_file="res://art/sprite.png"\ndest_files=["res://.godot/imported/sprite.png-aa.ctex"]\n`;
const RAW = Buffer.from('{"a":1}');

test("parseImportText recovers source_file and dest_files", () => {
  const r = parseImportText(IMPORT_TEXT);
  assert.equal(r.source, "res://art/sprite.png");
  assert.deepEqual(r.dests, ["res://.godot/imported/sprite.png-aa.ctex"]);
});

test("isArtEntry: imported derivatives + direct sources are art; scripts/metadata are not", () => {
  assert.equal(isArtEntry(".godot/imported/sprite.png-aa.ctex"), true);
  assert.equal(isArtEntry(".godot/imported/sprite.png-aa.s3tc.ctex"), true);
  assert.equal(isArtEntry(".godot/imported/click.wav-bb.sample"), true);
  assert.equal(isArtEntry("art/loose.png"), true);
  assert.equal(isArtEntry("art/sprite.png.import"), false);
  assert.equal(isArtEntry("scripts/main.gdc"), false);
  assert.equal(isArtEntry("data/raw.json"), false);
  assert.equal(isArtEntry(".godot/imported/scene.glb-cc.scn"), false);
});

test("standalone .pck manifest: artifact-bound, packed digests, packed->source recovered from .import", () => {
  const buf = buildPck({
    files: [
      { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
      { path: "res://art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
      { path: "res://data/raw.json", bytes: RAW },
    ],
  });
  const m = readArtifactManifest("mem.pck", { readFileFn: () => buf });
  assert.equal(m.binding, "artifact");
  assert.equal(m.source, "pck");
  assert.equal(m.pack.version, 3);
  const ctex = m.files.find((f) => f.path.endsWith(".ctex"));
  assert.equal(ctex.md5, md5hex(CTEX), "digest is the PACKED derivative's md5");
  assert.equal(ctex.sourcePath, "res://art/sprite.png", "source recovered from the packed .import");
  const raw = m.files.find((f) => f.path === "data/raw.json");
  assert.equal(raw.sourcePath, "res://data/raw.json", "non-imported file is its own source");
});

test("APK/AAB shape: assets.sparsepck index inside a ZIP yields the same artifact-bound manifest", () => {
  const sparse = buildPck({
    files: [
      { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
      { path: "res://art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
    ],
    sparse: true,
  });
  const zip = buildZip([
    { name: "assets/assets.sparsepck", bytes: sparse },
    { name: "assets/.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
    { name: "assets/art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
    { name: "resources.arsc", bytes: Buffer.from("ARSC") },
  ]);
  const m = readArtifactManifest("mem.apk", { readFileFn: () => zip });
  assert.equal(m.binding, "artifact");
  assert.equal(m.source, "zip:assets/assets.sparsepck");
  const ctex = m.files.find((f) => f.path.endsWith(".ctex"));
  assert.equal(ctex.md5, md5hex(CTEX));
  assert.equal(ctex.sourcePath, "res://art/sprite.png");
});

test("no index at all: loose assets/ entries are hashed directly (still artifact-bound)", () => {
  const zip = buildZip([
    { name: "assets/.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
    { name: "assets/art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
    { name: "classes.dex", bytes: Buffer.from("DEX") },
  ]);
  const m = readArtifactManifest("mem.apk", { readFileFn: () => zip });
  assert.equal(m.binding, "artifact");
  assert.equal(m.source, "zip:loose-assets");
  const ctex = m.files.find((f) => f.path.endsWith(".ctex"));
  assert.equal(ctex.md5, md5hex(CTEX));
  assert.equal(ctex.sourcePath, "res://art/sprite.png");
  assert.ok(!m.files.some((f) => f.path === "classes.dex"), "non-asset entries stay out");
});

test("undecodable artifacts THROW (encrypted directory / no Godot payload) — never a silent pass", () => {
  const enc = buildPck({
    files: [{ path: "res://a.png", bytes: CTEX }],
    packFlags: 2 | 1, // dir encrypted
  });
  assert.throws(() => readArtifactManifest("mem.pck", { readFileFn: () => enc }), /encrypted/);
  const zipNoGodot = buildZip([{ name: "readme.txt", bytes: Buffer.from("hi") }]);
  assert.throws(
    () => readArtifactManifest("mem.zip", { readFileFn: () => zipNoGodot }),
    /no Godot payload/,
  );
  assert.throws(() => readArtifactManifest("mem.bin", { readFileFn: () => Buffer.from("junk") }));
});

test("attachSourcePaths tolerates unreadable .import text (sourcePath simply stays unset)", () => {
  const files = [{ path: ".godot/imported/sprite.png-aa.ctex", size: 1, md5: "00" }];
  attachSourcePaths(files, () => null);
  assert.equal(files[0].sourcePath, undefined);
});

// ── NEGATIVE: patch/delta packs must never be judged as complete artifacts (review finding #5) ──
// The bypass: a patch pack whose art is unchanged has ZERO gated art entries, so filtering the
// tombstones and gating the survivors scores "0 art, all approved" while the installed game keeps
// every unapproved asset from the base.
const FILE_REMOVAL_FLAG = 1 << 1;
const FILE_DELTA_FLAG = 1 << 2;

test("a PATCH pack is REFUSED without its base — a patch with no changed art cannot score a pass", () => {
  const patch = buildPck({
    files: [
      { path: "res://gone.ctex", bytes: Buffer.alloc(0), flags: FILE_REMOVAL_FLAG },
      { path: "res://data/raw.json", bytes: RAW },
    ],
  });
  assert.throws(
    () => readArtifactManifest("patch.pck", { readFileFn: () => patch }),
    /PATCH pack/,
    "a removal tombstone must fail closed, not be filtered away",
  );
});

test("a DELTA pack is refused even WITH a base pack (its digest describes the diff, not the bytes)", () => {
  const base = buildPck({ files: [{ path: "res://.godot/imported/a.png-aa.ctex", bytes: CTEX }] });
  const patch = buildPck({
    files: [{ path: "res://.godot/imported/a.png-aa.ctex", bytes: RAW, flags: FILE_DELTA_FLAG }],
  });
  const readFileFn = (p) => (String(p).includes("base") ? base : patch);
  assert.throws(
    () => readArtifactManifest("patch.pck", { readFileFn, basePack: "base.pck" }),
    /FILE_DELTA/,
  );
});

test("with the exact base pack, a patch is OVERLAID and the verdict binds BOTH hashes", () => {
  const OLD = Buffer.from("OLD-CTEX");
  const base = buildPck({
    files: [
      { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: OLD },
      { path: "res://art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
      { path: "res://dropped.ctex", bytes: CTEX },
      { path: "res://kept/base-only.ctex", bytes: RAW },
    ],
  });
  const patch = buildPck({
    files: [
      { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
      { path: "res://art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
      { path: "res://dropped.ctex", bytes: Buffer.alloc(0), flags: FILE_REMOVAL_FLAG },
    ],
  });
  const readFileFn = (p) => (String(p).includes("base") ? base : patch);
  const m = readArtifactManifest("patch.pck", { readFileFn, basePack: "base.pck" });
  assert.equal(m.binding, "artifact");
  assert.equal(m.base.path, "base.pck");
  assert.equal(m.base.sha256.length, 64, "the verdict is bound to the BASE hash too");
  assert.equal(m.patch.path, "patch.pck");
  assert.notEqual(m.patch.sha256, m.base.sha256);
  const paths = m.files.map((f) => f.path);
  assert.ok(!paths.includes("dropped.ctex"), "a removal tombstone deletes the base entry");
  assert.ok(paths.includes("kept/base-only.ctex"), "untouched base entries survive the overlay");
  const sprite = m.files.find((f) => f.path.endsWith("sprite.png-aa.ctex"));
  assert.equal(sprite.md5, md5hex(CTEX), "the PATCH bytes replace the base's at the same res-path");
  assert.ok(!m.files.some((f) => f.removal || f.delta), "patch flags never leak into the manifest");
});

test("unknown pack-level flags are refused — a future patch flag can never read as a complete pack", () => {
  const weird = buildPck({
    files: [{ path: "res://a.json", bytes: RAW }],
    packFlags: 2 | (1 << 5),
  });
  assert.throws(
    () => readArtifactManifest("mem.pck", { readFileFn: () => weird }),
    /unknown pack-level flags/,
  );
});

// ── NEGATIVE: the classifier must not fail OPEN on an unrecognized packed type (finding #9) ─────
test("an unrecognized .godot/imported/ extension is unknown-packed-type, never silently not-art", () => {
  assert.equal(classifyEntry(".godot/imported/scene.glb-cc.scn"), "unknown-packed-type");
  assert.equal(classifyEntry(".godot/imported/thing.png-aa.futuretex"), "unknown-packed-type");
  assert.equal(classifyEntry(".godot/imported/sprite.png-aa.ctex"), "art");
  assert.equal(classifyEntry(".godot/imported/sprite.png-aa.md5"), "not-art");
  assert.equal(classifyEntry("scripts/main.gdc"), "not-art");
  assert.equal(isArtEntry(".godot/imported/scene.glb-cc.scn"), false, "still not gated AS art");
});

test("the packed .import yields an importFingerprint on each derivative (finding #10)", () => {
  const buf = buildPck({
    files: [
      { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: CTEX },
      { path: "res://art/sprite.png.import", bytes: Buffer.from(IMPORT_TEXT) },
    ],
  });
  const m = readArtifactManifest("mem.pck", { readFileFn: () => buf });
  const ctex = m.files.find((f) => f.path.endsWith(".ctex"));
  assert.equal(ctex.importFingerprint, importFingerprintOf(IMPORT_TEXT));
  assert.equal(
    importFingerprintOf(IMPORT_TEXT.replaceAll("\n", "\r\n")),
    importFingerprintOf(IMPORT_TEXT),
    "newline-normalized: a CRLF checkout and an LF export agree",
  );
  assert.notEqual(
    importFingerprintOf(IMPORT_TEXT.replace("texture", "texture_atlas")),
    importFingerprintOf(IMPORT_TEXT),
    "a changed importer setting changes the fingerprint",
  );
});

test("sourceBoundManifest is labelled binding:source and hashes art sources only", () => {
  const tmp = makeTempDir("src-manifest-");
  try {
    mkdirSync(join(tmp, "art"), { recursive: true });
    mkdirSync(join(tmp, ".godot", "imported"), { recursive: true });
    writeFileSync(join(tmp, "art", "sprite.png"), Buffer.from("PNG-SRC"));
    writeFileSync(join(tmp, ".godot", "imported", "x.ctex"), Buffer.from("SKIPPED"));
    writeFileSync(join(tmp, "main.gd"), "extends Node\n");
    const m = sourceBoundManifest(tmp);
    assert.equal(m.binding, "source");
    assert.equal(m.files.length, 1, ".godot skipped, scripts not art");
    assert.equal(m.files[0].path, "res://art/sprite.png");
    assert.equal(m.files[0].md5, md5hex(Buffer.from("PNG-SRC")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
