// The dependency graph (spec 4.5). Every derived artifact stores an immutable recipe and its
// hash; usability is computed from those hashes at the moment of use. There is no status
// enum anywhere in this subsystem, because a stage machine expressed as one string is exactly
// what lets a stale sheet look approved.
import { createHash } from "node:crypto";
import { StoreError } from "./sprite-studio-ids.mjs";

// Numbers are the whole reason this exists: JSON.stringify(0.1 + 0.2) differs from a value
// read back off disk, and a locale can change a separator. Integers stay integers; every
// other finite number becomes a fixed 6-decimal STRING so the byte sequence is identical on
// Windows, Linux and macOS. NaN/Infinity have no stable byte form, so they are rejected
// rather than silently coerced into a misleading string.
function canon(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new StoreError("BAD_FIELD", `a recipe cannot contain ${value}`);
    return Number.isInteger(value) ? value : value.toFixed(6);
  }
  if (Array.isArray(value)) return value.map(canon);
  if (typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] === undefined) continue;
      out[k] = canon(value[k]);
    }
    return out;
  }
  throw new StoreError("BAD_FIELD", `a recipe cannot contain a ${typeof value}`);
}

export function canonicalJson(value) {
  return JSON.stringify(canon(value));
}

export function hashRecipe(recipe) {
  return createHash("sha256").update(canonicalJson(recipe)).digest("hex");
}

// --- the graph's nodes, in dependency order -----------------------------------------------

export function cleanRecipe({ clipSha, render, paletteRefSha }) {
  return {
    clipSha,
    chromaKey: render.chromaKey,
    matte: { ...render.matte },
    autocrop: render.autocrop,
    maxDim: render.maxDim,
    palette: { refSha: paletteRefSha ?? null, colors: render.palette.colors },
  };
}

export function anchorRecipe({ canvas, registration, anchorRefSha }) {
  return {
    canvas: {
      width: canvas.width,
      height: canvas.height,
      anchorType: canvas.anchorType,
      anchorX: canvas.anchorX,
      anchorY: canvas.anchorY,
      recipeVersion: canvas.recipeVersion,
    },
    anchorAction: registration.anchorAction,
    anchorTake: registration.anchorTake,
    anchorRefSha: anchorRefSha ?? null,
  };
}

// Producers for the three nodes below land in plan 2 (picker, canvas, pack) and plan 3
// (export). The RECIPE SHAPES are fixed here so the hashes those plans write are the hashes
// this module's stageOf() reads.
// `stride` and `events` join the recipe ONLY when non-default (canon drops the `undefined`), so an
// eventless, stride-1 selection hashes byte-identically to before this field pair existed — while a
// selection carrying either gets a new hash, which the existing dependency chain reads as the derived
// sheet gone stale (rebuild picks the new stride/events up). The clean/matte hashes are untouched.
// `durationsMs` follows the same rule: only a selection that carries per-position durations hashes
// them, so a selection made before durations existed keeps its hash.
export const selectionRecipe = ({
  cleanHash,
  selectedSourceFrames,
  pingpong,
  stride,
  events,
  durationsMs,
}) => {
  const recipe = { cleanHash, selectedSourceFrames, pingpong };
  if (Number.isInteger(stride) && stride !== 1) recipe.stride = stride;
  if (Array.isArray(events) && events.length) recipe.events = events;
  if (Array.isArray(durationsMs)) recipe.durationsMs = durationsMs;
  return recipe;
};

export const normalizedRecipe = ({
  selectionHash,
  canvasRecipe,
  anchorHash,
  registrationOverride,
  registrationFrame,
}) => ({ selectionHash, canvasRecipe, anchorHash, registrationOverride, registrationFrame });

export const sheetRecipe = ({ normalizedHash, maxColumns, padding, sheetEmitterVersion }) => ({
  normalizedHash,
  maxColumns,
  padding,
  sheetEmitterVersion,
});

export const exportRecipe = ({ sheetHashes, emitterVersion, engine, mode }) => ({
  sheetHashes,
  emitterVersion,
  engine,
  mode,
});

// --- computed stage -----------------------------------------------------------------------

const linked = (child, parentHash) => Boolean(child && child.dependsOn === parentHash);

// Spec 5.10: the review stage ends in one of exactly three recorded verdicts, and all three
// have a legitimate downstream (keyed-accepted/keyed-adjusted export normally; opaque exports
// with a warning). Anything else stored in matteReview.verdict — a rejection, a typo, an older
// vocabulary — is NOT one of those three, so it must cap the stage at "matte-reviewed" rather
// than let a merely-present review record wave through everything hashed beneath it.
//
// This is the ONE source of truth for the verdict vocabulary (doctrine #8 — a rule with a decidable
// answer lives in code once, not in two literals coupled by a comment). sprite-studio-matte.mjs's
// MATTE_VERDICTS is this array; the sheet gate and this stage machine cannot drift apart.
export const MATTE_VERDICTS = ["keyed-accepted", "keyed-adjusted", "opaque"];
const ACCEPTED_VERDICTS = new Set(MATTE_VERDICTS);

// stageOf ONLY derives a stage from artifact hashes already on disk — it can emit exactly the
// 7 values below. It can NEVER return "generating": that value describes a job in flight, and
// in-flight jobs live in the job records Task 13 owns, which this pure, I/O-free function
// cannot see. A caller that needs to show "generating" reads the job layer directly; it must
// not wait for this function to report it, because it never will.
// Reachable: "draft" | "takes" | "extracted" | "matte-reviewed" | "selected" | "packed" | "exportable"
export function stageOf(action) {
  const a = action.artifacts ?? {};
  if (!action.takes?.length) return "draft";
  if (!action.selectedTake) return "takes";
  const clean = a.clean?.takeId === action.selectedTake ? a.clean : null;
  if (!clean) return "takes";
  const review =
    a.matteReview?.takeId === action.selectedTake && a.matteReview.recipeHash === clean.recipeHash
      ? a.matteReview
      : null;
  if (!review) return "extracted";
  if (!ACCEPTED_VERDICTS.has(review.verdict)) return "matte-reviewed";
  if (!linked(a.selection, clean.recipeHash)) return "matte-reviewed";
  if (!linked(a.normalized, a.selection.recipeHash)) return "selected";
  if (!linked(a.sheet, a.normalized.recipeHash)) return "packed";
  return "exportable";
}

// Spec 4.5: repointing the primary changes what render.palette.refImageId and
// registration.anchorRefImageId address, so both hashes move and everything below clean is
// stale. BINDING a reference without making it primary changes no input, so it invalidates
// nothing — that asymmetry is the rule, not an optimization. The pointer is an image id now
// rather than a revision number; `===` on two strings decides exactly what `===` on two
// integers decided, so this is a parameter rename and nothing else.
export function referenceInvalidation({ before, after }) {
  if (before.referenceImageId === after.referenceImageId)
    return { recomputes: [], invalidates: [] };
  return {
    recomputes: ["cleanRecipe", "anchorHash"],
    invalidates: ["clean", "matteReview", "selection", "normalized", "sheet", "exports"],
  };
}
