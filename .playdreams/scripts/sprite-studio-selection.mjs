// The frame selection: one ordered list of clean-frame numbers (repeats are holds), its fps and
// whether the reverse leg is baked. selection.json beside the action holds it; the sprite set holds
// a pointer with the recipe hash. Both are written in ONE mutateCharacter transaction, and If-Match
// is required, so two tabs cannot overwrite each other. The file goes first and counts only when
// the file hash, its recomputed recipe hash and the pointer agree — a crash between the writes
// leaves "no selection", never one the sprite set does not know.
import {
  checkoutOf,
  mutateFor,
  putSelection,
  stateFor,
  viewFor,
} from "./sprite-studio-checkout-state.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { EVENT_NAME } from "./sprite-studio-neutral.mjs";
import { assertTakeId } from "./sprite-studio-paths.mjs";
import { hashRecipe, selectionRecipe } from "./sprite-studio-recipes.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

export const SELECTION_VERSION = 1;
export const MIN_FRAMES = 2;
export const MAX_FRAMES = 1024;
export const FPS_MIN = 1;
export const FPS_MAX = 60;
export const DURATION_MIN_MS = 1;
export const DURATION_MAX_MS = 60000;

function bad(message) {
  throw new StoreError("BAD_FIELD", message);
}

// `stride` (default 1) and `events` (default []) are optional, so a client that sends only
// frames/fps/pingpong still saves exactly as before. stride is the frame step that produced the
// order; each event binds a name to a POSITION in the order — an out-of-range position is REFUSED,
// never clamped, mirroring the neutral contract the sheet later enforces. `durationsMs` (optional)
// is one whole-millisecond duration per position of `frames`; absent, each position lasts 1000 / fps.
export function validateSelection(
  { frames, fps, pingpong, stride, events, durationsMs },
  frameCount,
) {
  if (!Array.isArray(frames)) bad("frames must be an array of clean-frame numbers");
  if (frames.length < MIN_FRAMES) bad(`a selection needs at least ${MIN_FRAMES} frames`);
  if (frames.length > MAX_FRAMES) bad(`a selection holds at most ${MAX_FRAMES} frames`);
  for (const n of frames)
    if (!Number.isInteger(n) || n < 1 || n > frameCount)
      bad(`every frame must be a whole number from 1 to ${frameCount}`);
  if (!Number.isInteger(fps) || fps < FPS_MIN || fps > FPS_MAX)
    bad(`fps must be a whole number from ${FPS_MIN} to ${FPS_MAX}`);
  if (typeof pingpong !== "boolean") bad("pingpong must be true or false");
  const str = stride === undefined ? 1 : stride;
  if (!Number.isInteger(str) || str < 1 || str > frameCount)
    bad(`stride must be a whole number from 1 to ${frameCount}`);
  const evs = events === undefined ? [] : events;
  if (!Array.isArray(evs)) bad("events must be an array");
  for (const ev of evs) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) bad("each event must be an object");
    if (typeof ev.name !== "string" || !EVENT_NAME.test(ev.name))
      bad("an event name must be 1-64 chars of letters, digits, _ or -");
    if (!Number.isInteger(ev.pos) || ev.pos < 0 || ev.pos >= frames.length)
      bad(`event "${ev.name}" is bound to a position outside the play order`);
  }
  if (durationsMs !== undefined) {
    if (!Array.isArray(durationsMs) || durationsMs.length !== frames.length)
      bad("durationsMs must hold one duration per frame position");
    for (const ms of durationsMs)
      if (!Number.isInteger(ms) || ms < DURATION_MIN_MS || ms > DURATION_MAX_MS)
        bad(
          `every duration must be a whole number of ms from ${DURATION_MIN_MS} to ${DURATION_MAX_MS}`,
        );
  }
  return {
    frames: [...frames],
    fps,
    pingpong,
    stride: str,
    events: evs.map((e) => ({ name: e.name, pos: e.pos })),
    ...(durationsMs === undefined ? {} : { durationsMs: [...durationsMs] }),
  };
}

// Position edits keep `frames`, `durationsMs` and event positions together. Pure: each returns a new
// selection. A selection without durations stays without them (its recipe hash is unchanged); a new
// position in a timed selection gets round(1000 / fps).
const withDurations = (sel, frames, durationsMs, events) => ({
  ...sel,
  frames,
  ...(Array.isArray(sel.durationsMs) ? { durationsMs } : {}),
  ...(Array.isArray(sel.events) ? { events } : {}),
});

export function movePosition(sel, from, to) {
  const frames = [...sel.frames];
  const durs = Array.isArray(sel.durationsMs) ? [...sel.durationsMs] : [];
  frames.splice(to, 0, ...frames.splice(from, 1));
  durs.splice(to, 0, ...durs.splice(from, 1));
  const shift = (p) => {
    if (p === from) return to;
    if (from < to && p > from && p <= to) return p - 1;
    if (to < from && p >= to && p < from) return p + 1;
    return p;
  };
  const events = (sel.events ?? []).map((e) => ({ ...e, pos: shift(e.pos) }));
  return withDurations(sel, frames, durs, events);
}

