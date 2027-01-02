// A 3D model's facts (plan 2026-12-09 §5.1): exact reads from ONE verified file handle (the GLB
// header, the JSON chunk, a bounded prefix of each embedded image), the pure walk in
// art-model-walk.mjs, and a versioned per-sha cache with its own size cap. Runs in the model-meta
// worker (art-model-meta-jobs.mjs), never on the request thread.
//
//   readGlbMeta(abs, { fsLike, expect }) -> facts (status ok | partial | invalid | changed)
//     `expect` { size, mtimeMs }: the census fact the sha was taken from; a mismatch = "changed".
//   cachedModelMeta(home, sha) -> facts | null
//   writeModelMeta(home, sha, facts)  (prunes the cache to CACHE_CAP_BYTES, oldest first)
//   modelMetaDir(home)
import * as nodeFs from "node:fs";
import { extname, join } from "node:path";
import { sidecarForm, sidecarUris } from "./art-model-sidecars.mjs";
import { walkGltf } from "./art-model-walk.mjs";
import { headerDims } from "./art-registry-media.mjs";

export const PARSER_VERSION = 1;
export const JSON_CAP = 16 * 1024 * 1024;
export const CACHE_CAP_BYTES = 20 * 1024 * 1024;
const IMAGE_PREFIX = 64 * 1024;
const MAX_IMAGES = 128;
const OUT_CAP = 16 * 1024;
const SHA_RE = /^[0-9a-f]{64}$/;
const GLTF = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

export const modelMetaDir = (home) =>
  join(home, ".playdreams", "var", "art", "previews", "model-meta", `v${PARSER_VERSION}`);

function readAt(fsLike, fd, pos, len) {
  const b = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = fsLike.readSync(fd, b, got, len - got, pos + got);
    if (n <= 0) break;
    got += n;
  }
  return b.subarray(0, got);
}

function dataUriPrefix(uri) {
  const comma = uri.indexOf(",");
  if (comma < 0 || !uri.slice(0, comma).endsWith(";base64")) return null;
  const chars = Math.ceil((IMAGE_PREFIX * 4) / 3 / 4) * 4;
  return Buffer.from(uri.slice(comma + 1, comma + 1 + chars), "base64");
}

function imageDimsOf(json, fsLike, fd, bin) {
  const images = Array.isArray(json.images) ? json.images.slice(0, MAX_IMAGES) : [];
  const views = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  const buf0 = Array.isArray(json.buffers) ? json.buffers[0] : null;
  return images.map((im) => {
    try {
      if (typeof im?.uri === "string")
        return im.uri.startsWith("data:")
          ? headerDims(dataUriPrefix(im.uri) ?? Buffer.alloc(0))
          : null;
      const v = views[im?.bufferView];
      if (v?.buffer !== 0 || !bin || typeof buf0?.uri === "string") return null;
      const off = Number.isSafeInteger(v.byteOffset) ? v.byteOffset : 0;
      const len = Math.min(IMAGE_PREFIX, Number.isSafeInteger(v.byteLength) ? v.byteLength : 0);
      if (off < 0 || len <= 0 || off + len > bin.length) return null;
      return headerDims(readAt(fsLike, fd, bin.start + off, len));
    } catch {
      return null;
    }
  });
}

/** Caps the serialized size: names first, then the image list. */
function capOutput(facts) {
  const size = () => Buffer.byteLength(JSON.stringify(facts));
  while (size() > OUT_CAP && facts.untrusted?.names?.length) facts.untrusted.names.pop();
  while (size() > OUT_CAP && facts.images?.length) facts.images.pop();
  while (size() > OUT_CAP && facts.animations?.length) facts.animations.pop();
  return facts;
}

/** A .gltf: its JSON alone (sidecar sizes and image dimensions are unknown here). A relative URI
 *  is a sidecar, not an external resource; only a URI no sidecar can be (http:, /abs, ..) is. */
function readGltfMeta(abs, fsLike, expect) {
  const st = fsLike.statSync(abs);
  const base = { v: PARSER_VERSION, format: "gltf", bytes: st.size };
  if (expect && (expect.size !== st.size || expect.mtimeMs !== st.mtimeMs))
    return { ...base, status: "changed" };
  if (st.size > JSON_CAP) return { ...base, status: "partial", partial: "json-too-large" };
  let json;
  try {
    json = JSON.parse(fsLike.readFileSync(abs, "utf8"));
  } catch {
    return { ...base, status: "invalid", invalid: "bad-json" };
  }
  const facts = walkGltf(json, { imageDims: [] });
  const uris = facts.status === "invalid" ? [] : sidecarUris(json);
  const extra =
    facts.status === "invalid"
      ? {}
      : { externalResources: uris.some((u) => !sidecarForm(u)), sidecars: uris.length };
  return capOutput({ ...base, ...facts, ...extra });
}

