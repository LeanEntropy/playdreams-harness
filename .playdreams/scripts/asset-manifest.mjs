// asset-manifest.mjs — read the PACKAGED artifact's own file table and emit what actually shipped:
// { binding, source, pack, files:[{ path, size, md5, encrypted, sourcePath? }] }. The never-ship
// placeholder gate (placeholder-verify.mjs) keys its ledger lookups on these PACKED digests — Godot
// never packs a source PNG; it packs the imported derivative (.godot/imported/<name>-<hash>.ctex), so
// binding to the packed digest is the only lookup that matches reality (verified on real Godot 4.6.2
// exports in the 2026-07-31 PCK artifact-binding spike).
//
// Artifact shapes, one parser (pck-parse.mjs) + the harness ZIP reader (audit-package-io.mjs):
//   standalone .pck | PCK embedded in a binary (12-byte trailer) | assets/assets.sparsepck inside an
//   APK/AAB (a real PCK directory whose data lives as loose ZIP entries) | a monolithic .pck inside a
//   ZIP (OBB path) | loose assets/ entries hashed directly when no index exists.
// Every undecodable case THROWS (fail-closed): encrypted directory, ZIP64, unknown pack version. The
// caller then degrades to sourceBoundManifest() — recorded as binding:"source", which can only prove
// "the approved sources were what the export was told to include", never "these bytes are in this
// artifact", and must never satisfy a release track on its own.
//
//   node .playdreams/scripts/asset-manifest.mjs <artifact.pck|.exe|.apk|.aab> [--json]
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { listAabEntries, readAabEntriesBytes } from "./audit-package-io.mjs";
import { isNewerPack } from "./lib/newer-pack.mjs";
import { entryBytes, findPck, openPck, overlayByPath, patchSemantics } from "./pck-parse.mjs";

const md5hex = (buf) => createHash("md5").update(buf).digest("hex");
const sha256hex = (buf) => createHash("sha256").update(buf).digest("hex");
const ASSETS_PREFIX_RE = /^(?:base\/|assetPackInstallTime\/)?assets\//;

// ── art classification (shared by the ledger CLI and the verifier) ───────────
// THREE classes, not two. Art = imported derivatives (textures/audio/fonts) + directly-packed
// image/audio/font sources. Not-art = scripts, scenes, data, the .import metadata. And
// `unknown-packed-type` = anything under .godot/imported/ whose extension is NOT in the known
// imported-art set: an imported derivative the harness cannot classify is evidence of art it cannot
// see (imported .scn meshes/materials, a renamed payload, a Godot upgrade that introduces a new
// imported-art extension). It BLOCKS production rather than silently changing from gated to
// invisible — the classifier failing open is exactly how a zero-art artifact "passes".
const ART_SRC_RE =
  /\.(png|jpe?g|webp|svg|gif|bmp|tga|ktx2?|dds|exr|hdr|ogg|wav|mp3|ttf|otf|woff2?)$/i;
