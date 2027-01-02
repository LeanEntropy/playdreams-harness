// 3D model thumbnails (plan 2026-12-09 §6.3). The browser renders a model and uploads a small PNG;
// the server checks the header before any inflate, decodes under a thumbnail-sized ceiling, and
// stores a canonical re-encode (never the uploaded bytes) as previews/mthumb-<pngSha>.png. A
// pointer previews/model-thumbs/<versionKey>.ptr { png, rev, at } names the current one.
//
//   thumbKey(sha, depsDigest)        the version's key ("model-thumb:v1"; deps empty for a .glb)
//   checkThumbHeader(buf)            -> { width, height } | throws BAD_PNG (no inflate)
//   readThumb(home, key)             -> { png, rev, at, path } | null (pointer + PNG both present)
//   storeThumb(home, key, buf, { mode, rev }) -> { png, adopted }
//   readThumbBody(req)               -> Buffer (128 KiB, counted while reading)
//   routeModelThumb(req, res, v, registry, pathId, sha, url)   POST gallery/model-thumb/...
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { extname, join } from "node:path";
import { isModelPath } from "./art-gallery-model-policy.mjs";
import { reply, resolveSafe } from "./art-gallery-safe.mjs";
import { currentRevOf, holdersOf, PATH_ID_RE, pathOf, servingOf } from "./art-gallery-versions.mjs";
import { cachedManifestDigest, gltfManifest } from "./art-model-sidecars.mjs";
import { previewDir, previewKey, writePreviewEntry } from "./art-preview-cache.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export const THUMB_MAX_BODY = 128 * 1024;
export const THUMB_MIN = 16;
export const THUMB_MAX = 256;
export const THUMB_MAX_RAW = THUMB_MAX * THUMB_MAX * 4 + THUMB_MAX;
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const SHA_RE = /^[0-9a-f]{64}$/;
const DEPS_RE = /^([0-9a-f]{64})?$/;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const bad = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

const isGltf = (rel) => extname(rel).toLowerCase() === ".gltf";
/** The deps digest a list/item lookup can use without reading: "" for a .glb, the memoised
 *  sidecar digest for a .gltf (null until a viewer or upload built its manifest). */
export const thumbDeps = (root, rel) => (isGltf(rel) ? cachedManifestDigest(root, rel) : "");
export const thumbKey = (sha, depsDigest = "") =>
  previewKey(sha, ["model-thumb:v1", depsDigest], THUMB_MAX);
const ptrDir = (home) => join(previewDir(home), "model-thumbs");
const ptrPath = (home, key) => join(ptrDir(home), `${key}.ptr`);
const pngName = (png) => `mthumb-${png}.png`;

/** Signature and IHDR (first chunk) only: limits checked on 33 bytes, before any inflate. */
export function checkThumbHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG))
    throw bad("BAD_PNG", "not a PNG");
  if (buf.readUInt32BE(8) !== 13 || buf.toString("latin1", 12, 16) !== "IHDR")
    throw bad("BAD_PNG", "IHDR must be the first chunk");
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const [depth, color, comp, filter, lace] = buf.subarray(24, 29);
  const inRange = (n) => n >= THUMB_MIN && n <= THUMB_MAX;
  if (!inRange(width) || !inRange(height))
    throw bad("BAD_PNG", `a thumbnail is ${THUMB_MIN} to ${THUMB_MAX} px on each side`);
  if (depth !== 8 || (color !== 2 && color !== 6) || comp !== 0 || filter !== 0 || lace !== 0)
    throw bad("BAD_PNG", "a thumbnail is an 8-bit RGB or RGBA PNG, not interlaced");
  if (height * (width * (color === 6 ? 4 : 3) + 1) > THUMB_MAX_RAW)
    throw bad("BAD_PNG", "too large");
  return { width, height };
}

