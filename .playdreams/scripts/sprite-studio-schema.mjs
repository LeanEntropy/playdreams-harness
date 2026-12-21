// The document shapes and the ONLY list of fields a PATCH may name. A whole nested object
// from the browser is refused: `identity`, `render`, `registration` and `generation` are
// never accepted wholesale, because a merged object is how a validated field gets bypassed.
import { assertId, StoreError } from "./sprite-studio-ids.mjs";

export const KINDS = ["character", "effect", "prop"];
export const MATTE_MODES = ["soft", "hard"];
export const COMPONENT_POLICIES = ["temporal", "largest", "all"];
export const ANCHOR_TYPES = ["foot", "center"];

export const SPRITE_SET_VERSION = 3;

/**
 * Version 2 is REFUSED, not converted. There is no data to migrate — the store is gitignored and
 * nothing has shipped that could have created one — so a converter would be untested code
 * guarding a case that cannot occur. Saying so out loud beats silently reading the wrong shape.
 */
export function assertSpriteSetVersion(doc, id) {
  if (doc?.version !== SPRITE_SET_VERSION)
    throw new StoreError(
      "BAD_FIELD",
      `sprite set "${id}" is version ${doc?.version}; this build reads version ${SPRITE_SET_VERSION}. Delete the store directory and start again.`,
    );
  return doc;
}

const bad = (m) => {
  throw new StoreError("BAD_FIELD", m);
};

// Prototype-pollution guard: a dotted path segment naming `__proto__`, `constructor` or
// `prototype` must never reach a property read/write, even though PATCHABLE's own keys can
// never contain one (defense-in-depth for getPath/setPath as standalone, reusable utilities).
const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function newSpriteSet({ id, displayName, kind, now }) {
  assertId(id, "characterId");
  if (!KINDS.includes(kind)) bad(`kind must be one of ${KINDS.join(" | ")} — got ${kind}`);
  if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 120)
    bad("displayName must be a non-empty string of at most 120 characters");
  return {
    version: SPRITE_SET_VERSION,
    rev: 1,
    id,
    displayName,
    kind,
    createdAt: now,
    updatedAt: now,
    // A reference is a BINDING and nothing else: it names an image id in the store-level
    // collection. `refCounter` is GONE — the counter left the sprite set entirely when ids
    // became store-owned, which is strictly stronger than Invariant 2's "store-only, excluded
    // from the PATCH allowlist". Two subjects can no longer both hold an r-001.
    identity: { referenceImageId: null, references: [], descriptor: "", styleNotes: "" },
    render: {
      chromaKey: "#FF00FF",
      matte: {
        mode: "soft",
        distanceInner: 0.1,
        distanceOuter: 0.26,
        despill: true,
        componentPolicy: "temporal",
        minComponentPx: 24,
        minPersistenceFrames: 3,
      },
      autocrop: true,
      maxDim: 260,
      palette: { refKind: "reference", refImageId: null, colors: 24 },
    },
    canvas: {
      width: null,
      height: null,
      anchorType: kind === "effect" ? "center" : "foot",
      anchorX: null,
      anchorY: null,
      pixelScaleBasis: "body-height",
      bodyHeightPx: null,
      recipeVersion: 1,
    },
    registration: {
      anchorAction: null,
      anchorTake: null,
      anchorRefImageId: null,
      measurement: null,
    },
    actions: [],
    totals: { generations: 0, imageGenerations: 0, chargedUsd: 0, reservedUsd: 0, unknownUsd: 0 },
  };
}

export const newLibrary = () => ({ version: 1, rev: 0, entries: [] });

// Derived, never authoritative: every field here is recomputed from the sprite set.
export function libraryEntry(s) {
  return {
    id: s.id,
    displayName: s.displayName,
    kind: s.kind,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    referenceCount: s.identity.references.length,
    actionCount: s.actions.length,
    exportableCount: 0, // computed by stageOf() once actions exist (plan 2)
    spendUsd: s.totals.chargedUsd + s.totals.reservedUsd + s.totals.unknownUsd,
    // The thumbnail names an image id: an image's identity does not change because a subject
    // points at it.
    thumbRef:
      s.identity.referenceImageId == null
        ? null
        : { kind: "image", imageId: s.identity.referenceImageId },
  };
}

export const str = (max) => (v) => {
  if (typeof v !== "string" || v.length > max)
    bad(`expected a string of at most ${max} characters`);
  return v;
};
// Patch-time must agree with create-time: newSpriteSet requires displayName.trim() to be
// truthy, so a field that cannot be CREATED empty must not be PATCHABLE to empty either.
export const nonEmptyStr = (max) => (v) => {
  if (typeof v !== "string" || !v.trim() || v.length > max)
    bad(`expected a non-empty string of at most ${max} characters`);
  return v;
};
const int = (min, max) => (v) => {
  if (!Number.isInteger(v) || v < min || v > max) bad(`expected an integer in [${min}, ${max}]`);
  return v;
};
const unit = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1)
    bad("expected a number in [0, 1]");
  return v;
};
const bool = (v) => {
  if (typeof v !== "boolean") bad("expected a boolean");
  return v;
};
const oneOf = (list) => (v) => {
  if (!list.includes(v)) bad(`expected one of ${list.join(" | ")}`);
  return v;
};

// `identity.referenceImageId` is deliberately absent: the primary moves through
// POST /character/:id/reference/primary, which also computes the invalidation set.
export const PATCHABLE = new Map([
  ["displayName", nonEmptyStr(120)],
  ["identity.descriptor", str(2000)],
  ["identity.styleNotes", str(2000)],
  ["render.maxDim", int(16, 4096)],
  ["render.autocrop", bool],
  ["render.matte.mode", oneOf(MATTE_MODES)],
  ["render.matte.distanceInner", unit],
  ["render.matte.distanceOuter", unit],
  ["render.matte.despill", bool],
  ["render.matte.componentPolicy", oneOf(COMPONENT_POLICIES)],
  ["render.matte.minComponentPx", int(0, 100000)],
  ["render.matte.minPersistenceFrames", int(1, 1000)],
  ["render.palette.colors", int(2, 256)],
  ["canvas.width", int(4, 8192)],
  ["canvas.height", int(4, 8192)],
  ["canvas.anchorType", oneOf(ANCHOR_TYPES)],
  ["canvas.anchorX", int(0, 8192)],
  ["canvas.anchorY", int(0, 8192)],
  ["registration.anchorAction", str(64)],
]);

export function getPath(doc, dotted) {
  return dotted.split(".").reduce((o, k) => {
    if (UNSAFE_SEGMENTS.has(k)) return undefined;
    return o == null ? o : o[k];
  }, doc);
}

export function setPath(doc, dotted, value) {
  const keys = dotted.split(".");
  if (keys.some((k) => UNSAFE_SEGMENTS.has(k))) bad(`path "${dotted}" is not settable`);
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], doc);
  target[last] = value;
}

export function applyScalarPatch(doc, patch) {
  if (patch == null || typeof patch !== "object" || Array.isArray(patch))
    bad("patch must be an object");
  const changed = [];
  for (const [key, raw] of Object.entries(patch)) {
    const validate = PATCHABLE.get(key);
    if (!validate) bad(`field "${key}" is not patchable`);
    setPath(doc, key, validate(raw));
    changed.push(key);
  }
  return { doc, changed };
}
