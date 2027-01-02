// The ONLY code that maps a request to a file on disk. It exists because the Companion static
// handler serves any ordinary file below the repository root — its lexical traversal check does
// not deny `/.env`, `/.git/config` or this store — so Sprite Studio serves its own media and
// never delegates to it. A permissive fallback anywhere below would recreate exactly that hole,
// so every path out of this module is a refusal unless all four controls agree:
//
//   1. AUTHENTICATION. Media is private; `checkRequest` runs first and there is no exemption.
//      (The shell's bootstrap route needs one; media never does.)
//   2. PARSING. The URL never contributes a path segment. It contributes a validated id and a
//      decimal integer, and nothing else — a caller cannot express a path at all, encoded or not.
//   3. CONTAINMENT AFTER RESOLUTION. The built path is realpath'd and proven to sit under the
//      store root, because a symlink inside the root can still point outside it. Lexical
//      checking alone is not sufficient and is not what this relies on.
//   4. AN EXTENSION ALLOWLIST ON THE RESOLVED PATH. Only `.png`, `.mp4`, `.webm` are servable.
//
// The URL-parsing and per-kind path resolution (controls 2–4) live in sprite-studio-media-resolve.mjs
// and are re-exported below; this file is the HTTP handler that gates, refuses and serves. The split
// is behaviour-preserving.
//
// ACCEPTED LIMIT (narrow TOCTOU). When a revision is indexed but its file is absent from disk,
// `assertContained` resolves the nearest existing ancestor and re-attaches the missing tail, so
// the path handed to `readFile` still has one unresolved final component. A symlink created at
// exactly that name between the resolve and the read would be followed. Exploiting it needs local
// write access inside the gitignored store — i.e. an attacker who can already write where the
// bytes live — and Node exposes no portable `O_NOFOLLOW`, so this is accepted, not fixed.
//
// GRID THUMBNAILS. A PNG read may carry `?s=<px>` (1..MAX_PREVIEW_SIZE, plain decimal): the answer is a
// downscaled PNG (longest side = s) from the shared content-keyed preview cache (art-preview-cache:
// the store, key and box filter the Gallery's previews use, beside the 3D model thumbnails), with
// ETag "<key>" and 304 on a match. The query never contributes to the path; the four controls above
// have all passed before it is read. Every case the cache cannot serve — no studio home, a bad s, an
// image already within s, a PNG the codec rejects, a cache write that fails — answers the full image.
//
// Fail closed everywhere, and refuse without evidence: no rejection body carries a filesystem
// path, an id, or the token — only a static string. The status distinguishes "not authorised"
// from "not there", nothing finer.
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { etagMatches, notModified } from "./art-gallery-safe.mjs";
import { MAX_PREVIEW_SIZE, previewFor, previewKey } from "./art-preview-cache.mjs";
import { checkRequest, SECURITY_HEADERS } from "./sprite-studio-auth.mjs";
import { parseRange, readSlice } from "./sprite-studio-media-range.mjs";
import {
  clipUrl,
  frameUrl,
  MEDIA_PREFIX,
  MEDIA_TYPES,
  mediaSegments,
  mediaTypeFor,
  parseMediaUrl,
  resolveMedia,
  sheetUrl,
} from "./sprite-studio-media-resolve.mjs";

// The parsing/resolution surface stays importable from here, unchanged, for every existing caller.
export {
  clipUrl,
  frameUrl,
  MEDIA_PREFIX,
  MEDIA_TYPES,
  mediaSegments,
  mediaTypeFor,
  parseMediaUrl,
  resolveMedia,
  sheetUrl,
};

// Media is a read surface. Everything else — including an absent or unrecognised method — is
// refused before the resolver runs, so no write verb can ever reach a file lookup.
const READ_METHODS = new Set(["GET", "HEAD"]);

function refuse(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
  res.end(message);
}

