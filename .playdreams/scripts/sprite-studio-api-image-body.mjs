// The wire contract for the two bodies that can spend money, kept apart from the router so the
// router stays routing. Every field is validated HERE as well as wherever it lands, because a
// field only the store checks is unchecked the moment anything else calls the store, and a
// refusal only the store can produce is one the boundary cannot shape (Task 23's rule; the same
// one applies to the money surface, where the cost of a pass-through is a spend).
//
// The vocabularies are DERIVED, never retyped: sizes, qualities, model ids and backend ids all
// come from sprite-studio-backends.mjs, which itself derives them from the generator's own
// registries. Adding a model in one place makes it postable here with no second edit.

import { createHash } from "node:crypto";
import { refuseLocal } from "./image-backend-choice.mjs";
import { canonicalModelId, retiredReason } from "./image-model-profiles.mjs";
import { ASSET_TYPES } from "./prompt-recipes.mjs";
import { onlyFields, requireObject, requireString } from "./sprite-studio-api-http.mjs";
import {
  DEFAULT_BACKEND,
  DEFAULT_MODEL,
  IMAGE_MODELS,
  modelEntry,
  SIZES,
} from "./sprite-studio-backends.mjs";
import { ID_RE, isImageId, StoreError } from "./sprite-studio-ids.mjs";

// A generate request reserves its WORST CASE for the whole batch, in one transaction, before any
// item runs. Unbounded, a single request could therefore claim the entire cap. (It does NOT hold
// the ledger lock across the provider calls — reserve() releases it before the first one — so the
// bound is about the cap, not about contention.) Eight is a reference grid; anything larger is a
// second request, which is also a second chance for the cap to speak.
export const MAX_COUNT = 8;
export const MAX_PROMPT = 4000;
export const MAX_LABEL = 120;
export const BACKGROUNDS = ["transparent", "opaque"];
// The same shape sprite-studio-paths.idemFile enforces before the key becomes a filename. Stated
// here too so the refusal is a sentence about the header rather than about a path.
const IDEM_RE = /^[A-Za-z0-9_-]{1,128}$/;

const bad = (msg) => {
  throw new StoreError("BAD_FIELD", msg);
};

function optionalEnum(body, key, allowed, fallback, { of } = {}) {
  const v = body[key];
  if (v === undefined) return fallback;
  if (typeof v !== "string" || !allowed.includes(v))
    bad(`${key} must be one of ${allowed.join(" | ")}${of ? ` for ${of}` : ""}`);
  return v;
}

/**
 * A count/seed/rev is an INTEGER, not something Number() can be talked into producing.
 *
 * `allowNull` is not decoration. `seed` has a meaningful "none", so null is its absent; `count`
 * does not, and JSON.stringify turns NaN and Infinity into null — so accepting null for count
 * would silently read a nonsense count as a batch of one.
 */
function optionalInt(body, key, { min, max, fallback, allowNull = true }) {
  const v = body[key];
  if (v === undefined || (v === null && allowNull)) return fallback;
  if (!Number.isSafeInteger(v) || v < min || v > max)
    bad(`${key} must be an integer between ${min} and ${max}`);
  return v;
}

/**
 * `fromImageId` names the stored collection image a chained ("turnaround") generation conditions
 * on — the same address the upload and primary-repoint routes now speak. It is OPTIONAL: absent is
 * an unchained generate. A present value must be a canonical `i-NNN` id, refused here as well as by
 * the store, because a near-miss id that reached planFor would be built into a filename. isImageId
 * is total on unknown input, so anything malformed is a BAD_ID before a byte is spent.
 */
function parseFromImageId(body) {
  const v = body.fromImageId;
  if (v === undefined || v === null) return null;
  if (!isImageId(v))
    throw new StoreError("BAD_ID", 'fromImageId must be a canonical image id such as "i-012"');
  return v;
}

/** The character id, refused here as well as by assertId inside the store. */
export function requireCharacterId(value, what = "characterId") {
  if (typeof value !== "string" || !ID_RE.test(value))
    throw new StoreError("BAD_ID", `${what} must match ${ID_RE.source}`);
  return value;
}

/**
 * `subject` (a slug grouping the image) replaces the required `characterId`. `characterId` stays
 * an accepted alias and is the only field that BINDS the image to a stored character (whose
 * descriptor the store then reads); a subject alone binds nothing. A present key is validated even
 * when null, so a malformed alias is a BAD_ID, never a silent unbound generate.
 */
function parseSubject(body) {
  const characterId = body.characterId === undefined ? null : requireCharacterId(body.characterId);
  if (body.subject === undefined && characterId == null)
    throw new StoreError("BAD_ID", "a subject (or its alias characterId) is required");
  const subject =
    body.subject === undefined ? characterId : requireCharacterId(body.subject, "subject");
  return { subject, characterId };
}

export function requireIdempotencyKey(headers) {
  const raw = headers?.["idempotency-key"];
  // An array means the header arrived twice; there is no "the" key in that case.
  if (typeof raw !== "string" || !IDEM_RE.test(raw))
    throw new StoreError(
      "BAD_FIELD",
      `an Idempotency-Key header matching ${IDEM_RE.source} is required: a replayed submission spends money`,
    );
  return raw;
}

