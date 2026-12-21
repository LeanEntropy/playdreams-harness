// The wire mechanics shared by every Sprite Studio route: the code -> status table, the JSON
// writer that always carries the security headers, a BOUNDED body reader, the If-Match parser,
// and the scrubber that keeps a rejection from carrying a filesystem path or the session token.
//
// WHY A SEPARATE BODY READER. `readBody()` in companion-serve.mjs is shared by every other
// companion route and is deliberately left alone: it is not this surface's to re-tune, and this
// one has to reject over-cap bodies in a way the store's error contract understands.
//
// TWO THINGS THIS FILE GETS RIGHT THAT ARE EASY TO GET WRONG:
//   1. The cap is counted in BYTES. Accumulating into a string and testing `.length` counts
//      UTF-16 code units, so a body of astral characters is up to 4x the cap before it trips.
//   2. An over-cap body STOPS BEING READ; it does not destroy the request. Destroying a real
//      IncomingMessage tears down the socket, so the 413 this module then writes would never
//      reach the client — the same trap sprite-studio-upload-receive.mjs documents.

import { resolve } from "node:path";
import { SECURITY_HEADERS } from "./sprite-studio-auth.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

export const BODY_LIMIT = 256 * 1024;

const STATUS = {
  BAD_ID: 400,
  BAD_FIELD: 400,
  BAD_IMAGE: 400,
  BAD_UPLOAD_PATH: 400,
  UNPRICED_MODEL: 400,
  USAGE: 400,
  // "Open from gallery": a pick outside the repo stores, a sheet with no recorded grid, an end
  // frame for a model that takes a start frame only.
  BAD_PATH: 400,
  NEEDS_GRID: 400,
  END_FRAME_UNSUPPORTED: 400,
  BUDGET_EXCEEDED: 402,
  BAD_TOKEN: 403,
  BAD_ORIGIN: 403,
  BAD_HOST: 403,
  PATH_ESCAPE: 403,
  NOT_FOUND: 404,
  ID_TAKEN: 409,
  REVISION_CONFLICT: 409,
  ALREADY_TERMINAL: 409,
  // A key that already names a DIFFERENT submission. 409 rather than 422: the body is perfectly
  // processable, it is the pairing that conflicts with state that already exists.
  IDEMPOTENCY_MISMATCH: 409,
  STALE_DEPENDENCY: 409,
  NO_GAME_PROJECT: 409,
  MATTE_UNREVIEWED: 409,
  REFERENCE_LIMIT: 409,
  // An image-to-video generate for a subject with no primary reference to start from.
  NO_REFERENCE: 409,
  // A take whose kept raw frames are gone cannot be re-cleaned — the take exists, its state does
  // not permit the operation. Distinct from NOT_FOUND (a take the action never had).
  NO_RAW_FRAMES: 409,
  // A take with no readable record cannot be re-cleaned from — a broken take, surfaced distinctly
  // rather than proceeding on defaults.
  NO_TAKE_RECORD: 409,
  LENGTH_REQUIRED: 411,
  UPLOAD_TOO_LARGE: 413,
  IMAGE_TOO_LARGE: 413,
  BAD_CONTENT_TYPE: 415,
  BAD_MAGIC: 415,
  RATE_LIMITED: 429,
  // Nothing is configured to ask. Distinct from a provider that answered and refused, which is
  // never a 5xx at all on the money surface — see sprite-studio-api-images.mjs.
  NO_BACKEND: 503,
  LOCK_BUSY: 503,
  LOCK_UNVERIFIABLE: 500,
  // A stored derived artifact (the neutral sheet meta/PNG) exists but is unreadable or structurally
  // invalid — server-side data corruption, not a client fault.
  BAD_SHEET: 500,
  // A stored sheet declares a format/version this build does not read — fails closed, not coerced.
  // A server-data fault (the stored file is from a newer or unknown writer), so it is a 5xx too.
  UNSUPPORTED_SHEET_VERSION: 500,
  // A kept raw frame that lists on disk but cannot be READ (missing, permissions) — an I/O fault,
  // distinct from BAD_RAW (readable bytes that will not decode).
  RAW_READ_FAILED: 500,
  // Kept raw frames that list on disk but will not decode — corrupted stored pixels, a server
  // fault, distinct from a missing raw set (NO_RAW_FRAMES) or a bad key colour (BAD_FIELD).
  BAD_RAW: 500,
  // The re-clean decoded the raw frames but could not WRITE the new clean set (encode, copy or the
  // atomic swap failed) — a server fault, and NOT raw corruption (BAD_RAW).
  CLEAN_WRITE_FAILED: 500,
  // A stored take record exists but is unreadable/unparseable — server-side corruption.
  BAD_TAKE_RECORD: 500,
};

