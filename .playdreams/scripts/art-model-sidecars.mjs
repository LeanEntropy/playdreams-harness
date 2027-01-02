// A .gltf's sidecar files (plan 2026-12-09 step 9). The browser never resolves a .gltf's URIs on
// its own: the server builds a manifest from the JSON, for ONE checkout, and the viewer may load
// only those files, each by its index under a ticket bound to that checkout and manifest digest.
//
// A URI is a sidecar when it is relative, plain and inside the checkout: no scheme (http:, file:,
// a drive letter C:), no leading "/" or "//", no backslash, NUL, "?" or "#" (raw or percent-
// encoded), no climb above the root, an allowlisted type (SIDECAR_EXT), and the exact on-disk case.
//
//   sidecarUris(json) -> string[]               non-data buffer/image URIs, de-duplicated
//   sidecarForm(uri) -> boolean                 the URI's shape alone (meta: externalResources)
//   sidecarRel(gltfRel, uri) -> rel | null      the normalised checkout path, or null (refused)
//   gltfManifest(root, gltfRel, opts) -> Promise<{ ok, entries, digest } | { ok:false, code, uri }>
//   manifestEntry(root, gltfRel, digest, i) -> Promise<{ abs, st, entry } | null>
//   cachedManifestDigest(root, gltfRel) -> digest | null   (memo + stat only)
//   sidecarsOnDisk(root, gltfRel) -> rel[]       (trash: the files a .gltf leaves behind)
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { posix, relative, sep } from "node:path";
import { fileShaAsync } from "./art-file-sha.mjs";
import { resolveSafe, resolveSidecar } from "./art-gallery-safe.mjs";

export const MAX_SIDECARS = 256;
export const GLTF_HOST_CAP = 4 * 1024 * 1024; // the JSON the host parses to build a manifest
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const BAD_RE = /[\\\0?#]/;

export function sidecarUris(json) {
  const out = new Set();
  for (const list of [json?.buffers, json?.images])
    for (const x of Array.isArray(list) ? list : [])
      if (typeof x?.uri === "string" && !x.uri.startsWith("data:")) out.add(x.uri);
  return [...out];
}

function decoded(uri) {
  if (
    typeof uri !== "string" ||
    !uri ||
    BAD_RE.test(uri) ||
    SCHEME_RE.test(uri) ||
    uri.startsWith("/")
  )
    return null;
  let d;
  try {
    d = decodeURIComponent(uri);
  } catch {
    return null;
  }
  if (!d || BAD_RE.test(d) || SCHEME_RE.test(d) || d.startsWith("/")) return null;
  return d;
}

export const sidecarForm = (uri) => decoded(uri) !== null;

export function sidecarRel(gltfRel, uri) {
  const d = decoded(uri);
  if (d === null) return null;
  const rel = posix.normalize(posix.join(posix.dirname(String(gltfRel).split(sep).join("/")), d));
  if (rel === ".." || rel.startsWith("../") || rel.startsWith("/") || rel === ".") return null;
  return rel;
}

/** Exact case: on a case-insensitive disk "Tree.BIN" must not stand in for "tree.bin". */
function exactCase(rootAbs, abs, rel, fsLike) {
  try {
    const r = relative(fsLike.realpathSync.native(rootAbs), fsLike.realpathSync.native(abs));
    return r.split(sep).join("/") === rel;
  } catch {
    return false;
  }
}

const digestOf = (entries) =>
  createHash("sha256")
    .update(JSON.stringify(entries.map((e) => [e.uri, e.rel, e.sha256])))
    .digest("hex");

const memo = new Map(); // `${root}\0${gltfRel}` -> { gltf: {size, mtimeMs}, manifest }
const still = (st, m) => st && st.size === m.size && st.mtimeMs === m.mtimeMs;

export async function gltfManifest(root, gltfRel, { fsLike = nodeFs, sha = fileShaAsync } = {}) {
  const g = resolveSafe(root, gltfRel);
  if (g.err) return { ok: false, code: "MISSING" };
  const key = `${root}\0${gltfRel}`;
  const hit = memo.get(key);
  if (
    hit &&
    still(g.st, hit.gltf) &&
    hit.manifest.entries.every((e) => still(statOf(root, e.rel), e))
  )
    return hit.manifest;
  if (g.st.size > GLTF_HOST_CAP) return { ok: false, code: "TOO_LARGE" };
  let json;
  try {
    json = JSON.parse(await fsLike.promises.readFile(g.abs, "utf8"));
  } catch {
    return { ok: false, code: "INVALID" };
  }
  const uris = sidecarUris(json);
  if (uris.length > MAX_SIDECARS) return { ok: false, code: "TOO_MANY" };
  const entries = [];
  for (const uri of uris) {
    const rel = sidecarRel(gltfRel, uri);
    const r = rel ? resolveSidecar(root, rel) : { err: "REFUSED" };
    if (r.err === "MISSING") return { ok: false, code: "MISSING_SIDECAR", uri };
    if (r.err || !exactCase(root, r.abs, rel, fsLike))
      return { ok: false, code: "BAD_SIDECAR", uri };
    entries.push({
      uri,
      rel,
      size: r.st.size,
      mtimeMs: r.st.mtimeMs,
      sha256: await sha(r.abs, r.st),
    });
  }
  const manifest = { ok: true, entries, digest: entries.length ? digestOf(entries) : "" };
  memo.set(key, { gltf: { size: g.st.size, mtimeMs: g.st.mtimeMs }, manifest });
  return manifest;
}

/** The memoised manifest digest when every file is unchanged (stat only, no read); else null. */
export function cachedManifestDigest(root, gltfRel) {
  const hit = memo.get(`${root}\0${gltfRel}`);
  if (!hit) return null;
  const g = resolveSafe(root, gltfRel);
  if (g.err || !still(g.st, hit.gltf)) return null;
  return hit.manifest.entries.every((e) => still(statOf(root, e.rel), e))
    ? hit.manifest.digest
    : null;
}

/** The sidecar files a .gltf names that exist in this checkout (trash moves only the .gltf and
 *  lists these as left behind). Synchronous, capped at GLTF_HOST_CAP; [] on anything odd. */
export function sidecarsOnDisk(root, gltfRel, fsLike = nodeFs) {
  const g = resolveSafe(root, gltfRel);
  if (g.err || g.st.size > GLTF_HOST_CAP) return [];
  try {
    const uris = sidecarUris(JSON.parse(fsLike.readFileSync(g.abs, "utf8"))).slice(0, MAX_SIDECARS);
    return [
      ...new Set(
        uris.map((u) => sidecarRel(gltfRel, u)).filter((r) => r && !resolveSidecar(root, r).err),
      ),
    ];
  } catch {
    return [];
  }
}

function statOf(root, rel) {
  const r = resolveSidecar(root, rel);
  return r.err ? null : r.st;
}

/** One manifest entry, served only when the checkout's manifest still has this digest. */
export async function manifestEntry(root, gltfRel, digest, i, opts = {}) {
  const m = await gltfManifest(root, gltfRel, opts);
  if (!m.ok || m.digest !== digest || !Number.isInteger(i) || i < 0 || i >= m.entries.length)
    return null;
  const entry = m.entries[i];
  const r = resolveSidecar(root, entry.rel);
  if (r.err || !still(r.st, entry)) return null;
  return { abs: r.abs, st: r.st, entry };
}
