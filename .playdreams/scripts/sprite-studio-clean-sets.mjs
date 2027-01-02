// Checkout-scoped clean frame sets (plan 2026-11-18 §9.6, Task 13 follow-up). A take's shared
// clean/ set is main's: main's reclean rewrites it in place, exactly as before. A reclean from a
// linked checkout never touches it, nor the take record: it writes its frames to a CONTENT-ADDRESSED
// set, takes/<t>/cleans/<recipeHash>/ (+ <recipeHash>.json, its recipe), and only that checkout's
// clean pointer names it ({ takeId, recipeHash, frameCount, set: recipeHash }). A set is immutable
// once placed — same recipe over the same kept raw frames is the same pixels — so a second checkout
// reaching the same recipe reuses it and no checkout's pointer ever sees its pixels change.
// Nothing enumerates or deletes sets (rule 11).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { afterLive, mutateFor } from "./sprite-studio-checkout-state.mjs";
import { rebuildCleanSet } from "./sprite-studio-clean-rebuild.mjs";
import { readJson, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import { findAction, importCleanRecipe, readTakeRecord } from "./sprite-studio-takes.mjs";

const SET_RE = /^[0-9a-f]{64}$/;
export const isCleanSet = (v) => typeof v === "string" && SET_RE.test(v);

function setPath(root, characterId, actionId, takeId, set, leaf) {
  if (!isCleanSet(set)) throw new StoreError("BAD_ID", "a clean set is a recipe hash");
  return assertContained(
    root,
    join(paths(root).takeDir(characterId, actionId, takeId), "cleans", leaf),
  );
}

/** The directory of one content-addressed clean set of a take. */
export const cleanSetDir = (root, characterId, actionId, takeId, set) =>
  setPath(root, characterId, actionId, takeId, set, set);

const recipeFile = (root, characterId, actionId, takeId, set) =>
  setPath(root, characterId, actionId, takeId, set, `${set}.json`);

/** The clean frames `clean` (a checkout's pointer) names for `takeId`: its set, else clean/. */
export function cleanDirOf(root, characterId, actionId, takeId, clean) {
  if (clean?.takeId === takeId && clean.set !== undefined)
    return cleanSetDir(root, characterId, actionId, takeId, clean.set);
  return paths(root).frameSetDir(characterId, actionId, takeId, "clean");
}

/** The set a pointer names for `takeId` (for media urls), else undefined (the shared clean/). */
export const cleanSetOf = (clean, takeId) =>
  clean?.takeId === takeId && isCleanSet(clean.set) ? clean.set : undefined;

/**
 * A linked checkout's reclean: the same checks as main's, the frames built by rebuildCleanSet into the
 * set (placed after the final liveness check), the take record untouched, and only this
 * checkout's pointer moved. → { rev, recipeHash, cleanCount }
 */
export function recleanScoped(root, a, { cleanerOf, checks }) {
  const { characterId, actionId, takeId, ifMatchRev, now, target, checkoutId } = a;
  const ids = [characterId, actionId, takeId];
  const cleanups = [];
  try {
    const out = mutateFor(
      root,
      characterId,
      actionId,
      checkoutId,
      (draft) => {
        const action = findAction(draft, actionId);
        checks(action);
        const record = readTakeRecord(root, ...ids);
        if (!record)
          throw new StoreError("NO_TAKE_RECORD", `take "${takeId}" has no record to re-clean from`);
        const own = cleanSetOf(action.artifacts?.clean, takeId);
        const prior = own ? readJson(recipeFile(root, ...ids, own), null) : null;
        const base = prior?.cleanRecipe ?? record.cleanRecipe ?? {};
        const cleaner = cleanerOf(base.cleaner, a.colorKey, a.maxdim, a.matte);
        const recipe = importCleanRecipe({
          source: base.source ?? "recleaned",
          sourceSha: base.sourceSha ?? null,
          cleaner,
        });
        const recipeHash = hashRecipe(recipe);
        const dir = cleanSetDir(root, ...ids, recipeHash);
        let cleanCount;
        if (existsSync(dir)) {
          cleanCount = listFrames(dir).length; // already placed: immutable, reused as is
          if (cleanCount === 0)
            throw new StoreError("CLEAN_WRITE_FAILED", "a stored clean set has no frames");
        } else {
          const defer = ({ run, cleanup }) => {
            cleanups.push(cleanup);
            afterLive(draft, run);
          };
          cleanCount = rebuildCleanSet(root, ids, takeId, cleaner, a.deps, {
            cleanDir: dir,
            defer,
          });
          const doc = { takeId, cleanRecipe: recipe, cleanRecipeHash: recipeHash, cleanCount };
          afterLive(draft, () =>
            writeJsonAtomic(recipeFile(root, ...ids, recipeHash), doc, paths(root).tmp),
          );
        }
        action.selectedTake = takeId;
        action.artifacts = {
          ...action.artifacts,
          clean: { takeId, recipeHash, frameCount: cleanCount, set: recipeHash },
        };
        return { recipeHash, cleanCount };
      },
      { ifMatchRev, now, target },
    );
    return { rev: out.rev, recipeHash: out.result.recipeHash, cleanCount: out.result.cleanCount };
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}