export function readThumb(home, key, fsLike = nodeFs) {
  try {
    const p = JSON.parse(fsLike.readFileSync(ptrPath(home, key), "utf8"));
    if (!SHA_RE.test(p?.png ?? "")) return null;
    const path = join(previewDir(home), pngName(p.png));
    if (!fsLike.existsSync(path)) return null; // evicted by the preview cap: render again
    return { png: p.png, rev: String(p.rev ?? ""), at: Number(p.at) || 0, path };
  } catch {
    return null;
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** create: only when none is current (a lost race adopts the winner). replace: swap the pointer. */
export function storeThumb(home, key, buf, opts = {}) {
  const {
    mode = "create",
    rev = "",
    fsLike = nodeFs,
    decode = decodePng,
    now = Date.now,
    retries = 3,
  } = opts;
  checkThumbHeader(buf);
  if (mode === "create") {
    const have = readThumb(home, key, fsLike);
    if (have) return { png: have.png, adopted: true };
  }
  let img;
  try {
    img = decode(buf, { maxDecodedBytes: THUMB_MAX_RAW });
  } catch {
    throw bad("BAD_PNG", "the PNG could not be decoded");
  }
  const canon = encodePng({ width: img.width, height: img.height, data: img.data });
  const png = sha256(canon);
  writePreviewEntry(home, pngName(png), canon, { fsLike });
  fsLike.mkdirSync(ptrDir(home), { recursive: true });
  const body = JSON.stringify({ png, rev, at: now() });
  const ptr = ptrPath(home, key);
  if (mode === "create") {
    try {
      fsLike.writeFileSync(ptr, body, { flag: "wx" });
      return { png, adopted: false };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const winner = readThumb(home, key, fsLike);
      if (winner) return { png: winner.png, adopted: true };
      // A pointer naming an evicted PNG: fall through and replace it.
    }
  }
  const tmp = `${ptr}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  fsLike.writeFileSync(tmp, body);
  for (let i = 0; ; i++) {
    try {
      fsLike.renameSync(tmp, ptr);
      return { png, adopted: false };
    } catch (e) {
      if (i + 1 >= retries) {
        fsLike.rmSync(tmp, { force: true });
        throw bad(
          "RETRY",
          `the thumbnail pointer is busy (${e.code ?? "rename failed"}); try again`,
          409,
        );
      }
      pause(25 * (i + 1));
    }
  }
}

export function readThumbBody(req, limit = THUMB_MAX_BODY) {
  const declared = req?.headers?.["content-length"];
  const tooLarge = () => bad("UPLOAD_TOO_LARGE", `a thumbnail is at most ${limit} bytes`, 413);
  if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > limit)
    return Promise.reject(tooLarge());
  return new Promise((ok, no) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const end = (fn, v) => {
      if (done) return;
      done = true;
      req.off?.("data", onData);
      fn(v);
    };
    function onData(c) {
      size += c.length;
      if (size > limit) {
        req.pause?.();
        return end(no, tooLarge());
      }
      chunks.push(c);
    }
    req.on("data", onData);
    req.on("end", () => end(ok, Buffer.concat(chunks)));
    req.on("error", () => end(no, bad("BAD_PNG", "the upload could not be read")));
  });
}

/** POST gallery/model-thumb/<pathId>/<sha>?rev=&deps=&mode=create|replace, body raw image/png. */
export async function routeModelThumb(req, res, v, registry, pathId, sha, url) {
  const q = (k) => url.searchParams.get(k) ?? "";
  const mode = q("mode") || "create";
  const p = PATH_ID_RE.test(pathId) && SHA_RE.test(sha) ? pathOf(v, registry, pathId) : null;
  const rel = p ? (v.index?.assets?.[p.key]?.path ?? p.rel) : null;
  if (!rel || !isModelPath(rel))
    return reply(res, "POST", 404, {
      ok: false,
      code: "NOT_FOUND",
      error: "no such model version",
    });
  if (
    !["create", "replace"].includes(mode) ||
    !DEPS_RE.test(q("deps")) ||
    (!isGltf(rel) && q("deps") !== "")
  )
    return reply(res, "POST", 400, {
      ok: false,
      code: "BAD_REQUEST",
      error: "mode is create or replace; deps is empty for a .glb, the sidecar digest for a .gltf",
    });
  try {
    const buf = await readThumbBody(req);
    const serving = servingOf(v, p.key, sha);
    for (const c of [serving, ...holdersOf(v, p.key, sha).filter((x) => x !== serving)].filter(
      Boolean,
    )) {
      const r = resolveSafe(c.root, rel);
      const f = r.err ? null : v.scans.get(c.id)?.files.get(p.key);
      if (f?.sha256 !== sha || f.size !== r.st.size || f.mtimeMs !== r.st.mtimeMs) continue;
      const rev = currentRevOf(v, c, rel, sha);
      if (q("rev") !== rev)
        return reply(res, "POST", 409, {
          ok: false,
          code: "CHANGED",
          error: "the version changed",
          rev,
        });
      const deps = isGltf(rel) ? (await gltfManifest(c.root, rel)).digest : "";
      if (q("deps") !== (deps ?? null))
        return reply(res, "POST", 409, {
          ok: false,
          code: "CHANGED",
          error: "the model's files changed",
          deps,
        });
      const out = storeThumb(v.home, thumbKey(sha, deps), buf, { mode, rev });
      return reply(res, "POST", 200, { ok: true, thumb: out.png, adopted: out.adopted });
    }
    return reply(res, "POST", 409, {
      ok: false,
      code: "CHANGED",
      error: "no current copy of this version",
    });
  } catch (e) {
    if (!e.code) throw e;
    return reply(res, "POST", e.status ?? 400, { ok: false, code: e.code, error: e.message });
  }
}
