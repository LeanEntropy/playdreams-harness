// The image record's shape. Separate from sprite-studio-schema.mjs because the sprite set and
// the image are different documents under different locks with different write paths — and
// because that file is already close to the binding 300-line cap.
//
// The validators are IMPORTED from sprite-studio-schema.mjs, never retyped. R29's lesson: a
// narrower local copy of a canonical vocabulary is right the day it is written and silently
// wrong the next time the canonical one moves.
import { assertImageId, assertSlug, StoreError } from "./sprite-studio-ids.mjs";
import {
  DISPLAY_NAME_MAX,
  IMAGES_SUBDIR,
  imageLeaf,
  sanitizeText,
} from "./sprite-studio-image-naming.mjs";
import { nonEmptyStr } from "./sprite-studio-schema.mjs";

export const IMAGE_TAG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_TAGS = 12;
// "derived": an output decoded from another stored image (a perception cutout, mask or normal map).
export const IMAGE_SOURCES = ["generated", "uploaded", "derived"];
// How a record entered the collection when that is more than its `source`: "registry-import" is a
// project file "Work on this" brought in from the Gallery, with the registry artId and path it
// came from in `provenance` (sprite-studio-image-resolve.mjs). Absent on every other record.
export const IMAGE_ORIGINS = ["registry-import"];
// RE-EXPORTED, not redeclared. The cap belongs to the naming module, which is what derives a
// displayName in the first place; a second `= 120` here is the R29 defect in miniature.
export { DISPLAY_NAME_MAX };

const bad = (m) => {
  throw new StoreError("BAD_FIELD", m);
};

/**
 * Validated, deduplicated and SORTED by the store, so tag equality and tag search are stable and
 * a client cannot make two logically identical tag sets compare unequal.
 *
 * The cap is counted on what ARRIVED, before deduplication: a body carrying thirteen tags is a
 * client working from a contract this store does not implement, whether or not they collapse.
 */
export function normalizeTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) bad("tags must be an array of strings");
  if (value.length > MAX_TAGS) bad(`at most ${MAX_TAGS} tags are allowed`);
  for (const t of value)
    if (typeof t !== "string" || !IMAGE_TAG_RE.test(t))
      bad(`each tag must match ${IMAGE_TAG_RE.source}`);
  return [...new Set(value)].sort();
}

/**
 * The exact shape every caller in this subsystem already produces —
 * `new Date().toISOString()` — with the milliseconds optional. An absent or malformed `now`
 * used to produce a record whose `createdAt`/`updatedAt` were `undefined`, which
 * `JSON.stringify` then DROPS: a record that is malformed on disk and looks healthy in memory.
 * Rejecting the call is strictly better than writing that.
 */
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Three checks, and all three are load-bearing:
 *
 *   1. SHAPE — the regex. Bounds the field before anything parses it.
 *   2. PARSEABILITY — `Date.parse`. The regex accepts month 13 and `0000-00-00`; those are NaN.
 *      Without this the round-trip below would call `toISOString()` on an Invalid Date and
 *      throw a RangeError instead of a StoreError, which no error-code boundary classifies.
 *   3. ROUND-TRIP — the date must survive re-serialisation unchanged. `Date.parse` ROLLS OVER
 *      a day that does not exist: `2026-02-30T10:00:00Z` parses happily as 2 March. A record
 *      timestamped on a date the calendar does not contain is a lie the store would keep.
 */
function assertIsoInstant(now) {
  if (typeof now !== "string" || !ISO_INSTANT_RE.test(now))
    bad(`now must be an ISO-8601 UTC instant — got ${JSON.stringify(now)}`);
  const t = Date.parse(now);
  if (Number.isNaN(t)) bad(`now is not a real instant — got ${JSON.stringify(now)}`);
  if (new Date(t).toISOString().slice(0, 19) !== now.slice(0, 19))
    bad(`now names a date that does not exist — got ${JSON.stringify(now)}`);
  return now;
}

/** A plain object, and not an array or null. `optional` allows the documented `null`. */
function assertObject(value, what, { optional = false } = {}) {
  if (optional && value === null) return value;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    bad(`${what} must be an object${optional ? " or null" : ""}`);
  return value;
}

/**
 * Blank means "no description" and falls back to the id; a NON-STRING is refused. Storing
 * `i-012` because a client sent `displayName: 42` would record a name nobody wrote, and it
 * would do it silently — the one failure mode a validator exists to prevent.
 *
 * The value is CALLER-SUPPLIED and Task 38 makes the field wire-patchable, so it goes through
 * `sanitizeText` — the same rule, from the same module, that `describeSource` applies to a
 * derived name. Closing only the derived path would leave a value that LOOKS sanitised because
 * its neighbour is, which is the defect class this task has now paid for twice. A name that is
 * nothing but unsafe characters says nothing, so it takes the same answer as blank: the id.
 */
function resolveDisplayName(displayName, imageId) {
  if (displayName === undefined || displayName === null) return imageId;
  if (typeof displayName !== "string") bad("displayName must be a string");
  const cleaned = sanitizeText(displayName);
  return cleaned === "" ? imageId : cleaned;
}

export function newImageRecord(opts) {
  const {
    imageId,
    slug,
    sha256,
    w,
    h,
    displayName,
    tags = [],
    source,
    generation = null,
    billing,
    operationId = null,
    jobId = null,
    alpha = null,
    origin = null,
    provenance = null,
    now,
  } = opts;
  assertImageId(imageId);
  if (origin !== null && !IMAGE_ORIGINS.includes(origin))
    bad(`origin must be one of ${IMAGE_ORIGINS.join(" | ")} or absent`);
  assertObject(provenance, "provenance", { optional: true });
  assertSlug(slug);
  if (!IMAGE_SOURCES.includes(source))
    bad(`source must be one of ${IMAGE_SOURCES.join(" | ")} — got ${JSON.stringify(source)}`);
  if (!Number.isInteger(w) || w < 1 || !Number.isInteger(h) || h < 1)
    bad("w and h must be positive integers");
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
    bad("sha256 must be a 64-character lowercase hex digest");
  assertIsoInstant(now);
  // billing ties the image to the ledger operation that paid for it; an unshaped one is spend
  // nobody can reconcile. generation is null for an upload and an object for a generation.
  // Their FIELDS belong to the tasks that write them — this refuses only what is unshaped.
  assertObject(billing, "billing");
  assertObject(generation, "generation", { optional: true });
  const named = resolveDisplayName(displayName, imageId);
  return {
    imageId,
    // Per-IMAGE rev, bumped by PATCH. A collection-wide rev would make every tag edit conflict
    // with every other image's edit, which is a worse contract than no contract at all.
    rev: 1,
    slug,
    file: `${IMAGES_SUBDIR}/${imageLeaf(imageId, slug)}`,
    sha256,
    w,
    h,
    displayName: nonEmptyStr(DISPLAY_NAME_MAX)(named),
    tags: normalizeTags(tags),
    source,
    createdAt: now,
    updatedAt: now,
    alpha,
    generation,
    billing,
    operationId,
    jobId,
    ...(origin ? { origin } : {}),
    ...(provenance ? { provenance } : {}),
    // Set true before a delete begins, so a crash mid-delete leaves a record that refuses new
    // bindings and refuses to be a chain source, rather than one that looks perfectly healthy.
    deleting: false,
  };
}
