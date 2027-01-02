import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { isNewerPack } from "./lib/newer-pack.mjs";
import {
  entryBytes,
  FILE_DELTA,
  FILE_REMOVAL,
  findPck,
  openPck,
  overlayByPath,
  PACK_DIR_ENCRYPTED,
  PACK_REL_FILEBASE,
  PACK_SPARSE_BUNDLE,
  patchSemantics,
  readPckHeader,
} from "./pck-parse.mjs";

const MAGIC = 0x43504447;
const md5 = (b) => createHash("md5").update(b).digest();

// Synthetic pack-format-v3 PCK: 104-byte header | data | table at dir_offset (matches the layout
// verified on real Godot 4.6.2 exports in the artifact-binding spike).
export function buildPckV3({
  files,
  packFlags = PACK_REL_FILEBASE,
  engine = [4, 6, 2],
  version = 3,
  sparse = false,
} = {}) {
  const HEADER = 104;
  const flags = sparse ? packFlags | PACK_SPARSE_BUNDLE : packFlags;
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
    const b = Buffer.alloc(4 + padded + 8 + 8 + 16 + 4);
    b.writeUInt32LE(padded, 0);
    p.copy(b, 4);
    b.writeBigUInt64LE(BigInt(offsets[i]), 4 + padded);
    b.writeBigUInt64LE(BigInt(f.bytes.length), 4 + padded + 8);
    md5(f.bytes).copy(b, 4 + padded + 16);
    b.writeUInt32LE(f.flags ?? 0, 4 + padded + 32);
    parts.push(b);
  });
  const dir = Buffer.concat(parts);
  const head = Buffer.alloc(HEADER);
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(version, 4);
  head.writeUInt32LE(engine[0], 8);
  head.writeUInt32LE(engine[1], 12);
  head.writeUInt32LE(engine[2], 16);
  head.writeUInt32LE(flags, 20);
  head.writeBigUInt64LE(BigInt(HEADER), 24); // file_base (relative to pck start via flag bit 1)
  head.writeBigUInt64LE(BigInt(HEADER + dataBuf.length), 32); // dir_offset (v3)
  return Buffer.concat([head, dataBuf, dir]);
}

export function embedPck(pck, junkLen = 64) {
  const junk = Buffer.alloc(junkLen, 0xab);
  const trailer = Buffer.alloc(12);
  trailer.writeBigUInt64LE(BigInt(pck.length), 0);
  trailer.writeUInt32LE(MAGIC, 8);
  return Buffer.concat([junk, pck, trailer]);
}

const FILES = [
  { path: "res://.godot/imported/sprite.png-aa.ctex", bytes: Buffer.from("CTEX-BYTES") },
  { path: "res://data/raw.json", bytes: Buffer.from('{"a":1}') },
];

test("v3 round-trip: header, entries, res:// stripping, table md5 == packed bytes md5", () => {
  const buf = buildPckV3({ files: FILES });
  const pck = openPck(buf);
  assert.equal(pck.header.version, 3);
  assert.equal(pck.header.engine.join("."), "4.6.2");
  assert.equal(pck.entries.length, 2);
  assert.equal(pck.entries[0].path, ".godot/imported/sprite.png-aa.ctex");
  assert.equal(pck.entries[1].path, "data/raw.json");
  for (const [i, e] of pck.entries.entries()) {
    assert.equal(e.md5, md5(FILES[i].bytes).toString("hex"));
    assert.deepEqual(entryBytes(buf, e), FILES[i].bytes, "absOffset resolves the stored bytes");
  }
});

test("findPck: standalone at 0, embedded via the 12-byte trailer, null otherwise", () => {
  const pck = buildPckV3({ files: FILES });
  assert.deepEqual(findPck(pck), { base: 0, kind: "standalone" });
  const exe = embedPck(pck);
  const loc = findPck(exe);
  assert.equal(loc.kind, "embedded");
  assert.equal(loc.base, 64);
  const emb = openPck(exe, loc.base);
  assert.equal(emb.entries.length, 2);
  assert.deepEqual(entryBytes(exe, emb.entries[1]), FILES[1].bytes);
  assert.equal(findPck(Buffer.alloc(200, 7)), null);
});

test("an encrypted directory THROWS (unreadable without the key — never guessed)", () => {
  const buf = buildPckV3({ files: FILES, packFlags: PACK_REL_FILEBASE | PACK_DIR_ENCRYPTED });
  assert.throws(() => openPck(buf), /encrypted/);
});

test("format v4 (Godot 4.7+) reads like v3; a newer one THROWS and is marked as newer", () => {
  const buf = buildPckV3({ files: FILES, version: 4 });
  const v3 = openPck(buildPckV3({ files: FILES }));
  assert.deepEqual(openPck(buf).entries, v3.entries);
  const next = buildPckV3({ files: FILES, version: 5 });
  assert.throws(
    () => openPck(next),
    (e) => isNewerPack(e) && /format version 5/.test(e.message),
  );
  const old = buildPckV3({ files: FILES, version: 1 });
  assert.throws(
    () => openPck(old),
    (e) => !isNewerPack(e) && /format version 1/.test(e.message),
  );
  assert.throws(() => readPckHeader(Buffer.alloc(200, 1)), /bad GDPC magic/);
});

test("sparse-bundle table (Android assets.sparsepck shape): flags surface, offsets 0, md5 intact", () => {
  const buf = buildPckV3({ files: FILES, sparse: true });
  const pck = openPck(buf);
  assert.equal(pck.header.sparse, true);
  assert.equal(pck.entries[0].offset, 0);
  assert.equal(pck.entries[0].md5, md5(FILES[0].bytes).toString("hex"));
});

test("removal tombstones are flagged so callers can drop them", () => {
  const files = [{ path: "res://gone.png", bytes: Buffer.alloc(0), flags: FILE_REMOVAL }];
  const pck = openPck(buildPckV3({ files }));
  assert.equal(pck.entries[0].removal, true);
});

test("patchSemantics names a patch table as a patch (it must never be judged as a complete pack)", () => {
  const patch = openPck(
    buildPckV3({
      files: [
        { path: "res://gone.png", bytes: Buffer.alloc(0), flags: FILE_REMOVAL },
        { path: "res://changed.ctex", bytes: Buffer.from("D"), flags: FILE_DELTA },
      ],
    }),
  );
  const sem = patchSemantics(patch.entries, patch.header);
  assert.deepEqual(
    { removal: sem.removal, delta: sem.delta, isPatch: sem.isPatch },
    { removal: 1, delta: 1, isPatch: true },
  );
  const full = openPck(buildPckV3({ files: FILES }));
  assert.equal(patchSemantics(full.entries, full.header).isPatch, false);
  assert.equal(full.header.unknownFlags, 0);
  // An unknown pack-level bit (a future PACK_PATCH) surfaces instead of reading as an ordinary pack.
  const future = openPck(buildPckV3({ files: FILES, packFlags: PACK_REL_FILEBASE | (1 << 6) }));
  assert.equal(patchSemantics(future.entries, future.header).unknownPackFlags, 1 << 6);
});

test("overlayByPath resolves a patch over its base: replace, delete, keep", () => {
  const base = [{ path: "a" }, { path: "b" }, { path: "c" }];
  const patch = [{ path: "b", patched: true }, { path: "c", removal: true }, { path: "d" }];
  assert.deepEqual(overlayByPath(base, patch), [
    { path: "a" },
    { path: "b", patched: true },
    { path: "d" },
  ]);
});
