// Version media and picker routes of the unified gallery (plan 2026-11-18 §11, §12, §14):
//   GET gallery/version/<pathId>/<sha256>            verified bytes from any checkout holding them
//   GET gallery/preview/<pathId>/<sha256>?s=<px>&r=<rev>   cached thumbnail (or the version bytes)
//   GET gallery/targets                              edit-target picker data
// Requests carry ids only (pathId, sha256), never a path, folder or branch. A copy is served only
// through resolveSafe in its own checkout root (media extension, no link or junction, a regular
// file) and only when its bytes hash to the requested sha256: none holds it → 404, a holder whose
// file changed → 409 CHANGED. A preview URL is bound to the version's presentation revision: a
// stale `r` answers 409 with the current `rev`, so a cached URL never shows other dependencies.
// A video's preview is its poster (art-video-poster.mjs, plan 2026-11-20 §5): a PNG, or 404
// NO_POSTER with `none` ("ffmpeg-missing" | "decode-failed") for the neutral tile; never the clip.
//   GET gallery/branch-preview/<pathId>/<gitId>?s=<px>   a branch-only version (no file on disk):
// the asset's index entry must list that git object as a branch-only version; its bytes come from
// ONE `git cat-file blob` and are kept under the derived checkouts dir by their content sha256
// (plus a gitId -> sha256 alias: a git object never changes), so later requests run no git.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { extname, join } from "node:path";
import { checkoutsDir } from "./art-checkout-git-io.mjs";
import { fileShaAsync } from "./art-file-sha.mjs";
import { posterSeams } from "./art-gallery-item-media.mjs";
import { isModelPath, noThumbnail, streamOnly } from "./art-gallery-model-policy.mjs";
import {
  etagMatches,
  IMMUTABLE,
  notFound,
  notModified,
  reply,
  resolveSafe,
  sendBytes,
  withSecurity,
} from "./art-gallery-safe.mjs";
import {
  currentRevOf,
  detailOf,
  holdersOf,
  labelOf,
  PATH_ID_RE,
  pathOf,
  servingOf,
} from "./art-gallery-versions.mjs";
import { gltfManifest } from "./art-model-sidecars.mjs";
import { readThumb, thumbKey } from "./art-model-thumbs.mjs";
import { MAX_PREVIEW_SIZE, previewFor, previewKey } from "./art-preview-cache.mjs";
import { MEDIA_EXT } from "./art-registry-media.mjs";
import { posterFor, posterForAsync, posterKey } from "./art-video-poster.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { defaultEditDestination, readConfig } from "./playdreams-mcp/config.mjs";

const SHA_RE = /^[0-9a-f]{64}$/;
const GIT_ID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const BLOB_CAP_BYTES = 256 * 1024 * 1024;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const isVideo = (rel) => MEDIA_EXT[extname(rel).slice(1).toLowerCase()]?.kind === "video";

/** Candidate copies: the serving copy, then every other census holder; else an uncensused primary. */
function candidates(v, key, sha) {
  const serving = servingOf(v, key, sha);
  const held = holdersOf(v, key, sha);
  const out = serving && held.some((c) => c.id === serving.id) ? [serving] : [];
  for (const c of held) if (!out.includes(c)) out.push(c);
  const mainKnows = v.scans.get(v.main?.id)?.files.has(key);
  if (!out.length && v.main && !mainKnows) out.push(v.main);
  return out;
}

function target(v, registry, pathId, sha) {
  if (!PATH_ID_RE.test(pathId) || !SHA_RE.test(sha)) return null;
  const p = pathOf(v, registry, pathId);
  return p ? { key: p.key, rel: v.index?.assets?.[p.key]?.path ?? p.rel } : null;
}

const changedReply = (res, method, extra = {}) =>
  reply(res, method, 409, {
    ok: false,
    code: "CHANGED",
    error: "the file changed since it was indexed",
    changed: true,
    ...extra,
  });

