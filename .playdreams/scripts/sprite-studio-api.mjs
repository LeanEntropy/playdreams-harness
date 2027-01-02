// HTTP shape only, for the library / character / reference routes: parse, authorize, call a
// module, serialize. No domain logic lives here. It calls the module functions IN-PROCESS rather
// than shelling out to the CLIs — a Windows spawn costs ~420-500ms and the CLIs and the API are
// two views over the same functions anyway.
//
// EVERY route in this file passes through checkRequest. There is exactly one intended exemption
// in this whole system — the shell's bootstrap GET, which lives in the dispatcher, not here — so
// nothing below is reachable without the gate having run and returned ok.
//
// THE BOUNDARY VALIDATES TOO. The store is the single mutation authority and validates
// everything again; that is not a reason for this layer to pass a body through. A field that
// only the store checks is a field that is unchecked the moment anything else calls the store,
// and a rejection that only the store can produce is one the boundary cannot shape. `preset` is
// the named case (it is validated here against the sprite set's own kind AND in addAction), but
// the same rule covers the body shape, the id, the label and the If-Match precondition.
import { GALLERY_PATHS } from "./art-gallery-api.mjs";
import { serveProjectRoute } from "./project-tabs-http.mjs";
import { ACTION_KINDS, addAction, PRESETS } from "./sprite-studio-actions.mjs";
import {
  onlyFields,
  parseIfMatch,
  readJsonBody,
  requireEnum,
  requireObject,
  requireString,
  safeMessage,
  sendError,
  sendJson,
} from "./sprite-studio-api-http.mjs";
import { checkRequest } from "./sprite-studio-auth.mjs";
import { ID_RE, isImageId, StoreError } from "./sprite-studio-ids.mjs";
import { stageOf } from "./sprite-studio-recipes.mjs";
import { listBindings, setPrimaryReference } from "./sprite-studio-references.mjs";
import { applyScalarPatch, KINDS } from "./sprite-studio-schema.mjs";
import {
  createCharacter,
  mutateCharacter,
  readCharacter,
  readLibrary,
} from "./sprite-studio-store-core.mjs";
import { promoteUpload, rateLimiter, receiveUpload } from "./sprite-studio-upload.mjs";

export { readJsonBody, safeMessage, sendJson, statusForCode } from "./sprite-studio-api-http.mjs";

export const API_PREFIX = "/api/art-studio/";
// Task 24's surface. Matched BEFORE the gate runs: that router owns its own checkRequest call,
// and answering here would be this module quietly serving a route it does not implement.
//
// EXPORTED so sprite-studio-api-images.mjs decides what it owns from this exact expression
// rather than a second copy of it. The two routers partition the prefix between them; two
// hand-kept regexes would eventually disagree, and a path both claim is served by whichever
// the dispatcher happens to try first.
export const IMAGE_PATHS = /^(images$|images\/|cost$)/;
const MAX_LABEL = 120;

const DEFAULTS = {
  addAction,
  createCharacter,
  listBindings,
  mutateCharacter,
  promoteUpload,
  readCharacter,
  readLibrary,
  receiveUpload,
  setPrimaryReference,
};

// ONE limiter for the process, created on first use. A fresh `rateLimiter()` per request has an
// empty window every time, so the hourly cap would be a control that exists and never fires.
let sharedLimiter = null;
export function defaultLimiter() {
  if (!sharedLimiter) sharedLimiter = rateLimiter();
  return sharedLimiter;
}

const stagesOf = (doc) => (doc.actions ?? []).map((a) => ({ actionId: a.id, stage: stageOf(a) }));

/**
 * Route one request. Returns `true` when this module answered, `false` when the path is not
 * this module's — an image route (Task 24) or anything outside the prefix — in which case
 * NOTHING has been written to `res` and the dispatcher tries the next handler.
 *
 * `ctx = { root, port, token, repoRoot, cfg, limiter, now, deps }`. `deps` overrides the store
 * functions and exists so a test can pin a boundary check with the store stubbed permissive —
 * without it, every validation this layer performs is invisible to the suite, because the real
 * store would refuse the same input anyway.
 */