const IMPORTED_ART_RE = /\.(ctex|sample|oggvorbisstr|mp3str|fontdata)$/i;
// Imported sidecars that are provably metadata, never content.
const IMPORTED_META_RE = /\.(md5|import)$/i;
export const UNKNOWN_PACKED_TYPE = "unknown-packed-type";
export function classifyEntry(p) {
  const s = String(p || "").replace(/^res:\/\//, "");
  if (s.endsWith(".import")) return "not-art";
  if (s.startsWith(".godot/imported/")) {
    if (IMPORTED_ART_RE.test(s)) return "art";
    return IMPORTED_META_RE.test(s) ? "not-art" : UNKNOWN_PACKED_TYPE;
  }
  return ART_SRC_RE.test(s) ? "art" : "not-art";
}
export const isArtEntry = (p) => classifyEntry(p) === "art";

// ── packed→source recovery (from the artifact alone) ─────────────────────────
// The .import file IS packed and carries source_file= + dest_files=[...], so the manifest is
// self-describing: no source tree is needed at verify time (spike §4.2).
export function parseImportText(text) {
  const source = /source_file\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null;
  const destsRaw = /dest_files\s*=\s*\[([^\]]*)\]/.exec(String(text) || "")?.[1] ?? "";
  const dests = [...destsRaw.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return { source, dests };
}

// The import fingerprint: a digest over the .import file's own text (importer, params, dest_files,
// target). Godot PACKS the .import, so the artifact carries it — the same digest is recomputable
// from the on-disk sidecar at stamp time, which is what lets the verifier tell "approved asset,
// re-imported for a different target/option set" apart from "approved asset, unchanged".
// Newline-normalized so a CRLF checkout and a LF export agree.
export const importFingerprintOf = (text) =>
  `sha256:${sha256hex(Buffer.from(String(text).replace(/\r\n/g, "\n").trim(), "utf8"))}`;

// Mutates `files` in place: imported derivatives get sourcePath + importFingerprint from the packed
// .import entries; non-imported files ARE their own source (they pack bytes-identical).
// readText(resPath) → string|null.
export function attachSourcePaths(files, readText) {
  const bySource = new Map();
  const byFingerprint = new Map();
  for (const f of files) {
    if (!f.path.endsWith(".import")) continue;
    const t = readText(f.path);
    if (!t) continue;
    const { source, dests } = parseImportText(t);
    if (!source) continue;
    const fp = importFingerprintOf(t);
    for (const d of dests) {
      const key = d.replace(/^res:\/\//, "");
      bySource.set(key, source);
      byFingerprint.set(key, fp);
    }
  }
  for (const f of files) {
    const src = bySource.get(f.path);
    if (src) f.sourcePath = src;
    else if (!f.path.startsWith(".godot/")) f.sourcePath = `res://${f.path}`;
    const fp = byFingerprint.get(f.path);
    if (fp) f.importFingerprint = fp;
  }
  return files;
}

const toFile = (e) => ({
  path: e.path,
  size: e.size,
  md5: e.md5,
  encrypted: e.encrypted,
  ...(e.delta ? { delta: true } : {}),
  ...(e.removal ? { removal: true } : {}),
});
const stripPatchFlags = ({ removal: _r, delta: _d, ...f }) => f;
const packInfo = (h) => ({
  version: h.version,
  engine: h.engine.join("."),
  flags: h.packFlags,
  sparse: h.sparse,
  unknownFlags: h.unknownFlags ?? 0,
});

// Patch/delta packs are REFUSED unless the exact base artifact is supplied (finding #5). Filtering
// tombstones and shipping the survivors as if they were a complete artifact is how a patch with no
// changed art scores "zero gated art, pass" while the installed game keeps the base's unapproved
// art. `delta` is refused outright even WITH a base: the table records a digest over the diff, and
// the installed bytes are not reconstructible from it — there is nothing honest to gate.
function resolvePatch({ files, source, pack, artifactPath, basePack, buf, readFileFn }) {
  const sem = patchSemantics(files, pack ? { unknownFlags: pack.unknownFlags } : null);
  if (sem.unknownPackFlags)
    throw new Error(
      `${artifactPath} carries unknown pack-level flags 0x${sem.unknownPackFlags.toString(16)} — refusing to guess whether this is a patch/partial pack`,
    );
  if (sem.delta)
    throw new Error(
      `${artifactPath} carries ${sem.delta} FILE_DELTA entry(ies) — a delta's recorded digest describes the DIFF, not the installed bytes, so the shipped content is not reconstructible from this pack; supply a full (non-delta) pack`,
    );
  if (!sem.isPatch) return { binding: "artifact", source, pack, files: files.map(stripPatchFlags) };
  if (!basePack)
    throw new Error(
      `${artifactPath} is a PATCH pack (${sem.removal} removal tombstone(s)) — it describes a diff, not a complete artifact; re-run with { basePack } naming the exact base artifact it is mounted over`,
    );
  const base = readArtifactManifest(basePack, { readFileFn });
  if (base.binding !== "artifact" || base.patch)
    throw new Error(`base pack ${basePack} is not itself a complete artifact-bound pack`);
  return {
    binding: "artifact",
    source: `${source}+base`,
    pack,
    base: { path: basePack, sha256: sha256hex(readFileFn(basePack)) },
    patch: { path: artifactPath, sha256: sha256hex(buf) },
    files: overlayByPath(base.files, files).map(stripPatchFlags),
  };
}

// The unified reader. Throws on anything undecodable — callers fall back to sourceBoundManifest.
// `basePack` (a path) resolves a patch pack against the base it is mounted over; the returned verdict
// is then bound to BOTH hashes.
export function readArtifactManifest(
  artifactPath,
  { readFileFn = readFileSync, basePack = null } = {},
) {
  const buf = readFileFn(artifactPath);
  const patchCtx = { artifactPath, basePack, buf, readFileFn };
  const loc = findPck(buf);
  if (loc) {
    const pck = openPck(buf, loc.base);
    const files = pck.entries.map(toFile);
    attachSourcePaths(files, (p) => {
      const e = pck.entries.find((x) => x.path === p);
      return e && !e.encrypted && !e.removal ? entryBytes(buf, e).toString("utf8") : null;
    });
    const source = loc.kind === "embedded" ? "embedded-pck" : "pck";
    return resolvePatch({ ...patchCtx, files, source, pack: packInfo(pck.header) });
  }

  // ZIP container (APK / AAB / OBB-in-zip). listAabEntries throws fail-closed on ZIP64/malformed.
  const names = listAabEntries(artifactPath, { readFileFn });
  const idxName =
    names.find((n) => n.endsWith(".sparsepck")) ?? names.find((n) => /\.pck$/i.test(n));
  if (idxName) {
    const wanted = readAabEntriesBytes(artifactPath, {
      match: (n) => n === idxName || n.endsWith(".import"),
      readFileFn,
    });
    const idxBytes = wanted.find((w) => w.name === idxName)?.bytes;
    if (!idxBytes) throw new Error(`could not extract ${idxName} from ${artifactPath}`);
    const pck = openPck(idxBytes, 0);
    const files = pck.entries.map(toFile);
    const readText = pck.header.sparse
      ? (p) => {
          // sparse: data lives as loose ZIP entries under an assets/ prefix
          const hit = wanted.find((w) => w.name !== idxName && w.name.endsWith(`assets/${p}`));
          return hit ? hit.bytes.toString("utf8") : null;
        }
      : (p) => {
          // monolithic .pck inside the ZIP: data lives inside that pck buffer
          const e = pck.entries.find((x) => x.path === p);
          return e && !e.encrypted ? entryBytes(idxBytes, e).toString("utf8") : null;
        };
    attachSourcePaths(files, readText);
    return resolvePatch({
      ...patchCtx,
      files,
      source: `zip:${idxName}`,
      pack: packInfo(pck.header),
    });
  }

  // No index at all: hash the loose Godot assets/ entries directly — still fully artifact-bound
  // (verified equivalent to the sparsepck table on a real APK, 159/159 — spike §3).
  const loose = readAabEntriesBytes(artifactPath, {
    match: (n) => ASSETS_PREFIX_RE.test(n),
    readFileFn,
  });
  if (loose.length) {
    const files = loose.map((e) => ({
      path: e.name.replace(ASSETS_PREFIX_RE, ""),
      size: e.bytes.length,
      md5: md5hex(e.bytes),
      encrypted: false,
    }));
    attachSourcePaths(files, (p) => {
      const hit = loose.find((e) => e.name.replace(ASSETS_PREFIX_RE, "") === p);
      return hit ? hit.bytes.toString("utf8") : null;
    });
    return { binding: "artifact", source: "zip:loose-assets", pack: null, files };
  }
  throw new Error(
    `no Godot payload found in ${artifactPath} (no PCK header, no *.pck/*.sparsepck entry, no assets/)`,
  );
}

// ── the labelled fallback (binding:"source") ─────────────────────────────────
// For encrypted directories, ZIP64, unknown pack versions, and non-Godot engines: hash the ART
// SOURCE files the export would include. Approximation: every art file under the game root — a
// SUPERSET of any preset include set, so it can over-warn but never under-report. It cannot see the
// artifact; placeholder-verify refuses to let it satisfy a release track on its own.
const SRC_SKIP = new Set([
  ".git",
  ".godot",
  ".export",
  ".import",
  "node_modules",
  "android",
  ".playdreams",
  "harness-dev",
]);
export function sourceBoundManifest(
  rootDir,
  { readFileFn = readFileSync, readdirFn = readdirSync, maxDepth = 8 } = {},
) {
  const files = [];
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
        if (!SRC_SKIP.has(e.name)) walk(path.join(dir, e.name), childRel, depth + 1);
      } else if (e.isFile() && ART_SRC_RE.test(e.name)) {
        try {
          const bytes = readFileFn(path.join(dir, e.name));
          files.push({ path: `res://${childRel}`, size: bytes.length, md5: md5hex(bytes) });
        } catch {
          /* unreadable source → not listed; the verifier's unknowns stay fail-closed */
        }
      }
    }
  };
  walk(rootDir, "", 0);
  return { binding: "source", source: "source-tree-scan", pack: null, files };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const target = process.argv[2];
  if (!target || target.startsWith("--")) {
    console.error("usage: node asset-manifest.mjs <artifact.pck|.exe|.apk|.aab> [--json]");
    process.exit(2);
  }
  try {
    const m = readArtifactManifest(path.resolve(target));
    if (process.argv.includes("--json")) console.log(JSON.stringify(m, null, 2));
    else {
      const p = m.pack ? ` packFormat=v${m.pack.version} engine=${m.pack.engine}` : "";
      console.log(`binding=${m.binding} source=${m.source}${p} — ${m.files.length} packed file(s)`);
      for (const f of m.files)
        console.log(
          `  ${f.md5}  ${String(f.size).padStart(9)}  ${f.path}${isArtEntry(f.path) ? "  [art]" : ""}${f.sourcePath && f.sourcePath !== `res://${f.path}` ? `  <- ${f.sourcePath}` : ""}`,
        );
    }
    process.exit(0);
  } catch (e) {
    console.error(`[asset-manifest] UNREADABLE: ${String(e?.message ?? e)}`);
    process.exit(isNewerPack(e) ? 2 : 1);
  }
}