/** GET gallery/version/<pathId>/<sha256> */
export function routeVersion(req, res, method, v, registry, pathId, sha) {
  const t = target(v, registry, pathId, sha);
  if (!t) return notFound(res, method);
  if (isModelPath(t.rel)) return streamOnly(res, method);
  let changed = false;
  for (const c of candidates(v, t.key, sha)) {
    const r = resolveSafe(c.root, t.rel);
    if (r.err) continue;
    const buf = fs.readFileSync(r.abs);
    if (sha256(buf) !== sha) {
      changed = true;
      continue;
    }
    const headers = { ETag: `"${sha}"`, "Cache-Control": IMMUTABLE };
    if (etagMatches(req, headers.ETag)) return notModified(res, headers);
    return sendBytes(res, method, t.rel, buf, headers);
  }
  return changed ? changedReply(res, method) : notFound(res, method);
}

const catFile = (args, { cwd }) =>
  execFileSync("git", args, {
    cwd,
    encoding: "buffer",
    maxBuffer: BLOB_CAP_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
    windowsHide: true,
  });
export const branchBlobDir = (home) => join(checkoutsDir(home), "branch-blobs");

function writeAtomicFile(path, buf) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, path);
}

/** The branch object's bytes on disk: { root, rel, sha256 } (cache first, else one cat-file). */
function branchBlob(home, gitId, ext, runGit) {
  const dir = branchBlobDir(home);
  const alias = join(dir, `${gitId}.sha`);
  try {
    const known = fs.readFileSync(alias, "utf8").trim();
    if (SHA_RE.test(known) && fs.existsSync(join(dir, `${known}${ext}`)))
      return { root: dir, rel: `${known}${ext}`, sha256: known };
  } catch {}
  const out = runGit(["cat-file", "blob", gitId], { cwd: home });
  const buf = Buffer.isBuffer(out) ? out : Buffer.from(out ?? "");
  const sha = sha256(buf);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(join(dir, `${sha}${ext}`))) writeAtomicFile(join(dir, `${sha}${ext}`), buf);
  writeAtomicFile(alias, sha);
  return { root: dir, rel: `${sha}${ext}`, sha256: sha };
}

/** GET gallery/branch-preview/<pathId>/<gitId>?s=<px> */
export function routeBranchPreview(req, res, method, v, registry, pathId, gitId, url, opts = {}) {
  const size = Number(url.searchParams.get("s"));
  if (!Number.isInteger(size) || size < 1 || size > MAX_PREVIEW_SIZE)
    return reply(res, method, 400, { ok: false, code: "BAD_REQUEST", error: "s required" });
  if (!PATH_ID_RE.test(pathId) || !GIT_ID_RE.test(gitId)) return notFound(res, method);
  const p = pathOf(v, registry, pathId);
  const a = p ? v.index?.assets?.[p.key] : null;
  if (!a?.versions?.some((x) => x.branchOnly && x.gitId === gitId)) return notFound(res, method);
  const rel = a.path ?? p.rel;
  const ext = extname(rel).toLowerCase();
  if (!MEDIA_EXT[ext.slice(1)]) return notFound(res, method);
  if (isModelPath(rel)) return noThumbnail(res, method, "branch-only"); // before any git blob
  let blob;
  try {
    blob = branchBlob(v.home, gitId, ext, opts.runGit ?? catFile);
  } catch {
    return notFound(res, method); // git failed, timed out or the object is gone
  }
  const video = isVideo(rel);
  const key = video ? posterKey(blob.sha256, size) : previewKey(blob.sha256, [], size);
  const headers = { ETag: `"${key}"`, "Cache-Control": IMMUTABLE };
  if (etagMatches(req, headers.ETag)) return notModified(res, headers);
  const at = { root: blob.root, rel: blob.rel, sha256: blob.sha256, size };
  let out;
  try {
    out = video ? posterFor(v.home, at, posterSeams()) : previewFor(v.home, { ...at, deps: [] });
  } catch {
    return notFound(res, method);
  }
  if (out.none)
    return reply(res, method, 404, {
      ok: false,
      code: "NO_POSTER",
      error: "no poster for this video",
      none: out.none,
    });
  if (out.raw)
    return sendBytes(res, method, rel, fs.readFileSync(join(blob.root, blob.rel)), headers);
  const png = fs.readFileSync(out.path);
  res.writeHead(200, {
    "Content-Type": out.mime,
    "Content-Length": png.length,
    ...withSecurity(headers),
  });
  return res.end(method === "HEAD" ? undefined : png);
}