export const statusForCode = (code) => STATUS[code] ?? 500;

// Codes whose message is CONSTRUCTED from a path by the module that throws them. PATH_ESCAPE's
// message is `${abs} resolves outside ${rootReal}` — two absolute paths — so no amount of
// substring scrubbing makes it safe; it gets a fixed sentence instead.
const UNSAFE_CODES = new Set(["PATH_ESCAPE"]);
const GENERIC = "the request was refused";

// A whitespace/quote-delimited run that contains a path separator — the only thing in a message
// that can BE a path. Everything else is left alone by construction.
const PATH_TOKENS = /[^\s"'(),]*[\\/][^\s"'(),]*/g;
// The names the store gives its own contents (sprite-studio-paths.mjs). A RELATIVE path naming
// one of them is a store path, which is what makes `characters\goblin.json` and `tmp\abc.part`
// decidable without a rule broad enough to eat `application/json`.
const STORE_NAMES = new Set([
  "tmp",
  "ledger",
  "idem",
  "references",
  "requests",
  "actions",
  "characters",
  "library.json",
  "sprite-set.json",
  "session-token",
  "store.lock",
  "ledger.lock",
  "events.jsonl",
]);
const STORE_EXTS = [".json", ".jsonl", ".png", ".part", ".lock"];

const bothSpellings = (s) => [s, s.replace(/\//g, "\\"), s.replace(/\\/g, "/")];

/** Is this separator-carrying token a filesystem path rather than a media type or a URL? */
function looksLikePath(token) {
  if (/^[A-Za-z]:[\\/]/.test(token)) return true; // C:\store\tmp\a.part
  const segs = token.split(/[\\/]/);
  if (token.startsWith("/") && segs.filter(Boolean).length >= 2) return true; // /var/lib/x/y
  if (segs.includes("..") || segs.includes(".")) return true; // any traversal
  if (segs.some((s) => STORE_NAMES.has(s))) return true; // a store-relative path
  return STORE_EXTS.some((e) => segs[segs.length - 1].endsWith(e)); // .../goblin.json
}

/**
 * The message a rejection may carry to the wire.
 *
 * The store's own messages are mostly good HTTP errors — they name a field, a limit or a
 * revision. A few name a path (PATH_ESCAPE by construction, an ENOENT that slipped through by
 * accident, `cannot read JSON at ${path}` from sprite-studio-fs.mjs), and a route must never
 * hand the caller a filesystem layout or its own secret.
 *
 * ABSOLUTE-ROOT INDEPENDENCE. `storeRoot()` is `join(repoRoot, STORE_REL)` with no `resolve()`,
 * so `ctx.root` may arrive relative and the exact-root rule alone would then miss both ways: it
 * cannot match an absolute message, and an absolute-path rule cannot match a relative one. The
 * guarantee has to hold for whatever root the caller passed, so the root is compared in its
 * resolved form as well, `STORE_REL` is scrubbed as a literal, and any separator-carrying token
 * that looks like a path at all is refused — relative or not.
 */
export function safeMessage(code, message, { root, token } = {}) {
  if (UNSAFE_CODES.has(code)) return "the request named a location outside the store";
  if (typeof message !== "string" || message.length === 0) return GENERIC;
  if (typeof token === "string" && token.length > 0 && message.includes(token)) return GENERIC;
  // Both separator spellings, and both the given and the resolved root: a message reaches this
  // point built by whichever module threw it, with whichever form it happened to hold.
  const roots = [STORE_REL];
  if (typeof root === "string" && root.length > 0) roots.push(root, resolve(root));
  for (const r of roots)
    for (const spelling of bothSpellings(r)) if (message.includes(spelling)) return GENERIC;
  for (const part of message.match(PATH_TOKENS) ?? []) if (looksLikePath(part)) return GENERIC;
  return message;
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS });
  res.end(body);
}

/**
 * Turn a thrown value into a response. A StoreError keeps its code and (scrubbed) message; an
 * unexpected error becomes a bare INTERNAL — `e.message` on a TypeError carries a module path
 * and an internal variable name, neither of which belongs on the wire.
 */
export function sendError(res, e, ctx = {}) {
  if (e instanceof StoreError) {
    // A WriteTargetError (art-write-root.mjs) carries its own status (409 EDIT_TARGET_REQUIRED).
    sendJson(res, e.status ?? statusForCode(e.code), {
      ok: false,
      code: e.code,
      error: safeMessage(e.code, e.message, ctx),
    });
    return;
  }
  sendJson(res, 500, { ok: false, code: "INTERNAL", error: "the request could not be completed" });
}

/** Its OWN bounded reader — see the header. Resolves the parsed body, `{}` for an empty one. */
export function readJsonBody(req, limit = BODY_LIMIT) {
  const tooLarge = () =>
    new StoreError("UPLOAD_TOO_LARGE", `the request body exceeds the cap of ${limit} bytes`);
  const declared = req?.headers?.["content-length"];
  // A declared over-cap length is refused before a single byte is read, so a large body never
  // costs the process anything it can be made to spend.
  if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > limit)
    return Promise.reject(tooLarge());

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const settle = (fn, value) => {
      if (done) return;
      done = true;
      req.off?.("data", onData);
      req.off?.("end", onEnd);
      req.off?.("error", onError);
      fn(value);
    };
    function onData(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        req.pause?.(); // stop reading; do NOT destroy — the route still owes a 413 on this socket
        settle(reject, tooLarge());
        return;
      }
      chunks.push(buf);
    }
    function onEnd() {
      if (size === 0) return settle(resolve, {});
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return settle(reject, new StoreError("BAD_FIELD", "the request body is not valid JSON"));
      }
      settle(resolve, parsed);
    }
    function onError() {
      settle(reject, new StoreError("BAD_FIELD", "the request body could not be read"));
    }
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

