// Pure Godot PCK parser — header + file table (path/offset/size/md5/flags) from a Buffer, zero deps.
// Feeds asset-manifest.mjs (the artifact-bound never-ship gate): the table's per-file MD5 is over the
// PACKED bytes (spike-verified 10/10 on a .pck, 159/159 on a real APK — the 2026-07-31 PCK
// artifact-binding spike), so it identifies exactly what shipped.
// Supports pack format v2 (Godot 4.3/4.4) and v3 (4.5+, table at the END via dir_offset). Anything
// else THROWS — an unknown layout is never guessed (fail-closed; the caller falls back to the
// labelled source binding). Cross-checked against Godot 4.6 engine source
// (core/io/file_access_pack.{h,cpp}, core/io/pck_packer.cpp).
// v4 (Godot 4.7+) is v3 plus a salt that only an ENCRYPTED sparse directory uses, and encrypted
// directories are refused here anyway (checked against the 4.8 source and real 4.8 web and Windows
// packs). A format newer than that throws an error callers report as "not checked" (lib/newer-pack.mjs).
import { newerPackError } from "./lib/newer-pack.mjs";

const NEWEST_FORMAT = 4;
const MAGIC = 0x43504447; // "GDPC" as uint32 LE

// pack-level flags (header offset 20)
export const PACK_DIR_ENCRYPTED = 1 << 0;
export const PACK_REL_FILEBASE = 1 << 1;
export const PACK_SPARSE_BUNDLE = 1 << 2; // 4.5+: table only; data lives as loose files (Android)
// Every pack-level flag this parser understands. Anything OUTSIDE this mask is surfaced as
// header.unknownFlags so callers can refuse rather than guess — a future PACK_PATCH-style bit must
// never be read as "an ordinary complete pack".
export const PACK_KNOWN_FLAGS = PACK_DIR_ENCRYPTED | PACK_REL_FILEBASE | PACK_SPARSE_BUNDLE;
// per-file flags
export const FILE_ENCRYPTED = 1 << 0;
export const FILE_REMOVAL = 1 << 1; // patch-pack tombstone
export const FILE_DELTA = 1 << 2; // 4.6+ patch delta

// Parse a PCK header at `base`. Throws on a bad magic or an unsupported pack format version.
export function readPckHeader(buf, base = 0) {
  if (buf.length < base + 104 || buf.readUInt32LE(base) !== MAGIC)
    throw new Error(`not a PCK at offset ${base} (bad GDPC magic)`);
  const version = buf.readUInt32LE(base + 4);
  if (version > NEWEST_FORMAT) throw newerPackError(version, NEWEST_FORMAT);
  if (version < 2)
    throw new Error(`unsupported pack format version ${version} — refusing to guess the layout`);
  const h = {
    base,
    version,
    engine: [buf.readUInt32LE(base + 8), buf.readUInt32LE(base + 12), buf.readUInt32LE(base + 16)],
    packFlags: buf.readUInt32LE(base + 20),
    fileBase: Number(buf.readBigUInt64LE(base + 24)),
  };
  if (version >= 3) {
    // v3 moved the file table to the END of the pack; its offset lives in the header.
    h.dirOffset = base + Number(buf.readBigUInt64LE(base + 32));
  } else {
    // v2: magic(4) + version(4) + engine(12) + flags(4) + file_base(8) + 16*u32 reserved, then table.
    h.dirOffset = base + 4 + 4 + 12 + 4 + 8 + 64;
  }
  h.relFileBase = (h.packFlags & PACK_REL_FILEBASE) !== 0;
  h.dirEncrypted = (h.packFlags & PACK_DIR_ENCRYPTED) !== 0;
  h.sparse = (h.packFlags & PACK_SPARSE_BUNDLE) !== 0;
  h.fileBaseAbs = h.relFileBase ? base + h.fileBase : h.fileBase;
  h.unknownFlags = h.packFlags & ~PACK_KNOWN_FLAGS;
  return h;
}

