// Sprite record -> store (plan 2026-11-20 §6.3, S2): hydrate a store character from a record. One
// action per state, one `imported-frames` take per state holding that state's pool frames, and a
// selection with one position per record entry whose durationsMs copies durationMs (never turned
// into holds). fps maps to the store's integer range, pingpong from the direction; the record's own
// name, direction, fps, repeat and pivot stay on the action (`spriteState`) and the take keeps the
// state's source and pool entries (`sprite`), so storeToSprite gives back the same record. A source
// clip on this machine is copied into the take, so the editor plays it; one that is not is listed in
// `missingSources` and the frames, timing and export still work. Selection writes land in
// `checkoutId`'s state (plan 2026-11-18 §9.6), never in another checkout's.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { sha256File } from "./footage-sweep.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { bundlePaths } from "./sprite-record-io.mjs";
import { validateSprite } from "./sprite-record-schema.mjs";
import { storeCanvasOf, storeFps } from "./sprite-record-store.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { checkoutOf, mutateFor, putSelection } from "./sprite-studio-checkout-state.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { CLIP_EXTS } from "./sprite-studio-import.mjs";
import { EVENT_NAME } from "./sprite-studio-neutral.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { hashRecipe, selectionRecipe } from "./sprite-studio-recipes.mjs";
import { SELECTION_VERSION } from "./sprite-studio-selection.mjs";
import { createCharacter, mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";
import {
  allocateTake,
  findAction,
  importCleanRecipe,
  recordClean,
  writeTakeRecord,
} from "./sprite-studio-takes.mjs";

const PING = new Set(["pingpong", "pingpong_reverse"]);
const hash = (buf) => createHash("sha256").update(buf).digest("hex");

/** The store name a record's displayName loads as (the store needs 1..120 non-blank chars). */
export const storeName = (doc) => (doc.displayName.trim() ? doc.displayName.slice(0, 120) : doc.id);

/** An action id for a state name: the action already loaded from it, else a fresh unique id. */
function actionIdFor(doc, name) {
  const loaded = doc.actions.find((a) => a.spriteState?.name === name);
  if (loaded) return { actionId: loaded.id, exists: true };
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^[^a-z]+/, "")
      .slice(0, 56)
      .replace(/-+$/, "") || "state";
  const taken = new Set(doc.actions.map((a) => a.id.toLowerCase()));
  let id = base;
  for (let n = 2; taken.has(id) || !ID_RE.test(id); n++) id = `${base}-${n}`;
  return { actionId: id, exists: false };
}

/** The state's clip on this machine (bundle or project path, or the home for a local one). */
function clipOnMachine(bundleRoot, entry) {
  const base = entry.local ? projectIdentity(bundleRoot).home : bundleRoot;
  const abs = resolve(base, entry.path);
  if (escapesDir(relative(resolve(base), abs))) return null;
  const ext = extname(abs).toLowerCase();
  if (!CLIP_EXTS.includes(ext) || !existsSync(abs)) return null;
  return sha256File(abs) === entry.sha256 ? { abs, ext } : null;
}

function ensureCharacter(root, doc, now) {
  try {
    return readCharacter(root, doc.id);
  } catch (e) {
    if (e.code !== "NOT_FOUND") throw e;
  }
  createCharacter(root, { id: doc.id, displayName: storeName(doc), kind: doc.kind }, { now });
  return mutateCharacter(
    root,
    doc.id,
    (draft) => {
      draft.identity.descriptor = doc.identity.descriptor.slice(0, 2000);
      draft.identity.styleNotes = doc.identity.styleNotes.slice(0, 2000);
    },
    { now },
  ).spriteSet;
}

/** The state's action, with the record facts the store cannot hold kept on it. */
function ensureAction(root, doc, state, now) {
  const { actionId, exists } = actionIdFor(readCharacter(root, doc.id), state.name);
  const kind = state.loop ? "loop" : "one-shot";
  if (!exists) addAction(root, doc.id, { actionId, label: state.name.slice(0, 120), kind, now });
  mutateCharacter(
    root,
    doc.id,
    (draft) => {
      const action = findAction(draft, actionId);
      action.kind = kind;
      action.spriteState = {
        name: state.name,
        direction: state.direction,
        fps: state.fps,
        repeat: state.repeat,
        pivot: state.pivot,
      };
    },
    { now },
  );
  return actionId;
}

