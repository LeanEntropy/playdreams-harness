// Which take an action uses is the user's choice, and a paid video can arrive long after it was
// sent. The job keeps what was chosen when it was sent; the finished take is chosen by itself only
// when nothing changed since. When that can't be told, the choice stays as it is.
import { viewFor } from "./sprite-studio-checkout-state.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { patchJobRecord } from "./sprite-studio-jobs.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";
import { findAction, recordClean } from "./sprite-studio-takes.mjs";

const stateOf = (a) => ({ selectedTake: a.selectedTake ?? null, artifacts: a.artifacts ?? {} });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const withoutClean = ({ clean: _clean, ...rest }) => rest;

/** What `checkoutId` (null: main) uses for the action now, or null when it can't be read. */
export function choiceNow(root, { characterId, actionId }, checkoutId) {
  try {
    const doc = viewFor(root, readCharacter(root, characterId), checkoutId);
    return stateOf(findAction(doc, actionId));
  } catch {
    return null;
  }
}

function jobOrNull(root, ids) {
  try {
    return readTakeJob(root, ids);
  } catch {
    return null;
  }
}

// The chosen take came by itself from the same batch, and nobody approved it or built on it.
function untouchedSibling(root, ids, rec, now) {
  const clean = now.artifacts.clean;
  if (clean?.takeId !== now.selectedTake || clean.chosenAt || clean.set) return false;
  const sibling = jobOrNull(root, { ...ids, takeId: now.selectedTake });
  return (
    sibling?.operationId === rec.operationId &&
    same(withoutClean(now.artifacts), withoutClean(rec.choiceAtSend.artifacts))
  );
}

function mayChoose(root, ids, rec, action) {
  const now = stateOf(action);
  if (!now.selectedTake || now.selectedTake === ids.takeId) return true;
  if (!rec?.choiceAtSend) return false; // sent by an older version
  return same(now, rec.choiceAtSend) || untouchedSibling(root, ids, rec, now);
}

/**
 * Record a generated take's clean frames, and choose the take unless the choice changed since it was
 * sent. → { keptTake }: the take that stays chosen instead, or null. The frames' facts go on the
 * take's own record either way, so that it can be approved later.
 */
export function recordGenerated(root, ids, { recipe, cleanCount, now, target }) {
  const rec = jobOrNull(root, ids);
  const recipeHash = hashRecipe(recipe);
  if (rec)
    patchJobRecord(
      root,
      ids.takeId,
      { cleanRecipe: recipe, cleanRecipeHash: recipeHash, cleanCount },
      { now, locator: takeLocator(root, ids) },
    );
  let keptTake = null;
  const check = (action) => {
    if (mayChoose(root, ids, rec, action)) return;
    keptTake = action.selectedTake;
    throw new StoreError("CHOICE_KEPT", `${keptTake} stays chosen`); // nothing is written
  };
  try {
    recordClean(root, ids.characterId, ids.actionId, ids.takeId, {
      ...{ recipeHash, frameCount: cleanCount, now, target, check },
    });
  } catch (e) {
    if (e.code !== "CHOICE_KEPT") throw e;
  }
  return { keptTake };
}