/** GET gallery/preview/<pathId>/<sha256>?s=<px>&r=<rev> */
async function modelThumb(req, res, method, home, sha, root, rel) {
  const deps = extname(rel).toLowerCase() === ".gltf" ? (await gltfManifest(root, rel)).digest : "";
  const t = typeof deps === "string" ? readThumb(home, thumbKey(sha, deps)) : null;
  if (!t) return noThumbnail(res, method);
  const headers = { ETag: `"${t.png}"`, "Cache-Control": "no-cache" };
  if (etagMatches(req, headers.ETag)) return notModified(res, headers);
  return sendBytes(res, method, "t.png", fs.readFileSync(t.path), headers);
}

export async function routePreview(req, res, method, v, registry, pathId, sha, url) {
  const size = Number(url.searchParams.get("s"));
  const want = url.searchParams.get("r") ?? "";
  if (!Number.isInteger(size) || size < 1 || size > MAX_PREVIEW_SIZE || !SHA_RE.test(want))
    return reply(res, method, 400, { ok: false, code: "BAD_REQUEST", error: "s and r required" });
  const t = target(v, registry, pathId, sha);
  if (!t) return notFound(res, method);
  let changed = false;
  for (const c of candidates(v, t.key, sha)) {
    const r = resolveSafe(c.root, t.rel);
    if (r.err) continue;
    const f = v.scans.get(c.id)?.files.get(t.key);
    const same = f?.sha256 === sha && f.size === r.st.size && f.mtimeMs === r.st.mtimeMs;
    if (!same && (await fileShaAsync(r.abs, r.st)) !== sha) {
      changed = true; // hashed off the event loop, once per file identity (art-file-sha)
      continue;
    }
    const rev = currentRevOf(v, c, t.rel, sha); // live: the list's display memo may trail an edit
    if (want !== rev) return changedReply(res, method, { rev });
    // A model's preview is its browser-rendered thumbnail, never the model's bytes.
    if (isModelPath(t.rel)) return modelThumb(req, res, method, v.home, sha, c.root, t.rel);
    const video = isVideo(t.rel);
    const key = video ? posterKey(sha, size) : previewKey(sha, [], size);
    const headers = { ETag: `"${key}"`, "Cache-Control": IMMUTABLE };
    if (etagMatches(req, headers.ETag)) return notModified(res, headers);
    let out;
    try {
      const at = { root: c.root, rel: t.rel, sha256: sha, size };
      out = video
        ? await posterForAsync(v.home, at, posterSeams()) // never blocks the host (ffmpeg async)
        : previewFor(v.home, { ...at, deps: [] });
    } catch (e) {
      if (e?.code !== "CHANGED") throw e;
      changed = true;
      continue;
    }
    if (out.none) {
      const why = {
        ok: false,
        code: "NO_POSTER",
        error: "no poster for this video",
        none: out.none,
      };
      return reply(res, method, 404, out.hint ? { ...why, hint: out.hint } : why);
    }
    if (out.raw) {
      const buf = fs.readFileSync(r.abs);
      if (sha256(buf) !== sha) {
        changed = true;
        continue;
      }
      return sendBytes(res, method, t.rel, buf, headers);
    }
    const png = fs.readFileSync(out.path);
    const head = { "Content-Type": out.mime, "Content-Length": png.length };
    res.writeHead(200, { ...head, ...withSecurity(headers) });
    return res.end(method === "HEAD" ? undefined : png);
  }
  return changed ? changedReply(res, method) : notFound(res, method);
}

/**
 * GET gallery/targets — picker data. `changedAgo`: ms since the checkout's newest censused file.
 * `defaultEdit`: "main" when the home's studio.defaultEditDestination says so, else null (ask).
 */
export function routeTargets(res, method, v, now = Date.now) {
  const t = now();
  const targets = v.checkouts.map((c) => {
    const lab = labelOf(v, c);
    let newest = null;
    for (const f of v.scans.get(c.id)?.files.values() ?? [])
      if (newest === null || f.mtimeMs > newest) newest = f.mtimeMs;
    return {
      checkoutId: c.id,
      label: lab.label,
      labelSource: lab.source,
      primary: c.primary === true,
      changedAgo: newest === null ? null : Math.max(0, t - newest),
      detail: detailOf(c),
    };
  });
  const defaultEdit = defaultEditDestination(readConfig(v.home));
  return reply(res, method, 200, { ok: true, targets, defaultEdit });
}