/** One imported-frames take holding the state's distinct pool frames; → { takeId, numberOf }. */
function loadTake(root, ctx, state, actionId) {
  const { doc } = ctx;
  const { takeId } = allocateTake(root, doc.id, actionId, { now: ctx.now });
  const ids = [doc.id, actionId, takeId];
  const p = paths(root);
  const numberOf = new Map();
  const pool = {};
  for (const e of state.frames) {
    if (numberOf.has(e.frame)) continue;
    const f = doc.frames[e.frame];
    const bytes = (() => {
      try {
        return readFileSync(join(ctx.bundleDir, f.file));
      } catch {
        return null;
      }
    })();
    if (!bytes || hash(bytes) !== f.sha256)
      throw new StoreError("FRAME_MISSING", `pool frame ${e.frame} is missing from the bundle`);
    numberOf.set(e.frame, numberOf.size + 1);
    pool[e.frame] = f;
    for (const set of ["raw", "clean"]) {
      const dir = p.frameSetDir(...ids, set);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, frameLeaf(numberOf.size)), bytes);
    }
  }
  const entry = state.source ? doc.sources[state.source.ref] : null;
  const found = entry ? clipOnMachine(ctx.bundleRoot, entry) : null;
  if (entry && !found) ctx.missingSources.add(state.source.ref);
  let clip = null;
  if (found) {
    const file = `clip${found.ext}`;
    copyFileSync(found.abs, join(p.takeDir(...ids), file));
    clip = { file, sha256: entry.sha256, bytes: statSync(found.abs).size };
    for (const k of ["width", "height", "durationSec"]) clip[k] = entry[k] ?? null;
  }
  const sourceSha = hash(
    Object.values(pool)
      .map((f) => f.sha256)
      .join(""),
  );
  const recipe = importCleanRecipe({ source: "imported-frames", sourceSha, cleaner: null });
  const recipeHash = hashRecipe(recipe);
  writeTakeRecord(root, ...ids, {
    takeId,
    characterId: doc.id,
    actionId,
    source: "imported-frames",
    clip,
    sourceFps: state.source?.sampledFps ?? null,
    rawCount: numberOf.size,
    cleanCount: numberOf.size,
    cleanRecipe: recipe,
    cleanRecipeHash: recipeHash,
    sprite: { id: doc.id, state: state.name, source: state.source, sourceEntry: entry, pool },
    createdAt: ctx.now(),
  });
  recordClean(root, ...ids, {
    recipeHash,
    frameCount: numberOf.size,
    now: ctx.now,
    target: ctx.target,
  });
  return { takeId, numberOf };
}

/** The state's selection (one position per entry) and the record's canvas, in the checkout. */
function putStateSelection(root, ctx, state, actionId, { takeId, numberOf }) {
  const fps = storeFps(state.fps);
  const frames = state.frames.map((e) => numberOf.get(e.frame));
  const events = state.events
    .filter((e) => EVENT_NAME.test(e.name))
    .map((e) => ({ name: e.name, pos: e.pos }));
  const durationsMs = state.frames.map((e) => e.durationMs);
  const pingpong = PING.has(state.direction);
  mutateFor(
    root,
    ctx.doc.id,
    actionId,
    checkoutOf(root, ctx.target),
    (draft) => {
      const action = findAction(draft, actionId);
      const clean = action.artifacts?.clean;
      const recipe = selectionRecipe({
        cleanHash: clean.recipeHash,
        selectedSourceFrames: frames,
        pingpong,
        events,
        durationsMs,
      });
      const recipeHash = hashRecipe(recipe);
      const savedAt = ctx.now();
      const doc = { version: SELECTION_VERSION, takeId, fps, recipe, recipeHash, savedAt };
      putSelection(root, draft, ctx.doc.id, actionId, doc);
      action.artifacts = {
        ...action.artifacts,
        selection: { recipeHash, frameCount: frames.length, dependsOn: clean.recipeHash, fps },
      };
      action.updatedAt = savedAt;
      draft.canvas = { ...draft.canvas, ...storeCanvasOf(ctx.doc) };
    },
    { now: ctx.now, target: ctx.target },
  );
}

/**
 * spriteToStore(storeRoot, doc, bundleRoot, { checkoutId, now }) → { characterId, missingSources }
 * `bundleRoot` is the checkout holding the record's bundle (its frames and copied sources).
 */
export function spriteToStore(storeRoot, doc, bundleRoot, opts = {}) {
  const { checkoutId, now = () => new Date().toISOString() } = opts;
  validateSprite(doc);
  const ctx = {
    doc,
    now,
    bundleRoot: resolve(bundleRoot),
    bundleDir: bundlePaths(bundleRoot, doc.id).abs,
    target: checkoutId ? { checkoutId } : undefined,
    missingSources: new Set(),
  };
  checkoutOf(storeRoot, ctx.target); // BAD_ID for a malformed checkout id, before any write
  ensureCharacter(storeRoot, doc, now);
  for (const state of doc.states) {
    const actionId = ensureAction(storeRoot, doc, state, now);
    putStateSelection(storeRoot, ctx, state, actionId, loadTake(storeRoot, ctx, state, actionId));
  }
  return { characterId: doc.id, missingSources: [...ctx.missingSources] };
}
