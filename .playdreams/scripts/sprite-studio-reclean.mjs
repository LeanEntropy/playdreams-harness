// Re-clean a take's KEPT RAW frames with a chosen background key colour, non-destructively. The
// raw frames are never touched; a new clean frame set is built in a CONTAINED staging sibling,
// validated in full, and only then swapped into place (placeDirectory's atomic old→backup,
// stage→target, rollback-on-failure). A failure — a corrupt later raw frame, a write error — leaves
// the PRIOR clean set AND its recipe untouched; the owner never loses a working clean.
//
// The clean recipe is rebuilt with the colour key in its `cleaner`, so its hash MOVES. Because
// artifacts.matteReview is bound to clean.recipeHash (matteReviewOf compares them), the moved hash
// voids a prior matte approval — no field is deleted, the hash simply no longer matches.
//
// It runs INSIDE mutateCharacter, so the whole clean holds the character lock and the If-Match
// precondition is checked (by mutateCharacter) BEFORE any swap: a stale tab loses the race with a
// REVISION_CONFLICT and rewrites nothing.
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { DEFAULT_MAXDIM } from "./jen-video-to-frames.mjs";
import { checkoutOf, mutateFor } from "./sprite-studio-checkout-state.mjs";
import { rebuildCleanSet } from "./sprite-studio-clean-rebuild.mjs";
import { recleanScoped } from "./sprite-studio-clean-sets.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { assertTakeId, paths } from "./sprite-studio-paths.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import {
  findAction,
  importCleanRecipe,
  readTakeRecord,
  writeTakeRecord,
} from "./sprite-studio-takes.mjs";

export { containedDecode } from "./sprite-studio-clean-rebuild.mjs";

// r/g/b are integer channels 0..255; tolerance is the single percentage knob (0..100) the keyer
// maps onto the RGB distance. A bad key is the CALLER'S fault (BAD_FIELD) and stays distinct from
// a store failure — it is caught here, before the lock, so nothing is written on a bad key.
export function validateKey(key) {
  if (key === null || typeof key !== "object" || Array.isArray(key))
    throw new StoreError("BAD_FIELD", "key must be an object { r, g, b, tolerance }");
  for (const ch of ["r", "g", "b"]) {
    const v = key[ch];
    if (!Number.isInteger(v) || v < 0 || v > 255)
      throw new StoreError("BAD_FIELD", `${ch} must be an integer 0..255`);
  }
  const t = key.tolerance;
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 100)
    throw new StoreError("BAD_FIELD", "tolerance must be a number 0..100");
  return { r: key.r, g: key.g, b: key.b, tolerance: key.tolerance };
}

// The output's longest-side cap. `undefined` means "keep the take's current maxdim" (so a re-clean
// that only re-keys is byte-identical to the prior default). A PRESENT value must be an integer
// 16..1024 — the owner's fault (BAD_FIELD, distinct from a store failure) when it isn't — and is
// checked before the lock, so a bad value writes nothing. It never upscales: fitTo caps its scale at
// 1, so a maxdim past the source frame's own dimension clamps to the raw size (a smaller sprite is
// fine; a blown-up blurry one is not).
export function validateMaxdim(maxdim) {
  if (maxdim === undefined) return undefined;
  if (!Number.isInteger(maxdim) || maxdim < 16 || maxdim > 1024)
    throw new StoreError("BAD_FIELD", "maxdim must be an integer 16..1024");
  return maxdim;
}

// The soft matte as an OPT-IN re-clean setting (fixed-key soft alpha + despill + a per-frame component
// policy). It is NEVER auto-derived from the sprite set's render.matte default (that default is "soft",
// and applying it silently would break the byte-identity a default re-clean owes today) — the caller
// passes it explicitly to switch a take onto soft alpha / despill. `undefined` means "no soft matte",
// which keeps a key-only re-clean byte-identical to before this feature. A PRESENT value is validated
// field by field (the owner's fault, BAD_FIELD, when wrong) so a bad setting writes nothing.
//
// Only fields that CHANGE THE CLEAN OUTPUT belong here, because the returned object is hashed into the
// clean recipe. `minPersistenceFrames` is deliberately NOT accepted: automatic temporal keep is a
// deferred §5.10.4 item the clean path does not implement, so hashing it would void a prior approval
// for zero pixel difference. It lives only on the character's render.matte, read by the review report.
export function validateMatte(matte) {
  if (matte === undefined || matte === null) return undefined;
  if (typeof matte !== "object" || Array.isArray(matte))
    throw new StoreError("BAD_FIELD", "matte must be an object");
  if (matte.mode !== "soft")
    throw new StoreError("BAD_FIELD", 'matte.mode must be "soft" (the only re-clean matte mode)');
  const unit = (name) => {
    const v = matte[name];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1)
      throw new StoreError("BAD_FIELD", `matte.${name} must be a number 0..1`);
    return v;
  };
  const distanceInner = unit("distanceInner");
  const distanceOuter = unit("distanceOuter");
  if (distanceOuter <= distanceInner)
    throw new StoreError("BAD_FIELD", "matte.distanceOuter must be greater than distanceInner");
  if (typeof matte.despill !== "boolean")
    throw new StoreError("BAD_FIELD", "matte.despill must be a boolean");
  if (!["temporal", "largest", "all"].includes(matte.componentPolicy))
    throw new StoreError("BAD_FIELD", "matte.componentPolicy must be temporal | largest | all");
  const minComponentPx = matte.minComponentPx;
  if (!Number.isInteger(minComponentPx) || minComponentPx < 0 || minComponentPx > 100000)
    throw new StoreError("BAD_FIELD", "matte.minComponentPx must be an integer 0..100000");
  return {
    mode: "soft",
    distanceInner,
    distanceOuter,
    despill: matte.despill,
    componentPolicy: matte.componentPolicy,
    minComponentPx,
  };
}