/**
 * A model belongs to exactly one backend. estimateBatchUsd would refuse a mismatched pair as
 * UNPRICED_MODEL, which reads to a client as "we have no price" when the truth is "that model is
 * not on that backend" — so the pairing is checked here, where the vocabulary is known.
 *
 * THE DEFAULT IS THE ADVERTISED DEFAULT, not whichever entry the registry happens to list first.
 * `GET /images/backends` tells the client `defaultModel`, and a client that omits `model` is
 * buying exactly that; deriving the applied default from `forBackend[0]` made the two agree by
 * coincidence and would have diverged silently the next time the registry was reordered.
 * Returns the ENTRY, not the id, because the model's own quality vocabulary hangs off it.
 */
function resolveModel(backend, body) {
  const forBackend = IMAGE_MODELS.filter((m) => m.backend === backend);
  const v = body.model;
  if (v === undefined)
    return (
      forBackend.find((m) => m.id === DEFAULT_MODEL) ??
      forBackend[0] ??
      bad(`no model is available for ${backend}`)
    );
  const id = typeof v === "string" ? canonicalModelId(v) : undefined;
  const retired = backend === "runcomfy" ? null : retiredReason(id); // RunComfy still has gpt-image-2
  if (retired) bad(retired);
  const entry = id ? forBackend.find((m) => m.id === id) : undefined;
  if (!entry)
    bad(`model must be one of ${forBackend.map((m) => m.id).join(" | ")} for backend ${backend}`);
  return entry;
}

const BACKEND_IDS = [...new Set(IMAGE_MODELS.map((m) => m.backend))];

/**
 * The shared half of both bodies: what to ask for and what it costs.
 *
 * Quality is judged against the CHOSEN MODEL's declared tiers, not the union across every model.
 * `xhigh` and `max` are real tiers of the 2.5 family and sit in the union, but `gpt-image-2` on
 * RunComfy declares neither — left to the union, such a request refuses downstream as UNPRICED_MODEL,
 * which says "we have no price" when the truth is "that model has no such tier". Same complaint
 * that justified checking the backend/model pairing, so it gets the same treatment.
 */
function parseRequestShape(body, { withCount = true } = {}) {
  refuseLocal(body);
  const backend = optionalEnum(body, "backend", BACKEND_IDS, DEFAULT_BACKEND);
  const model = resolveModel(backend, body);
  const tiers = model.qualities?.length ? model.qualities : ["auto"];
  return {
    backend,
    model: model.id,
    // Per model (its profile's size list): Nano Banana 2 Lite, for one, is square only.
    size: optionalEnum(body, "size", model.sizes ?? SIZES, (model.sizes ?? SIZES)[0], {
      of: model.id,
    }),
    quality: optionalEnum(body, "quality", tiers, tiers.includes("high") ? "high" : tiers[0], {
      of: model.id,
    }),
    count: withCount
      ? optionalInt(body, "count", { min: 1, max: MAX_COUNT, fallback: 1, allowNull: false })
      : 1,
  };
}

export function parseEstimateBody(raw) {
  const body = requireObject(raw);
  onlyFields(body, ["backend", "model", "size", "quality", "count"]);
  return parseRequestShape(body);
}

export function parseGenerateBody(raw) {
  const body = requireObject(raw);
  onlyFields(body, [
    "subject",
    "characterId",
    "prompt",
    "label",
    "backend",
    "model",
    "size",
    "quality",
    "background",
    "assetType",
    "seed",
    "count",
    "fromImageId",
  ]);
  return {
    ...parseSubject(body),
    // The prompt is stored verbatim in the job record and composed into the provider call, so
    // its cap is this layer's: nothing below it bounds a string that arrives over the wire.
    prompt: requireString(body, "prompt", { max: MAX_PROMPT }),
    label: body.label === undefined ? "" : requireString(body, "label", { max: MAX_LABEL }),
    background: optionalEnum(body, "background", BACKGROUNDS, "transparent"),
    assetType: optionalEnum(body, "assetType", ASSET_TYPES, undefined),
    seed: optionalInt(body, "seed", { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: null }),
    ...withRefs(parseFromImageId(body), parseRequestShape(body)),
  };
}

// The studio's only ref today is the `fromImageId` source. An edit model that requires a ref is
// refused here, before a reservation, rather than failing inside the run after money is held.
function withRefs(fromImageId, shape) {
  if (fromImageId == null && modelEntry(shape.backend, shape.model)?.refsRequired)
    bad(`${shape.model} is an edit model and needs a fromImageId to edit`);
  return { fromImageId, ...shape };
}

/**
 * The fingerprint of one submission, for the idempotency record.
 *
 * Taken over the PARSED request rather than over the raw body text, and that is the whole design:
 * key order and an omitted field that defaults to the value another body states are both the SAME
 * purchase, and a digest over raw JSON would refuse both. What it covers is every field that
 * changes what is bought or what it costs — which is all of them, since `parseGenerateBody`
 * returns exactly the request and nothing else.
 */
export function requestDigest(parsed) {
  const canonical = Object.keys(parsed)
    .sort()
    .map((k) => [k, parsed[k] ?? null]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
