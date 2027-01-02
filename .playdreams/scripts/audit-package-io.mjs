// Filesystem + ZIP readers for the Tier-0.5 package audit (audit-package.mjs). Split out from the core
// so the pure audit logic (audit-package.mjs core + audit-package-detect.mjs) carries no fs/zip weight
// and each module stays under the 300-line house limit. Every reader is INJECTABLE (existsFn /
// readdirFn / readFileFn) so the audit is unit-tested with zero real fs, network, or device.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const fwd = (p) => String(p || "").replaceAll("\\", "/");
// The old Android templates that android-template-replace.mjs keeps: no part of a build.
const KEPT_TEMPLATE = /^(?:android\/)?build-(?:\d+\.\d+[^/]*|old(?:-\d+)?)\//;
const DEFAULT_SKIP = new Set([".git", ".godot", ".import", "node_modules", ".export"]);
// Gradle BUILD-OUTPUT dirs — never a source of authored plugins (they hold jetified/cached copies of
// every dependency). Skipped when discovering plugins so the list is real plugins, not build artifacts.
export const BUILD_OUTPUT_SKIP = new Set([
  ...DEFAULT_SKIP,
  "build",
  ".gradle",
  "intermediates",
  "outputs",
  "caches",
  ".cxx",
  "tmp",
  "libs",
]);