// The clean options carried into the re-clean: the take's original matte choices are preserved
// (a re-clean changes the KEY, not keep-all/maxdim/autocrop) and the general colour key is added.
// Adding colorKey to the cleaner is exactly what makes the recipe — and so its hash — differ. A soft
// matte, when requested, joins the cleaner CONDITIONALLY: present, it moves the hash further (a
// different matte = a new clean recipe = prior approval/selection/sheet go stale); ABSENT, the key is
// never written, so a key-only re-clean hashes exactly as it did before soft matte existed.
function recleanCleaner(prevCleaner, colorKey, maxdim, matte) {
  const prev = prevCleaner ?? {};
  const cleaner = {
    keepAll: Boolean(prev.keepAll),
    // A supplied maxdim wins; absent, the take's current maxdim is preserved (byte-identity with the
    // prior default re-clean), falling back to DEFAULT_MAXDIM when the take never recorded one.
    maxdim: maxdim ?? prev.maxdim ?? DEFAULT_MAXDIM,
    autocrop: prev.autocrop !== false,
    colorKey,
  };
  if (matte) cleaner.matte = matte;
  return cleaner;
}

export function recleanTake(
  root,
  {
    characterId,
    actionId,
    takeId,
    key,
    maxdim,
    matte,
    ifMatchRev,
    now = () => new Date().toISOString(),
    deps = {},
    target,
  },
) {
  assertTakeId(takeId);
  if (ifMatchRev == null)
    throw new StoreError("BAD_FIELD", "re-cleaning frames needs If-Match: <rev>");
  const colorKey = validateKey(key);
  const cleanMaxdim = validateMaxdim(maxdim);
  const cleanMatte = validateMatte(matte);
  const ids = [characterId, actionId, takeId];
  // ABSENT TAKE, MISSING RAW SET and MISSING RECORD are three facts: a take this action never had is
  // NOT_FOUND; a take whose kept raw frames are gone cannot be re-cleaned (NO_RAW_FRAMES); a take
  // with no readable record is broken (NO_TAKE_RECORD) — it must NOT default-proceed as a success.
  // readTakeRecord throws BAD_TAKE_RECORD for an unreadable record, null for an absent one.
  const checks = (action) => {
    if (!action.takes.includes(takeId))
      throw new StoreError("NOT_FOUND", `no take "${takeId}" on "${actionId}"`);
    if (listFrames(paths(root).frameSetDir(...ids, "raw")).length === 0)
      throw new StoreError("NO_RAW_FRAMES", `take "${takeId}" has no kept raw frames to re-clean`);
  };
  // A linked checkout recleans into its own content-addressed set (sprite-studio-clean-sets.mjs);
  // main (or no target) rewrites the take's clean/ set and record exactly as before.
  const checkoutId = checkoutOf(root, target);
  if (checkoutId)
    return recleanScoped(
      root,
      {
        characterId,
        actionId,
        takeId,
        ifMatchRev,
        now,
        target,
        checkoutId,
        deps,
        colorKey,
        maxdim: cleanMaxdim,
        matte: cleanMatte,
      },
      { cleanerOf: recleanCleaner, checks },
    );
  const out = mutateFor(
    root,
    characterId,
    actionId,
    null,
    (draft) => {
      const action = findAction(draft, actionId);
      checks(action);
      const record = readTakeRecord(root, ...ids);
      if (!record)
        throw new StoreError("NO_TAKE_RECORD", `take "${takeId}" has no record to re-clean from`);
      const base = record.cleanRecipe ?? {};
      const cleaner = recleanCleaner(base.cleaner, colorKey, cleanMaxdim, cleanMatte);
      const cleanCount = rebuildCleanSet(root, ids, takeId, cleaner, deps);
      const recipe = importCleanRecipe({
        source: base.source ?? "recleaned",
        sourceSha: base.sourceSha ?? null,
        cleaner,
      });
      const recipeHash = hashRecipe(recipe);
      writeTakeRecord(root, ...ids, {
        ...record,
        takeId,
        characterId,
        actionId,
        cleanRecipe: recipe,
        cleanRecipeHash: recipeHash,
        cleanCount,
        recleanedAt: now(),
      });
      action.selectedTake = takeId;
      // matteReview is left in place ON PURPOSE: it now names a recipe hash that no longer matches
      // clean.recipeHash, so matteReviewOf/stageOf read it as void. Repointing the hash is the
      // invalidation.
      action.artifacts = {
        ...action.artifacts,
        clean: { takeId, recipeHash, frameCount: cleanCount, chosenAt: now() }, // the user's choice
      };
      return { recipeHash, cleanCount };
    },
    { ifMatchRev, now },
  );
  return { rev: out.rev, recipeHash: out.result.recipeHash, cleanCount: out.result.cleanCount };
}