export function insertPosition(sel, at, frame, durationMs = Math.round(1000 / sel.fps)) {
  const frames = [...sel.frames];
  const durs = Array.isArray(sel.durationsMs) ? [...sel.durationsMs] : [];
  frames.splice(at, 0, frame);
  durs.splice(at, 0, durationMs);
  const events = (sel.events ?? []).map((e) => ({ ...e, pos: e.pos >= at ? e.pos + 1 : e.pos }));
  return withDurations(sel, frames, durs, events);
}

export function removePosition(sel, at) {
  const frames = sel.frames.filter((_, i) => i !== at);
  const durs = (sel.durationsMs ?? []).filter((_, i) => i !== at);
  const events = (sel.events ?? [])
    .filter((e) => e.pos !== at)
    .map((e) => ({ ...e, pos: e.pos > at ? e.pos - 1 : e.pos }));
  return withDurations(sel, frames, durs, events);
}

const toView = (doc, stale) => ({
  takeId: doc.takeId,
  frames: doc.recipe.selectedSourceFrames,
  fps: doc.fps,
  pingpong: doc.recipe.pingpong,
  stride: Number.isInteger(doc.recipe.stride) ? doc.recipe.stride : 1,
  events: Array.isArray(doc.recipe.events) ? doc.recipe.events : [],
  ...(Array.isArray(doc.recipe.durationsMs) ? { durationsMs: doc.recipe.durationsMs } : {}),
  savedAt: doc.savedAt,
  recipeHash: doc.recipeHash,
  stale,
});

export function saveSelection(
  root,
  {
    characterId,
    actionId,
    takeId,
    frames,
    fps,
    pingpong,
    stride,
    events,
    durationsMs,
    ifMatchRev,
    now = () => new Date().toISOString(),
    target,
  },
) {
  assertTakeId(takeId);
  if (ifMatchRev == null)
    bad("saving a selection needs If-Match: <rev>, so two tabs cannot overwrite each other");
  // `target`'s selection state (§9.6): selection.json for main / none, its state file otherwise.
  const out = mutateFor(
    root,
    characterId,
    actionId,
    checkoutOf(root, target),
    (draft) => {
      const action = findAction(draft, actionId);
      const clean = action.artifacts?.clean;
      if (!clean || clean.takeId !== takeId)
        throw new StoreError(
          "STALE_DEPENDENCY",
          `take "${takeId}" is not this action's current take; reload the picker`,
        );
      const picked = validateSelection(
        { frames, fps, pingpong, stride, events, durationsMs },
        clean.frameCount,
      );
      const recipe = selectionRecipe({
        cleanHash: clean.recipeHash,
        selectedSourceFrames: picked.frames,
        pingpong: picked.pingpong,
        stride: picked.stride,
        events: picked.events,
        durationsMs: picked.durationsMs,
      });
      const recipeHash = hashRecipe(recipe);
      const doc = {
        version: SELECTION_VERSION,
        takeId,
        fps: picked.fps,
        recipe,
        recipeHash,
        savedAt: now(),
      };
      putSelection(root, draft, characterId, actionId, doc);
      action.artifacts = {
        ...action.artifacts,
        selection: {
          recipeHash,
          frameCount: picked.frames.length,
          dependsOn: clean.recipeHash,
          fps: picked.fps,
        },
      };
      action.updatedAt = doc.savedAt;
      return doc;
    },
    { ifMatchRev, now, target },
  );
  return { rev: out.rev, selection: toView(out.result, false) };
}

export function readSelection(root, { characterId, actionId, takeId, spriteSet, checkoutId } = {}) {
  const doc = viewFor(root, spriteSet ?? readCharacter(root, characterId), checkoutId);
  const action = findAction(doc, actionId);
  const pointer = action.artifacts?.selection;
  if (!pointer) return null;
  const file = stateFor(doc, actionId, checkoutId, root).selection;
  if (file?.version !== SELECTION_VERSION || !file.recipe) return null;
  let recomputed;
  try {
    recomputed = hashRecipe(file.recipe);
  } catch {
    return null;
  }
  if (file.recipeHash !== pointer.recipeHash || recomputed !== file.recipeHash) return null;
  // Two imports of identical frames share a clean hash, so the take id is compared too.
  const clean = action.artifacts?.clean;
  const stale =
    pointer.dependsOn !== clean?.recipeHash ||
    file.takeId !== clean?.takeId ||
    (takeId !== undefined && file.takeId !== takeId);
  return toView(file, stale);
}
