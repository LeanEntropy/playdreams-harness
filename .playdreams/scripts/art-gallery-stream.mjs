// Video streaming for the gallery (plan 2026-11-20 §5 Playback, §9, §10):
//   GET      gallery/stream-ticket/<pathId>/<sha256>   (token) → { ok, url, expiresAt }
//   GET|HEAD gallery/stream/<ticket>                    (ticket) → 200 | 206 | 416 | 404 | 409 CHANGED
// A `<video src>` cannot send the session token header, and the token must never sit in a URL, so
// the page trades its token for a ticket bound to ONE version for ten minutes:
//   base64url("<pathId>|<sha256>|<expiresAt>") + "." + base64url(HMAC-SHA256(sessionToken, payload))
// The stream route accepts only that ticket (the session token is never read there), still checks
// the Host exactly (DNS rebinding), resolves the copy from the census through resolveSafe in its own
// checkout, and verifies it by census size + mtime, hashing once when they disagree. Bytes go out by
// file stream, so seeking a long clip reads one range, never the whole file. No reply names a path.
import { createHmac, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileShaAsync } from "./art-file-sha.mjs";
import { notFound, reply, resolveSafe, withSecurity } from "./art-gallery-safe.mjs";
import { holdersOf, PATH_ID_RE, pathOf, servingOf } from "./art-gallery-versions.mjs";
import { gltfManifest, manifestEntry } from "./art-model-sidecars.mjs";
import { MEDIA_EXT } from "./art-registry-media.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { safeMessage, sendError, sendJson } from "./sprite-studio-api-http.mjs";
import { expectedOrigins } from "./sprite-studio-auth.mjs";
import { parseRange } from "./sprite-studio-media-range.mjs";

export const STREAM_PATHS = /^gallery\/stream\//;
export const TICKET_TTL_MS = 10 * 60 * 1000;
const SHA_RE = /^[0-9a-f]{64}$/;
const NO_CACHE = ["private", "no-cache"].join(", ");
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const READ = new Set(["GET", "HEAD"]);
const CID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DIGEST_RE = /^([0-9a-f]{64})?$/;
const isGltf = (rel) => extname(rel).toLowerCase() === ".gltf";
const SIDECAR_TYPES = {
  bin: "application/octet-stream",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ktx2: "image/ktx2",
};

const sign = (token, payload) => createHmac("sha256", token).update(payload).digest();
// Clips and 3D models stream (a model is never sent whole by any other route, plan 2026-12-09).
const STREAMABLE = new Set(["video", "model"]);
const isVideo = (rel) => STREAMABLE.has(MEDIA_EXT[extname(rel).slice(1).toLowerCase()]?.kind);

/** Mint a ticket for one version; "" when there is no session token to sign with. A .gltf's ticket
 *  is also bound to one checkout id and its sidecar manifest digest (`bind`, plan 2026-12-09 step 9). */
export function mintTicket(token, pathId, sha, now, bind = null) {
  if (typeof token !== "string" || !token) return "";
  const tail = bind ? `|${bind.cid}|${bind.digest}` : "";
  const payload = Buffer.from(`${pathId}|${sha}|${now + TICKET_TTL_MS}${tail}`).toString(
    "base64url",
  );
  return `${payload}.${sign(token, payload).toString("base64url")}`;
}