export async function handleApi(req, res, ctx) {
  // `sprite-studio-auth.mjs` guarantees no REQUEST shape throws; the ctx deserves the same, so
  // a null or absent one becomes an empty object and lands as 500 BAD_CONFIG out of the gate
  // rather than as a TypeError escaping past the caller's own error handling.
  const cfg = ctx ?? {};
  let url;
  try {
    url = new URL(req?.url ?? "", "http://127.0.0.1");
  } catch {
    return false;
  }
  // Routing reads the RAW path, never url.pathname. `new URL()` resolves dot-segments, and it
  // decodes `%2e%2e` first — so `/character/%2e%2e/library` arrives at url.pathname as
  // `/api/art-studio/library` and would be served as GET /library. An encoded dot-segment
  // that climbs the route tree is the same class of hole as an encoded separator: it makes the
  // path an ACL (or a reader) sees differ from the path that runs.
  const rawPath = (req?.url ?? "").split("#")[0].split("?")[0];
  if (!rawPath.startsWith(API_PREFIX)) return false;
  const rest = rawPath.slice(API_PREFIX.length);
  // Deferral is the one place the parsed form still matters. Handing Task 24 a path whose raw
  // and parsed forms disagree would move the hole one module along instead of closing it, so a
  // rewritten path is never deferred — it falls through to this module's own 404. Nothing else
  // needs a separate check, and the reason is decidable rather than empirical: every segment a
  // route can match is either one of this file's literals or an `ID_RE` id, and every character
  // in `ID_RE` (a-z, 0-9, -) is URL-UNRESERVED — so `new URL()` has nothing to encode, decode or
  // normalize in a path this router would serve, and `rawPath === url.pathname` is forced for
  // any served request. That is why the standalone "was it normalized" branch is absent rather
  // than forgotten. It holds ONLY while ID_RE stays inside the unreserved set: widening ids to
  // admit `.`, `%` or `~` reopens the hole, which is why a test pins the alphabet.
  if (rawPath === url.pathname && IMAGE_PATHS.test(rest)) return false;
  // The gallery router (art-gallery-api.mjs) owns these and gates them itself; it is dispatched
  // ahead of this module, so a gallery path reaching here is declined rather than 404ed.
  if (GALLERY_PATHS.test(rest)) return false;

  // The upload route is the only one that takes raw image bytes, so it is the only one whose
  // allow-list widens. Everything else accepts application/json and nothing else, which is what
  // makes a cross-site form post unable to reach any handler in this file.
  const isUpload = /^character\/[^/]+\/reference$/.test(rest);
  const gate = checkRequest(req, {
    port: cfg.port,
    token: cfg.token,
    allowContentTypes: isUpload ? ["image/png", "image/jpeg"] : ["application/json"],
  });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, cfg),
    });
    return true;
  }

  try {
    // Segments are NEVER percent-decoded. A valid id matches ID_RE — lowercase letters, digits
    // and hyphens — so nothing legitimate needs an escape, and decoding would turn `%2F` into a
    // separator this router has already finished splitting on.
    const segs = rest.split("/");
    const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
    if (await serveProjectRoute(req, res, cfg, { method, rest, rawPath, url })) return true;
    const ifMatchRev = parseIfMatch(req.headers);
    const d = { ...DEFAULTS, ...(cfg.deps ?? {}) };
    const handled =
      (await libraryRoute(req, res, cfg, d, { method, segs })) ||
      (await characterRoute(req, res, cfg, d, { method, segs, url, ifMatchRev }));
    // The message does NOT echo the method or the path back. Reflecting request-controlled text
    // into a response body buys a line of debugging and costs the one thing a 404 should never
    // be: a place a caller can put content of its own choosing.
    if (!handled)
      sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "no route for that request" });
  } catch (e) {
    sendError(res, e, cfg);
  }
  return true;
}

// HEAD is a safe method the gate lets through, so a route that only matched GET answered 404 for
// a resource that exists — misleading to a cache or a health check. Node suppresses the body of a
// HEAD response itself, so mirroring GET is both correct and the whole implementation.
const reads = (method) => method === "GET" || method === "HEAD";

async function libraryRoute(req, res, ctx, d, { method, segs }) {
  if (segs.length !== 1 || segs[0] !== "library") return false;
  if (reads(method)) {
    sendJson(res, 200, { ok: true, ...d.readLibrary(ctx.root) });
    return true;
  }
  if (method !== "POST") return false;
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, ["id", "displayName", "kind"]);
  const entry = d.createCharacter(
    ctx.root,
    {
      id: requireString(body, "id", { max: 63 }),
      displayName: requireString(body, "displayName"),
      kind: requireEnum(body, "kind", KINDS),
    },
    { now: ctx.now },
  );
  sendJson(res, 200, { ok: true, entry });
  return true;
}