export async function handleMedia(req, res, ctx) {
  // Authentication first: a non-holder should not learn from the status whether the method was
  // allowed or the file exists.
  const gate = checkRequest(req, { port: ctx?.port, token: ctx?.token });
  if (!gate.ok) {
    refuse(res, gate.status, gate.error);
    return;
  }
  const method = typeof req?.method === "string" ? req.method.toUpperCase() : "";
  if (!READ_METHODS.has(method)) {
    refuse(res, 405, "method not allowed");
    return;
  }
  const ref = parseMediaUrl(req.url);
  if (!ref) {
    refuse(res, 404, "not found");
    return;
  }
  let resolved;
  try {
    resolved = resolveMedia(ctx.root, ref);
  } catch {
    // Deliberately swallowed, not incidental. Every failure — absent, escaping, wrong type,
    // unreadable index — becomes the same 404 with the same body, because the distinction is real
    // but it is not the caller's to learn. The cost is that a genuine bug in a MEDIA_KINDS entry
    // (a TypeError, say) is indistinguishable from "not found" while developing one; if you are
    // adding a kind and it silently 404s, log the caught error in the resolver temporarily rather
    // than loosening what reaches the wire.
    refuse(res, 404, "not found");
    return;
  }
  // A clip is a video, and a <video> seeks: it is served with HTTP Range (206/416), streamed rather
  // than buffered whole. Every image kind is small and sent in one 200, exactly as before.
  if (resolved.contentType.startsWith("video/")) {
    await serveVideo(req, res, resolved, method);
    return;
  }
  let body;
  try {
    // The file can vanish between the resolve and the read; an escaping rejection here would
    // leave the request hanging with no response at all, so the read is inside the fail-closed
    // path too.
    body = await readFile(resolved.path);
  } catch {
    refuse(res, 404, "not found");
    return;
  }
  const size = resolved.contentType === "image/png" ? thumbSize(req.url) : null;
  if (size && typeof ctx.repoRoot === "string" && ctx.repoRoot) {
    const sha256 = createHash("sha256").update(body).digest("hex");
    const key = previewKey(sha256, [], size);
    const headers = { ETag: `"${key}"`, "Cache-Control": "no-cache" };
    if (etagMatches(req, headers.ETag)) return notModified(res, headers);
    const png = thumbnail(ctx.repoRoot, resolved.path, sha256, size);
    if (png) {
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(png.length),
        ...headers,
        ...SECURITY_HEADERS,
      });
      res.end(method === "HEAD" ? undefined : png);
      return;
    }
  }
  res.writeHead(200, {
    "Content-Type": resolved.contentType,
    "Content-Length": String(body.length),
    ...SECURITY_HEADERS,
  });
  res.end(method === "HEAD" ? undefined : body);
}

const THUMB_S = /^[1-9]\d{0,3}$/;
/** The `s` query of a media URL: an integer 1..MAX_PREVIEW_SIZE, or null (absent or malformed). */
function thumbSize(url) {
  const q = String(url ?? "")
    .split("#")[0]
    .split("?")[1];
  const s = q === undefined ? null : new URLSearchParams(q).get("s");
  return s !== null && THUMB_S.test(s) && Number(s) <= MAX_PREVIEW_SIZE ? Number(s) : null;
}

/** The cached thumbnail's bytes, or null for "serve the full image" (raw, changed, any failure). */
function thumbnail(home, path, sha256, size) {
  try {
    const out = previewFor(home, {
      root: dirname(path),
      rel: basename(path),
      sha256,
      deps: [],
      size,
    });
    return out.raw ? null : readFileSync(out.path);
  } catch {
    return null;
  }
}

// The clip kind's response: 206 for a satisfiable byte range, 416 for one past EOF, a streamed 200
// for a plain GET. The bytes are pulled a range (or a stream chunk) at a time, never the whole file
// into memory, so a large clip stays cheap. Faults stay distinct: a vanished file is a 404, an
// out-of-bounds range is a 416 — the two never collapse.
async function serveVideo(req, res, { path, contentType }, method) {
  let size;
  try {
    size = (await stat(path)).size;
  } catch {
    refuse(res, 404, "not found");
    return;
  }
  const range = parseRange(req.headers?.range, size);
  if (range?.unsatisfiable) {
    res.writeHead(416, {
      "Content-Type": contentType,
      "Content-Range": `bytes */${size}`,
      "Accept-Ranges": "bytes",
      ...SECURITY_HEADERS,
    });
    res.end();
    return;
  }
  if (range) {
    const { start, end } = range;
    const headers = {
      "Content-Type": contentType,
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      ...SECURITY_HEADERS,
    };
    if (method === "HEAD") {
      res.writeHead(206, headers);
      res.end();
      return;
    }
    let slice;
    try {
      slice = await readSlice(path, start, end);
    } catch {
      refuse(res, 404, "not found");
      return;
    }
    res.writeHead(206, headers);
    res.end(slice);
    return;
  }
  const headers = {
    "Content-Type": contentType,
    "Content-Length": String(size),
    "Accept-Ranges": "bytes",
    ...SECURITY_HEADERS,
  };
  if (method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  const stream = createReadStream(path);
  stream.on("error", () => res.end());
  stream.pipe(res);
}

// imageBytes is the in-process reader for edit chaining, re-exported here so this module's
// documented surface survives the move of the bytes to the collection. The handler does NOT use
// it because it needs the async API and an already-resolved path, not the store's record lookup —
// which resolveMedia has performed by then. It buys no streaming: `await readFile` buffers the
// whole file exactly as imageBytes would, so plan 2's `.mp4` kind should switch this to a
// stream (and add `Range`/`Accept-Ranges`, without which a `<video>` seek re-downloads or fails).
export { imageBytes } from "./sprite-studio-collection.mjs";