/** `{ pathId, sha }` for a ticket signed by `token` and not yet expired at `now`; else null. */
export function readTicket(token, ticket, now) {
  if (typeof token !== "string" || !token || typeof ticket !== "string") return null;
  const parts = ticket.split(".");
  if (parts.length !== 2 || !B64URL_RE.test(parts[0]) || !B64URL_RE.test(parts[1])) return null;
  const want = sign(token, parts[0]);
  const got = Buffer.from(parts[1], "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const f = Buffer.from(parts[0], "base64url").toString("utf8").split("|");
  const [pathId, sha, exp, cid, digest] = f;
  if (
    (f.length !== 3 && f.length !== 5) ||
    !PATH_ID_RE.test(pathId ?? "") ||
    !SHA_RE.test(sha ?? "")
  )
    return null;
  if (f.length === 5 && (!CID_RE.test(cid) || !DIGEST_RE.test(digest))) return null;
  const expiresAt = Number(exp);
  if (!Number.isSafeInteger(expiresAt) || now >= expiresAt) return null;
  return f.length === 5 ? { pathId, sha, cid, digest } : { pathId, sha };
}

function target(v, registry, pathId, sha) {
  if (!PATH_ID_RE.test(pathId) || !SHA_RE.test(sha)) return null;
  const p = pathOf(v, registry, pathId);
  if (!p) return null;
  const rel = v.index?.assets?.[p.key]?.path ?? p.rel;
  return isVideo(rel) ? { key: p.key, rel } : null;
}

/** The serving copy, then every other census holder; else an uncensused primary. */
function candidates(v, key, sha) {
  const serving = servingOf(v, key, sha);
  const held = holdersOf(v, key, sha);
  const out = serving && held.some((c) => c.id === serving.id) ? [serving] : [];
  for (const c of held) if (!out.includes(c)) out.push(c);
  if (!out.length && v.main && !v.scans.get(v.main.id)?.files.has(key)) out.push(v.main);
  return out;
}

/** GET gallery/stream-ticket/<pathId>/<sha256> — behind the session token gate. A .gltf's reply adds
 *  its sidecars ({ uri, url } by manifest index) and depsDigest, all bound to one checkout. */
export async function routeStreamTicket(res, method, v, registry, pathId, sha, cfg) {
  const t = target(v, registry, pathId, sha);
  if (!t) return notFound(res, method);
  const now = (typeof cfg.clock === "function" ? cfg.clock : Date.now)();
  let bind = null;
  let m = null;
  if (isGltf(t.rel)) {
    const c = candidates(v, t.key, sha).find((x) => {
      const r = resolveSafe(x.root, t.rel);
      const f = r.err ? null : v.scans.get(x.id)?.files.get(t.key);
      return f?.sha256 === sha && f.size === r.st.size && f.mtimeMs === r.st.mtimeMs;
    });
    if (!c) return notFound(res, method);
    m = await gltfManifest(c.root, t.rel);
    if (!m.ok) {
      const error =
        m.code === "MISSING_SIDECAR"
          ? "a file this model needs is missing"
          : "this model's files cannot be served";
      return reply(res, method, 409, { ok: false, code: m.code, error });
    }
    bind = { cid: c.id, digest: m.digest };
  }
  const ticket = mintTicket(cfg.token, pathId, sha, now, bind);
  if (!ticket) return notFound(res, method);
  const url = `${API_PREFIX}gallery/stream/${ticket}`;
  const extra = m
    ? {
        sidecars: m.entries.map((e, i) => ({ uri: e.uri, url: `${url}/${i}` })),
        depsDigest: m.digest,
      }
    : {};
  return reply(res, method, 200, { ok: true, url, expiresAt: now + TICKET_TTL_MS, ...extra });
}

/** Bytes by file stream, with Range: seeking reads one range, never the whole file. */
function sendFile(req, res, method, abs, size, type) {
  const head = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    ...withSecurity({ "Cache-Control": NO_CACHE }),
  };
  const range = parseRange(req.headers?.range, size);
  if (range?.unsatisfiable) {
    res.writeHead(416, { ...head, "Content-Range": `bytes */${size}`, "Content-Length": 0 });
    return res.end();
  }
  const [start, end] = range ? [range.start, range.end] : [0, size - 1];
  const extra = range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {};
  res.writeHead(range ? 206 : 200, { ...head, ...extra, "Content-Length": end - start + 1 });
  if (method === "HEAD" || size === 0) return res.end();
  return pipeline(fs.createReadStream(abs, { start, end }), res);
}

