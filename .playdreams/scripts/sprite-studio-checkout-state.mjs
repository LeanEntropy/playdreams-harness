// Per-checkout selection state (plan 2026-11-18 §9.6). The studio store is shared; its immutable
// records (takes, frames, take records) serve every checkout, but what a checkout has CHOSEN is its
// own: an action's `selectedTake`, its `artifacts` (clean, matteReview, selection, normalized,
// sheet, exports), its selection document, its sheet files, and the character's shared canvas.
//
// - `w-main`, single-directory mode and a call with no checkout use today's fields and files, by
//   the same calls as before (mutateCharacter, selection.json, <action>.png), byte for byte.
// - A linked checkout's state for one action lives in actions/<a>/checkouts/<id>.json, created on
//   that checkout's first mutation as a copy of main's; until then main's state IS its state. Its
//   sheet files live in actions/<a>/checkouts/<id>/, its canvas in <character>/checkouts/<id>.json.
// - If-Match is per state file: main's is the character's rev; a linked state file has its own rev
//   (an absent one reads main's rev and is created at that rev + 1), so another checkout's write
//   never moves it. The character document is never written by a linked checkout's selection work.
// - Nothing enumerates the state files: a checkout that no longer exists is never asked about, so
//   its files are ignored and never deleted (rule 11).
// - A worktree can vanish at any moment: a linked write checks its folder at the lock and again
//   before it commits (WORKDIR_UNKNOWN), and files it writes inside the transaction wait for that
//   second check (afterLive), so a vanished target leaves nothing written and never falls to main.
import { existsSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { WriteTargetError } from "./art-write-root.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { readJson, withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";

export const MAIN_CHECKOUT = "w-main";
export const STATE_VERSION = 1;
const LINKED_RE = /^w-[0-9a-f]{12}$/;
const VIEW = Symbol("checkout-view");
const clone = (v) => JSON.parse(JSON.stringify(v));

const real = (p) => {
  try {
    return realpathSync.native(resolve(p));
  } catch {
    return resolve(p);
  }
};

/**
 * The checkout whose state a write to `target` uses in the store at `root`: null (today's fields)
 * for no target, for w-main, and for a store that lives inside the target's own checkout — that
 * store is the checkout's own (the per-checkout studios before the shared one, plan §15), so its
 * main state already is that checkout's. Otherwise the target's linked checkout id.
 */
export function checkoutOf(root, target) {
  if (!target || !isLinked(target.checkoutId)) return null;
  if (target.root) {
    const rel = relative(real(target.root), real(root));
    if (!escapesDir(rel)) return null;
  }
  return target.checkoutId;
}

/** A job's checkout ({ checkoutId, root }) for a linked target, else null (main / none). */
export function jobCheckout(root, target) {
  const checkoutId = checkoutOf(root, target);
  return checkoutId ? { checkoutId, root: target.root ?? null } : null;
}

/** WORKDIR_UNKNOWN when a linked target's folder is gone; nothing falls back to main. */
export function assertLive(target) {
  if (target?.root && !existsSync(target.root))
    throw new WriteTargetError(
      "WORKDIR_UNKNOWN",
      "the working copy this write targets no longer exists; nothing was written",
    );
}

/** A file write inside a transaction: now for main, after the final liveness check for a view. */
export function afterLive(draft, write) {
  if (draft?.[VIEW]) draft[VIEW].pending.push(write);
  else write();
}

/** True for a linked checkout id; false for main / none; BAD_ID for anything else. */
export function isLinked(checkoutId) {
  if (checkoutId === undefined || checkoutId === null || checkoutId === MAIN_CHECKOUT) return false;
  if (typeof checkoutId === "string" && LINKED_RE.test(checkoutId)) return true;
  throw new StoreError("BAD_ID", "a checkout id is w-main or w- plus 12 hex digits");
}

function actionOf(doc, actionId) {
  const action = doc.actions.find((a) => a.id === actionId);
  if (!action) throw new StoreError("NOT_FOUND", `no action "${actionId}" on "${doc.id}"`);
  return action;
}

const linkedDir = (root, characterId, actionId) =>
  join(paths(root).actionDir(characterId, actionId), "checkouts");

export const stateFile = (root, characterId, actionId, checkoutId) =>
  assertContained(root, join(linkedDir(root, characterId, actionId), `${checkoutId}.json`));

const characterFile = (root, characterId, checkoutId) =>
  assertContained(
    root,
    join(paths(root).characterDir(characterId), "checkouts", `${checkoutId}.json`),
  );

/** The sheet PNG + neutral JSON a checkout reads and writes for one action. */
export function sheetFiles(root, characterId, actionId, checkoutId) {
  const p = paths(root);
  if (!isLinked(checkoutId))
    return { image: p.sheetImage(characterId, actionId), meta: p.sheetMeta(characterId, actionId) };
  const dir = join(linkedDir(root, characterId, actionId), checkoutId);
  return {
    image: assertContained(root, join(dir, `${actionId}.png`)),
    meta: assertContained(root, join(dir, `${actionId}.neutral.json`)),
  };
}

// ABSENT (null) and UNREADABLE (BAD_STATE) stay two facts: an unreadable state file is never
// silently replaced by a fresh copy of main's, which would discard that checkout's choice.
function readStateFile(path, valid) {
  if (!existsSync(path)) return null;
  let doc;
  try {
    doc = readJson(path);
  } catch {
    throw new StoreError("BAD_STATE", "a checkout's selection state file is unreadable");
  }
  if (doc?.version !== STATE_VERSION || !valid(doc))
    throw new StoreError("BAD_STATE", "a checkout's selection state file has an unknown shape");
  return doc;
}
const validAction = (d) =>
  Number.isInteger(d.rev) && d.artifacts !== null && typeof d.artifacts === "object";

function mainState(root, doc, characterId, actionId) {
  const action = actionOf(doc, actionId);
  return {
    selectedTake: action.selectedTake ?? null,
    artifacts: action.artifacts ?? {},
    selection: readJson(paths(root).selectionFile(characterId, actionId), null),
    ifMatch: doc.rev,
  };
}

/**
 * stateFor(characterDoc, actionId, checkoutId, root) → { selectedTake, artifacts, selection, ifMatch }
 * The action's state as `checkoutId` sees it. A view (viewFor) answers from itself.
 */
export function stateFor(doc, actionId, checkoutId, root) {
  const view = doc[VIEW];
  if (view) {
    const action = actionOf(doc, actionId);
    return {
      selectedTake: action.selectedTake ?? null,
      artifacts: action.artifacts ?? {},
      selection: view.selections.get(actionId) ?? null,
      ifMatch: view.revs.get(actionId),
    };
  }
  if (!isLinked(checkoutId)) return mainState(root, doc, doc.id, actionId);
  actionOf(doc, actionId);
  const file = readStateFile(stateFile(root, doc.id, actionId, checkoutId), validAction);
  if (!file) return mainState(root, doc, doc.id, actionId);
  return {
    selectedTake: file.selectedTake ?? null,
    artifacts: file.artifacts,
    selection: file.selection ?? null,
    ifMatch: file.rev,
  };
}

/** The checkout a doc was viewed as; null for a plain (main) document. */
export const viewCheckout = (doc) => doc?.[VIEW]?.checkoutId ?? null;

/** The If-Match revision a writer of `actionId` must send for this doc (a view or main's). */
export const revFor = (doc, actionId) => doc?.[VIEW]?.revs.get(actionId) ?? doc.rev;

/**
 * The character document as `checkoutId` sees it: each action's selectedTake and artifacts, and the
 * character's canvas/registration, replaced by that checkout's state. Main (or a doc that already
 * is a view) is returned as is.
 */
export function viewFor(root, doc, checkoutId) {
  if (doc[VIEW] || !isLinked(checkoutId)) return doc;
  const view = clone(doc);
  const selections = new Map();
  const revs = new Map();
  for (const action of view.actions) {
    const st = stateFor(doc, action.id, checkoutId, root);
    action.selectedTake = st.selectedTake;
    action.artifacts = clone(st.artifacts);
    selections.set(action.id, st.selection);
    revs.set(action.id, st.ifMatch);
  }
  const ch = readStateFile(characterFile(root, doc.id, checkoutId), () => true);
  if (ch) {
    view.canvas = ch.canvas ?? null;
    view.registration = ch.registration ?? null;
  }
  Object.defineProperty(view, VIEW, {
    value: { checkoutId, selections, revs, ownCanvas: !!ch, pending: [] },
  });
  return view;
}

/** Write an action's selection document: selection.json for main, the view's state otherwise. */
export function putSelection(root, draft, characterId, actionId, selection) {
  if (draft[VIEW]) draft[VIEW].selections.set(actionId, selection);
  else {
    const p = paths(root);
    writeJsonAtomic(p.selectionFile(characterId, actionId), selection, p.tmp);
  }
}

const stateKey = (doc, a) =>
  JSON.stringify([a.selectedTake ?? null, a.artifacts ?? {}, doc[VIEW].selections.get(a.id)]);
const canvasKey = (d) => JSON.stringify([d.canvas ?? null, d.registration ?? null]);

/**
 * mutateFor(root, characterId, actionId, checkoutId, fn, { ifMatchRev, now, target }) — mutateCharacter for
 * main; for a linked checkout the same lock and If-Match discipline over that checkout's state:
 * fn(draft) edits a view, then every action whose state changed (always `actionId`) is written to
 * its state file at its rev + 1, and the canvas to the character's checkout file. `target` (the
 * resolved checkout) is checked for liveness at the lock and before the commit. → { spriteSet, rev, result }
 */
export function mutateFor(root, characterId, actionId, checkoutId, fn, opts = {}) {
  if (!isLinked(checkoutId)) return mutateCharacter(root, characterId, fn, opts);
  const { ifMatchRev, now = () => new Date().toISOString(), target } = opts;
  const p = paths(root);
  return withLock(p.storeLockFor(characterId), () => {
    assertLive(target);
    const doc = readCharacter(root, characterId);
    const before = viewFor(root, doc, checkoutId);
    actionOf(before, actionId);
    const current = before[VIEW].revs.get(actionId);
    if (ifMatchRev != null && Number(ifMatchRev) !== current) {
      const e = new StoreError(
        "REVISION_CONFLICT",
        `"${characterId}/${actionId}" is at rev ${current} in this working copy, not ${ifMatchRev}; reload and re-apply`,
      );
      e.currentRev = current;
      throw e;
    }
    const draft = viewFor(root, doc, checkoutId);
    const result = fn(draft);
    assertLive(target);
    for (const write of draft[VIEW].pending) write();
    const at = now();
    const revs = draft[VIEW].revs;
    for (const a of draft.actions) {
      const was = before.actions.find((b) => b.id === a.id);
      if (a.id !== actionId && was && stateKey(draft, a) === stateKey(before, was)) continue;
      const rev = revs.get(a.id) + 1;
      writeJsonAtomic(
        stateFile(root, characterId, a.id, checkoutId),
        {
          version: STATE_VERSION,
          checkoutId,
          rev,
          selectedTake: a.selectedTake ?? null,
          artifacts: a.artifacts ?? {},
          selection: draft[VIEW].selections.get(a.id) ?? null,
          updatedAt: at,
        },
        p.tmp,
      );
      revs.set(a.id, rev);
    }
    // The canvas is copied with the checkout's first mutation, so main re-anchoring later never
    // moves a canvas this checkout's sheets were built on.
    if (!before[VIEW].ownCanvas || canvasKey(draft) !== canvasKey(before))
      writeJsonAtomic(
        characterFile(root, characterId, checkoutId),
        {
          version: STATE_VERSION,
          checkoutId,
          canvas: draft.canvas ?? null,
          registration: draft.registration ?? null,
          updatedAt: at,
        },
        p.tmp,
      );
    return { spriteSet: draft, rev: revs.get(actionId), result };
  });
}
