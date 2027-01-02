// Shared plumbing of the gallery routes (art-gallery-api.mjs, art-gallery-versions.mjs): safe media
// resolution inside one checkout root, JSON/byte replies that honour HEAD, and ETag matching.
// resolveSafe: a media extension, inside the realpath of the root, no symlink or junction on the
// way, a regular file. Anything else answers { err } and nothing is read.
import * as fs from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { isMediaPath, MEDIA_EXT } from "./art-registry-media.mjs";
import { sendJson } from "./sprite-studio-api-http.mjs";
import { SECURITY_HEADERS } from "./sprite-studio-auth.mjs";

export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'";
export const IMMUTABLE = "private, max-age=31536000, immutable";

const sameReal = (a, b) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Resolve a root-relative media path safely: `{ abs, st }`, or `{ err: "MISSING" | "REFUSED" }`. */
export function resolveSafe(repoRoot, rel) {
  if (typeof rel !== "string" || !isMediaPath(rel)) return { err: "REFUSED" };
  return resolveContained(repoRoot, rel);
}

// A .gltf's sidecars (plan 2026-12-09 step 9): never media, served only from a server-built manifest.
export const SIDECAR_EXT = new Set(["bin", "png", "jpg", "jpeg", "webp", "ktx2"]);
export function resolveSidecar(repoRoot, rel) {
  if (typeof rel !== "string" || !SIDECAR_EXT.has(extname(rel).slice(1).toLowerCase()))
    return { err: "REFUSED" };
  return resolveContained(repoRoot, rel);
}

/** The containment half of resolveSafe, with no extension rule: callers bring their own. */
export function resolveContained(repoRoot, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || isAbsolute(rel))
    return { err: "REFUSED" };
  let rootReal;
  try {
    rootReal = fs.realpathSync(repoRoot);
  } catch {
    return { err: "REFUSED" };
  }
  const abs = resolve(rootReal, rel);
  const r = relative(rootReal, abs);
  if (!r || r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r)) return { err: "REFUSED" };
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch {
    try {
      fs.lstatSync(abs);
      return { err: "REFUSED" }; // present but unresolvable: a dangling link
    } catch {
      return { err: "MISSING" };
    }
  }
  if (!sameReal(real, abs)) return { err: "REFUSED" }; // a symlink or junction on the way
  const st = fs.statSync(real);
  return st.isFile() ? { abs: real, st } : { err: "REFUSED" };
}

export function reply(res, method, status, payload) {
  if (method !== "HEAD") return sendJson(res, status, payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS });
  res.end();
}

export const notFound = (res, method) =>
  reply(res, method, 404, { ok: false, code: "NOT_FOUND", error: "no such art" });

/** Security headers plus a route's own ETag / Cache-Control (which replaces `no-store`). */
export const withSecurity = (extra = {}) => ({
  ...SECURITY_HEADERS,
  ...(extra.ETag ? { ETag: extra.ETag } : {}),
  ...(extra["Cache-Control"] ? { "Cache-Control": extra["Cache-Control"] } : {}),
});

/** Send media bytes typed by the path's extension; `extra` = { ETag?, "Cache-Control"? }. */
export function sendBytes(res, method, rel, buf, extra = {}) {
  const type = MEDIA_EXT[extname(rel).slice(1).toLowerCase()].mediaType;
  const headers = { "Content-Type": type, "Content-Length": buf.length, ...withSecurity(extra) };
  if (type === "image/svg+xml") headers["Content-Security-Policy"] = SVG_CSP;
  res.writeHead(200, headers);
  if (method === "HEAD") res.end();
  else res.end(buf);
}

/** True when the request's If-None-Match names `etag` (a quoted tag; weak tags and * match). */
export function etagMatches(req, etag) {
  const raw = req?.headers?.["if-none-match"];
  if (typeof raw !== "string" || !raw) return false;
  return raw
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}

export function notModified(res, extra) {
  res.writeHead(304, withSecurity(extra));
  res.end();
}