async function serveSidecar(req, res, method, v, t, tk, index) {
  const c = v.checkouts.find((x) => x.id === tk.cid);
  const i = /^\d{1,3}$/.test(index) ? Number(index) : -1;
  const hit = c ? await manifestEntry(c.root, t.rel, tk.digest, i) : null;
  if (!hit) return notFound(res, method);
  const type = SIDECAR_TYPES[extname(hit.entry.rel).slice(1).toLowerCase()];
  return sendFile(req, res, method, hit.abs, hit.st.size, type);
}

async function serve(req, res, method, v, t, sha, cid) {
  let changed = false;
  for (const c of candidates(v, t.key, sha)) {
    if (cid && c.id !== cid) continue; // a .gltf ticket serves the checkout its sidecars came from
    const r = resolveSafe(c.root, t.rel);
    if (r.err) continue;
    const f = v.scans.get(c.id)?.files.get(t.key);
    const same = f?.sha256 === sha && f.size === r.st.size && f.mtimeMs === r.st.mtimeMs;
    if (!same && (await fileShaAsync(r.abs, r.st)) !== sha) {
      changed = true;
      continue;
    }
    const size = r.st.size;
    const head = {
      "Content-Type": MEDIA_EXT[extname(t.rel).slice(1).toLowerCase()].mediaType,
      "Accept-Ranges": "bytes",
      ...withSecurity({ "Cache-Control": "private, no-cache" }),
    };
    const range = parseRange(req.headers?.range, size);
    if (range?.unsatisfiable) {
      res.writeHead(416, { ...head, "Content-Range": `bytes */${size}`, "Content-Length": 0 });
      return res.end();
    }
    const [start, end] = range ? [range.start, range.end] : [0, size - 1];
    const extra = range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {};
    res.writeHead(range ? 206 : 200, { ...head, ...extra, "Content-Length": end - start + 1 });
    if (method === "HEAD" || size === 0) return res.end();
    return pipeline(fs.createReadStream(r.abs, { start, end }), res);
  }
  if (!changed) return notFound(res, method);
  return reply(res, method, 409, {
    ok: false,
    code: "CHANGED",
    error: "the file changed since it was indexed",
    changed: true,
  });
}

/**
 * GET|HEAD gallery/stream/<ticket>. Dispatched by art-gallery-api.mjs BEFORE the token gate.
 * `stateOf(home)` → { view(), index } — the API's per-home cached state.
 */
export async function handleStream(req, res, cfg, rawPath, rest, stateOf) {
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  try {
    const host = typeof req.headers?.host === "string" ? req.headers.host : "";
    const hosts = expectedOrigins(cfg.port).map((o) => o.slice("http://".length));
    if (!hosts.includes(host)) {
      const error = safeMessage("BAD_HOST", "the Host header is not this studio", cfg);
      return sendJson(res, 403, { ok: false, code: "BAD_HOST", error });
    }
    const segs = rest.split("/");
    let url;
    try {
      url = new URL(req.url, "http://127.0.0.1");
    } catch {
      return notFound(res, method);
    }
    if (!READ.has(method) || (segs.length !== 3 && segs.length !== 4) || url.pathname !== rawPath)
      return notFound(res, method);
    if (typeof cfg.repoRoot !== "string" || !cfg.repoRoot) return notFound(res, method);
    const now = (typeof cfg.clock === "function" ? cfg.clock : Date.now)();
    const tk = readTicket(cfg.token, segs[2], now);
    if (!tk) return notFound(res, method);
    const state = stateOf(projectIdentity(cfg.repoRoot).home);
    const v = state.view();
    const t = target(v, state.index, tk.pathId, tk.sha);
    if (!t) return notFound(res, method);
    if (segs.length === 4 || tk.cid || isGltf(t.rel)) {
      if (!tk.cid || !isGltf(t.rel)) return notFound(res, method);
      if (segs.length === 4) return await serveSidecar(req, res, method, v, t, tk, segs[3]);
    }
    return await serve(req, res, method, v, t, tk.sha, tk.cid);
  } catch (e) {
    if (!res.headersSent) sendError(res, e, cfg);
    else res.destroy?.();
  }
}