// Parse the file table → [{ path, offset, size, md5, flags, encrypted, removal, delta, absOffset }].
// `path` is the res-path with "res://" stripped and NUL padding removed; `md5` is 32 lowercase hex
// chars over the file's plaintext packed bytes. Throws when the directory is encrypted — it is
// unreadable without the key, and the gate must fall back rather than pretend.
export function readPckEntries(buf, header) {
  if (header.dirEncrypted)
    throw new Error("PCK directory is encrypted (encrypt_directory=true) — table unreadable");
  let p = header.dirOffset;
  const count = buf.readUInt32LE(p);
  p += 4;
  const out = [];
  for (let i = 0; i < count; i++) {
    const pathLen = buf.readUInt32LE(p); // ALREADY includes NUL padding to a 4-byte boundary
    p += 4;
    const path = buf
      .toString("utf8", p, p + pathLen)
      .replace(/\0+$/, "")
      .replace(/^res:\/\//, "");
    p += pathLen;
    const offset = Number(buf.readBigUInt64LE(p));
    p += 8;
    const size = Number(buf.readBigUInt64LE(p));
    p += 8;
    const md5 = buf.toString("hex", p, p + 16);
    p += 16;
    const flags = buf.readUInt32LE(p);
    p += 4;
    out.push({
      path,
      offset,
      size,
      md5,
      flags,
      encrypted: (flags & FILE_ENCRYPTED) !== 0,
      removal: (flags & FILE_REMOVAL) !== 0,
      delta: (flags & FILE_DELTA) !== 0,
      absOffset: (header.relFileBase ? header.fileBaseAbs : header.base) + offset,
    });
  }
  return out;
}

// One entry's stored bytes (meaningless for a sparse-bundle table, whose offsets are all 0).
export function entryBytes(buf, entry) {
  return buf.subarray(entry.absOffset, entry.absOffset + entry.size);
}

// Locate a PCK inside a buffer: standalone (magic at 0) or EMBEDDED in a binary (12-byte trailer:
// u64 pck_size then the magic again as the last 4 bytes; the magic must repeat at pck_start).
export function findPck(buf) {
  if (buf.length >= 104 && buf.readUInt32LE(0) === MAGIC) return { base: 0, kind: "standalone" };
  if (buf.length >= 116 && buf.readUInt32LE(buf.length - 4) === MAGIC) {
    const pckSize = Number(buf.readBigUInt64LE(buf.length - 12));
    const base = buf.length - 12 - pckSize;
    if (base >= 0 && buf.readUInt32LE(base) === MAGIC) return { base, kind: "embedded" };
  }
  return null;
}

// ── patch/delta semantics ────────────────────────────────────────────────────
// A PATCH pack is a DIFF against a base pack, not a shippable file set: Godot mounts it OVER a base
// and resolves by res-path. Judging one on its own is how a patch carrying no changed art reads as
// "zero art, all approved" while the installed game inherits unapproved art from the base.
// Works on parsed entries OR on manifest file objects (anything carrying { removal, delta }).
export function patchSemantics(list, header = null) {
  const removal = list.filter((e) => e?.removal).length;
  const delta = list.filter((e) => e?.delta).length;
  const unknownPackFlags = header?.unknownFlags ?? 0;
  return { removal, delta, unknownPackFlags, isPatch: removal > 0 || delta > 0 };
}

// Godot's mount order applied to a file table: a patch entry REPLACES the base entry at the same
// res-path, a removal tombstone DELETES it, and untouched base paths survive. Pure; order follows
// the base table, then any paths the patch adds.
export function overlayByPath(baseList, patchList) {
  const byPath = new Map(baseList.map((e) => [e.path, e]));
  for (const e of patchList) {
    if (e.removal) byPath.delete(e.path);
    else byPath.set(e.path, e);
  }
  return [...byPath.values()];
}

// Header + table in one call. Throws on anything it cannot decode (fail-closed by construction).
export function openPck(buf, base = 0) {
  const header = readPckHeader(buf, base);
  return { header, entries: readPckEntries(buf, header) };
}
