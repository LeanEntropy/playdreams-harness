// Hardened extraction of a hosted code-template tarball into a temp dir.
// sha256 proves blob IDENTITY, not archive SAFETY — so every entry path is
// validated (no traversal/absolute/drive), non-file/dir entries (symlink,
// hardlink, device, fifo) are rejected, and the whole archive is validated
// BEFORE anything is written (no partial extraction of a hostile tarball).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";

// Validate a tar entry name as a safe relative path. Returns {ok:true, rel}
// or {ok:false, reason}. Pure — unit-tested directly.
export function validateEntryPath(name) {
  if (typeof name !== "string" || name === "") return { ok: false, reason: "empty" };
  if (name.includes("\0")) return { ok: false, reason: "nul" };
  if (name.includes("\\")) return { ok: false, reason: "backslash" };
  if (/^[A-Za-z]:/.test(name)) return { ok: false, reason: "drive" };
  if (name.startsWith("/")) return { ok: false, reason: "absolute" };
  const parts = name.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.length === 0) return { ok: false, reason: "empty-after-normalize" };
  if (parts.includes("..")) return { ok: false, reason: "traversal" };
  return { ok: true, rel: parts.join("/") };
}

function cstr(buf, off, len) {
  const slice = buf.subarray(off, off + len);
  const z = slice.indexOf(0);
  return slice.toString("utf8", 0, z === -1 ? len : z);
}

const TYPEFLAG = { 0: "file", "\0": "file", 5: "dir", 2: "symlink", 1: "hardlink" };

// Parse an (already gunzipped) ustar tar buffer into entries. Returns
// {name, type, size, data, linkname}; unknown typeflags map to "other".
export function parseTar(buf) {
  const entries = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break; // end-of-archive zero block
    const name = cstr(h, 0, 100);
    const prefix = cstr(h, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(cstr(h, 124, 12).trim() || "0", 8) || 0;
    const type = TYPEFLAG[String.fromCharCode(h[156])] ?? "other";
    const linkname = cstr(h, 157, 100);
    off += 512;
    const data = Buffer.from(buf.subarray(off, off + size));
    off += Math.ceil(size / 512) * 512;
    entries.push({ name: fullName, type, size, data, linkname });
  }
  return entries;
}

// Gunzip + parse + validate the ENTIRE archive, then write. Returns the list
// of written relative file paths. Throws (writing nothing) on any unsafe entry.
export function extractTarGz(
  gzBuf,
  destRoot,
  { maxEntries = 5000, maxTotalBytes = 100 * 1024 * 1024 } = {},
) {
  const entries = parseTar(gunzipSync(gzBuf));
  if (entries.length > maxEntries) {
    throw new Error(`unsafe archive: too many entries (${entries.length} > limit ${maxEntries})`);
  }
  const rootResolved = resolve(destRoot);
  const seen = new Set();
  const plan = [];
  let total = 0;
  for (const e of entries) {
    if (e.type === "symlink")
      throw new Error(`unsafe archive: symlink entry not allowed (${e.name})`);
    if (e.type === "hardlink")
      throw new Error(`unsafe archive: hardlink entry not allowed (${e.name})`);
    if (e.type === "other") throw new Error(`unsafe archive: unsupported entry type (${e.name})`);
    const v = validateEntryPath(e.name);
    if (!v.ok) throw new Error(`unsafe archive: ${v.reason} path (${e.name})`);
    const target = resolve(rootResolved, v.rel);
    if (target !== rootResolved && !target.startsWith(rootResolved + sep)) {
      throw new Error(`unsafe archive: path escapes extraction root (${e.name})`);
    }
    if (e.type === "dir") {
      plan.push({ kind: "dir", target });
      continue;
    }
    if (seen.has(v.rel)) throw new Error(`unsafe archive: duplicate path (${v.rel})`);
    seen.add(v.rel);
    total += e.size;
    if (total > maxTotalBytes)
      throw new Error(`unsafe archive: too large (over limit ${maxTotalBytes} bytes)`);
    plan.push({ kind: "file", target, rel: v.rel, data: e.data });
  }

  const written = [];
  for (const p of plan) {
    if (p.kind === "dir") {
      mkdirSync(p.target, { recursive: true });
      continue;
    }
    mkdirSync(dirname(p.target), { recursive: true });
    writeFileSync(p.target, p.data);
    written.push(p.rel);
  }
  return written;
}