/** JSON has six types and five of them are not an object; four of those have a `.id` of
 *  undefined and one (an array) even has a `.length`. Refuse the shape, not just the value. */
export function requireObject(body, what = "request body") {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new StoreError("BAD_FIELD", `the ${what} must be a JSON object`);
  return body;
}

/** An unexpected field is a refusal, not something to ignore: a client sending `rev` or
 *  `identity` is working from a contract this route does not implement. */
export function onlyFields(body, allowed) {
  for (const key of Object.keys(body))
    if (!allowed.includes(key)) throw new StoreError("BAD_FIELD", `unexpected field "${key}"`);
  return body;
}

export function requireString(body, key, { max = 120, optional = false } = {}) {
  const v = body[key];
  if (v === undefined && optional) return undefined;
  if (typeof v !== "string" || v.trim() === "" || v.length > max)
    throw new StoreError(
      "BAD_FIELD",
      `${key} must be a non-empty string of at most ${max} characters`,
    );
  return v;
}

export function requireEnum(body, key, allowed) {
  const v = body[key];
  if (typeof v !== "string" || !allowed.includes(v))
    throw new StoreError("BAD_FIELD", `${key} must be one of ${allowed.join(" | ")}`);
  return v;
}

export function requirePositiveInt(body, key) {
  const v = body[key];
  if (!Number.isSafeInteger(v) || v < 1)
    throw new StoreError("BAD_FIELD", `${key} must be a positive integer`);
  return v;
}

/**
 * The revision an If-Match names, or undefined when the header is absent.
 *
 * `Number(header)` alone turns every unparseable value into NaN, and NaN != null, so a garbage
 * header would reach the store as a revision that can never match — a 409 that tells the client
 * to reload when the real fault is its own header. A malformed precondition is a 400.
 */
export function parseIfMatch(headers) {
  const raw = headers?.["if-match"];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string")
    throw new StoreError("BAD_FIELD", "If-Match must arrive exactly once, as a single value");
  const value = raw
    .trim()
    .replace(/^W\//i, "")
    .replace(/^"(.*)"$/, "$1");
  if (!/^\d+$/.test(value))
    throw new StoreError("BAD_FIELD", "If-Match must be a revision number, optionally quoted");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new StoreError("BAD_FIELD", "If-Match must be a positive revision number");
  return n;
}