// Enumerate a ZIP's entry paths by reading its central directory. Offline, zero-dep, cross-platform.
// Throws on a central directory it cannot parse (fail-CLOSED — the caller blocks rather than passing on
// an unreadable bundle). ZIP64 (>0xFFFF entries / >4 GB) is unsupported: the sentinel makes the reader
// throw, which BLOCKS (safe), never passes. Under-reading can only make a present file look MISSING.
export function listAabEntries(aabPath, { readFileFn = readFileSync } = {}) {
  const buf = readFileFn(aabPath);
  let i = buf.length - 22;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  while (i >= min && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < min) throw new Error(`listAabEntries: no ZIP end-of-central-directory in ${aabPath}`);
  const total = buf.readUInt16LE(i + 10);
  let off = buf.readUInt32LE(i + 16);
  if (total === 0xffff || off === 0xffffffff)
    throw new Error(`listAabEntries: ${aabPath} is ZIP64 (unsupported — P1 TODO); blocking`);
  const entries = [];
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50)
      throw new Error(`listAabEntries: malformed central directory at entry ${n} in ${aabPath}`);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    entries.push(buf.toString("utf8", off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Extract ONE file's DECOMPRESSED bytes from an AAB (ZIP) by name-suffix: read the central directory,
// then that entry's local header + data. Returns null on anything unexpected (fail-OPEN — the caller
// degrades to a skip, never a false block). Only STORE (0) + DEFLATE (8) are handled.
export function readAabEntryBytes(aabPath, { suffix, readFileFn = readFileSync } = {}) {
  const buf = readFileFn(aabPath);
  let i = buf.length - 22;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  while (i >= min && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < min) return null;
  const total = buf.readUInt16LE(i + 10);
  let off = buf.readUInt32LE(i + 16);
  if (total === 0xffff || off === 0xffffffff) return null; // ZIP64 — give up (fail-open)
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (name.endsWith(suffix)) {
      if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) return null;
      const start =
        localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      return null;
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// Bulk variant of readAabEntryBytes for callers that need SEVERAL entries' decompressed bytes in one
// central-directory walk (asset-manifest.mjs): returns [{ name, bytes }] for every entry whose full
// name satisfies `match`. Fail-CLOSED like listAabEntries — a malformed central directory, ZIP64, an
// unsupported compression method, or a bad local header THROWS, so the manifest gate blocks rather
// than silently under-reporting what the artifact contains.
export function readAabEntriesBytes(aabPath, { match, readFileFn = readFileSync } = {}) {
  const buf = readFileFn(aabPath);
  let i = buf.length - 22;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  while (i >= min && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < min)
    throw new Error(`readAabEntriesBytes: no ZIP end-of-central-directory in ${aabPath}`);
  const total = buf.readUInt16LE(i + 10);
  let off = buf.readUInt32LE(i + 16);
  if (total === 0xffff || off === 0xffffffff)
    throw new Error(`readAabEntriesBytes: ${aabPath} is ZIP64 (unsupported); blocking`);
  const out = [];
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50)
      throw new Error(
        `readAabEntriesBytes: malformed central directory at entry ${n} in ${aabPath}`,
      );
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (match(name)) {
      if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50)
        throw new Error(`readAabEntriesBytes: bad local header for ${name} in ${aabPath}`);
      const start =
        localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
      const data = buf.subarray(start, start + compSize);
      if (method === 0) out.push({ name, bytes: Buffer.from(data) });
      else if (method === 8) out.push({ name, bytes: zlib.inflateRawSync(data) });
      else throw new Error(`readAabEntriesBytes: unsupported ZIP method ${method} for ${name}`);
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// Generic depth-limited file collector → [{ relPath, text }] (relPath rooted at rootDir, forward-slashed).
export function collectFiles(rootDir, opts = {}) {
  const {
    match,
    wantText = true,
    skip = DEFAULT_SKIP,
    maxDepth = 8,
    existsFn = existsSync,
    readdirFn = readdirSync,
    readFileFn = readFileSync,
  } = opts;
  const out = [];
  const walk = (dir, rel, depth) => {
    if (depth > maxDepth) return;
    let ents;
    try {
      ents = readdirFn(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(path.join(dir, e.name), childRel, depth + 1);
      } else if (e.isFile() && match(e.name, childRel)) {
        let text = "";
        if (wantText)
          try {
            text = readFileFn(path.join(dir, e.name), "utf8");
          } catch {
            /* unreadable → empty text */
          }
        out.push({ relPath: childRel, text });
      }
    }
  };
  if (existsFn(rootDir)) walk(rootDir, "", 0);
  return out;
}

// Recursively collect a project's .gdextension descriptors → [{ relPath, text }] (res-relative).
export function readGdextensions(projectDir, opts = {}) {
  return collectFiles(projectDir, {
    ...opts,
    match: (n) => n.endsWith(".gdextension"),
    wantText: true,
    maxDepth: opts.maxDepth ?? 6,
  });
}

// Gradle build files under <projectDir>/android (build.gradle / settings.gradle / gradle.properties).
export function readGradleFiles(projectDir, opts = {}) {
  return collectFiles(path.join(projectDir, "android"), {
    ...opts,
    maxDepth: 8,
    match: (n, rel) =>
      /^(?:build\.gradle|settings\.gradle|gradle\.properties)$/.test(n) && !KEPT_TEMPLATE.test(rel),
    wantText: true,
  });
}

// Java-backed Android plugins AUTHORED in the project (.gdap descriptors + their sibling .aar/.jar
// libs) → root names. The gradle build-output tree is skipped so jetified/cached dependency copies
// never masquerade as plugins.
export function readJavaPlugins(projectDir, opts = {}) {
  const files = collectFiles(projectDir, {
    ...opts,
    skip: opts.skip ?? BUILD_OUTPUT_SKIP,
    maxDepth: 8,
    match: (n, rel) => /\.(?:gdap|aar|jar)$/.test(n) && !KEPT_TEMPLATE.test(rel),
    wantText: false,
  });
  const roots = new Set();
  for (const f of files) {
    const base = fwd(f.relPath).split("/").pop();
    roots.add(base.replace(/\.(gdap|aar|jar)$/i, "").replace(/\.(debug|release)$/i, ""));
  }
  return [...roots];
}

export function readExportPresets(projectDir, opts = {}) {
  const { existsFn = existsSync, readFileFn = readFileSync } = opts;
  const p = path.join(projectDir, "export_presets.cfg");
  try {
    return existsFn(p) ? readFileFn(p, "utf8") : "";
  } catch {
    return "";
  }
}