async function characterRoute(req, res, ctx, d, { method, segs, url, ifMatchRev }) {
  if (segs[0] !== "character" || !ID_RE.test(segs[1] ?? "")) return false;
  const id = segs[1];

  if (segs.length === 2 && reads(method)) {
    const doc = d.readCharacter(ctx.root, id);
    sendJson(res, 200, { ok: true, spriteSet: doc, stages: stagesOf(doc) });
    return true;
  }
  if (segs.length === 2 && method === "PATCH") {
    const patch = requireObject(await readJsonBody(req), "patch");
    const out = d.mutateCharacter(ctx.root, id, (draft) => applyScalarPatch(draft, patch).changed, {
      ifMatchRev,
      now: ctx.now,
    });
    sendJson(res, 200, { ok: true, rev: out.rev, changed: out.result, invalidated: [] });
    return true;
  }
  if (segs.length === 3 && segs[2] === "references" && reads(method)) {
    sendJson(res, 200, { ok: true, ...d.listBindings(ctx.root, id) });
    return true;
  }
  if (segs.length === 3 && segs[2] === "reference" && method === "POST")
    return uploadReference(req, res, ctx, d, { id, url, ifMatchRev });
  if (segs.length === 4 && segs[2] === "reference" && segs[3] === "primary" && method === "POST")
    return repointPrimary(req, res, ctx, d, { id, ifMatchRev });
  if (segs.length === 3 && segs[2] === "action" && method === "POST")
    return createAction(req, res, ctx, d, { id, ifMatchRev });
  return false;
}

async function uploadReference(req, res, ctx, d, { id, url, ifMatchRev }) {
  // The label is a query parameter, which the store stores VERBATIM and caps nowhere: without
  // this the wire could write an unbounded string into the sprite set on every upload.
  const label = url.searchParams.get("label") ?? "";
  if (label.length > MAX_LABEL)
    throw new StoreError("BAD_FIELD", `label must be at most ${MAX_LABEL} characters`);
  // Refuse an unknown character BEFORE a socket is drained or a staging file is created.
  d.readCharacter(ctx.root, id);
  // The limiter is spent inside receiveUpload — before the body is read — rather than here, so
  // a throttled caller cannot make the process write a file first.
  const { tmpPath } = await d.receiveUpload(req, {
    root: ctx.root,
    limiter: ctx.limiter ?? defaultLimiter(),
    characterId: id,
  });
  // The upload lands in the store-level collection and is bound to this subject (Task 37).
  // promoteUpload is `(root, opts)`: the character travels inside opts, and the answer names the
  // stored image rather than a per-character revision.
  const out = d.promoteUpload(ctx.root, {
    tmpPath,
    characterId: id,
    label,
    makePrimary: url.searchParams.get("primary") === "1",
    ifMatchRev,
    now: ctx.now,
  });
  sendJson(res, 200, {
    ok: true,
    imageId: out.imageId,
    width: out.image.w,
    height: out.image.h,
  });
  return true;
}

// The primary is repointed by IMAGE ID: the collection model addresses a subject's base reference
// by the stored image it names, not by a per-character revision (Task 37). The id is refused at
// the boundary before the store is asked — isImageId is total on unknown input, so a near-miss id
// can never reach setPrimaryReference and become a path.
async function repointPrimary(req, res, ctx, d, { id, ifMatchRev }) {
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, ["imageId"]);
  const imageId = body.imageId;
  if (!isImageId(imageId))
    throw new StoreError("BAD_ID", 'imageId must be a canonical image id such as "i-012"');
  const out = d.setPrimaryReference(ctx.root, id, { imageId, ifMatchRev, now: ctx.now });
  sendJson(res, 200, { ok: true, ...out });
  return true;
}

async function createAction(req, res, ctx, d, { id, ifMatchRev }) {
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, ["actionId", "label", "preset", "kind"]);
  const preset = requireString(body, "preset", { max: 64, optional: true });
  // Carry #1, defence in depth: addAction validates `preset` against the sprite set's kind and
  // is the authority. The boundary validates it too — against the same kind, read here — so that
  // a body reaching this route with a preset from another kind is refused by the layer that
  // owns the wire contract, not only by the layer that owns the file.
  if (preset !== undefined) {
    const kind = d.readCharacter(ctx.root, id).kind;
    const allowed = PRESETS[kind] ?? [];
    if (!allowed.includes(preset))
      throw new StoreError(
        "BAD_FIELD",
        `preset must be one of ${allowed.join(" | ")} for kind "${kind}"`,
      );
  }
  const out = d.addAction(ctx.root, id, {
    actionId: requireString(body, "actionId", { max: 63 }),
    label: requireString(body, "label"),
    preset,
    kind: requireEnum(body, "kind", ACTION_KINDS),
    ifMatchRev,
    now: ctx.now,
  });
  sendJson(res, 200, { ok: true, ...out });
  return true;
}