/** FBX is view-only (plan 2026-12-09 step 12): the server records its size alone, never parses it;
 *  the viewer measures the counts after loading. */
function readFbxMeta(abs, fsLike, expect) {
  const st = fsLike.statSync(abs);
  const base = { v: PARSER_VERSION, format: "fbx", bytes: st.size };
  if (expect && (expect.size !== st.size || expect.mtimeMs !== st.mtimeMs))
    return { ...base, status: "changed" };
  return { ...base, status: "ok", viewOnly: true, measured: false };
}

export function readGlbMeta(abs, { fsLike = nodeFs, expect = null } = {}) {
  const ext = extname(abs).toLowerCase();
  if (ext === ".gltf") return readGltfMeta(abs, fsLike, expect);
  if (ext === ".fbx") return readFbxMeta(abs, fsLike, expect);
  const fd = fsLike.openSync(abs, "r");
  try {
    const st = fsLike.fstatSync(fd);
    const base = { v: PARSER_VERSION, format: "glb", bytes: st.size };
    if (expect && (expect.size !== st.size || expect.mtimeMs !== st.mtimeMs))
      return { ...base, status: "changed" };
    const invalid = (why) => ({ ...base, status: "invalid", invalid: why });
    const head = readAt(fsLike, fd, 0, 20);
    if (head.length < 20 || head.readUInt32LE(0) !== GLTF) return invalid("not-glb");
    if (head.readUInt32LE(4) !== 2) return invalid("glb-version");
    const declared = head.readUInt32LE(8);
    if (declared > st.size || declared < 20) return invalid("glb-length");
    const jsonLen = head.readUInt32LE(12);
    if (head.readUInt32LE(16) !== JSON_CHUNK) return invalid("json-chunk-type");
    if (jsonLen % 4 !== 0 || 20 + jsonLen > declared) return invalid("json-chunk-length");
    if (jsonLen > JSON_CAP) return { ...base, status: "partial", partial: "json-too-large" };
    let json;
    try {
      json = JSON.parse(readAt(fsLike, fd, 20, jsonLen).toString("utf8"));
    } catch {
      return invalid("bad-json");
    }
    let bin = null;
    const binAt = 20 + jsonLen;
    if (binAt + 8 <= declared) {
      const bh = readAt(fsLike, fd, binAt, 8);
      const len = bh.readUInt32LE(0);
      if (bh.readUInt32LE(4) === BIN_CHUNK && binAt + 8 + len <= declared)
        bin = { start: binAt + 8, length: len };
    }
    const facts = walkGltf(json, { imageDims: imageDimsOf(json, fsLike, fd, bin) });
    return capOutput({ ...base, ...facts });
  } finally {
    fsLike.closeSync(fd);
  }
}

export function cachedModelMeta(home, sha) {
  if (!SHA_RE.test(String(sha))) return null;
  try {
    const m = JSON.parse(nodeFs.readFileSync(join(modelMetaDir(home), `${sha}.json`), "utf8"));
    return m?.v === PARSER_VERSION ? m : null;
  } catch {
    return null;
  }
}

function prune(dir) {
  const files = [];
  let total = 0;
  for (const n of nodeFs.readdirSync(dir)) {
    if (!n.endsWith(".json")) continue;
    try {
      const st = nodeFs.statSync(join(dir, n));
      files.push({ n, size: st.size, at: st.mtimeMs });
      total += st.size;
    } catch {}
  }
  files.sort((a, b) => a.at - b.at);
  for (const f of files) {
    if (total <= CACHE_CAP_BYTES) break;
    try {
      nodeFs.rmSync(join(dir, f.n), { force: true });
      total -= f.size;
    } catch {}
  }
}

export function writeModelMeta(home, sha, facts) {
  if (!SHA_RE.test(String(sha)) || !facts || facts.status === "changed") return;
  const dir = modelMetaDir(home);
  nodeFs.mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${sha}.${process.pid}.tmp`);
  nodeFs.writeFileSync(tmp, JSON.stringify(facts));
  nodeFs.renameSync(tmp, join(dir, `${sha}.json`));
  prune(dir);
}
