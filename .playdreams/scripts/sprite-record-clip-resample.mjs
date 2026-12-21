// "Re-sample at N fps" (plan 2026-11-20 §6.6, S8): re-extract a clip state's take in place, from the
// clip the take kept, at a new rate through the same queued importer, under the record's If-Match.
// The selection is snapshotted when the re-sample starts; when the new take lands it is remapped by
// time (sprite-record-resample.mjs) — every frame whose time has no frame at the new rate is
// reported — and the record is saved into the tab's edit target.
import { join } from "node:path";
import { bundlePaths, readSprite } from "./sprite-record-io.mjs";
import { remapSelection } from "./sprite-record-resample.mjs";
import { saveFromStore } from "./sprite-record-workspace.mjs";
import { checkoutOf, revFor, viewFor } from "./sprite-studio-checkout-state.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { enqueueImport } from "./sprite-studio-import-queue.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { FPS_MAX, readSelection, saveSelection } from "./sprite-studio-selection.mjs";
import { mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction, readTakeRecord } from "./sprite-studio-takes.mjs";

const KIND_OF_EXT = { ".mp4": "mp4", ".mov": "mp4", ".webm": "webm" };
const fail = (code, message, status) => {
  const e = new StoreError(code, message);
  if (status) e.status = status;
  throw e;
};

/** Where the take's clip came from, so the re-extracted take keeps naming the same source. */
function lineageOf(take) {
  if (take?.lineage?.from === "gallery")
    return { from: "gallery", artId: take.lineage.artId ?? null, path: take.lineage.path };
  const entry = take?.sprite?.sourceEntry;
  if (entry && !entry.local)
    return { from: "gallery", artId: entry.artId ?? null, path: entry.path };
  return null;
}

/**
 * A frame number's clip time in the take: clip order for an extracted take; for a take loaded from
 * a record (frames numbered in pool order), the pool entry's recorded `from` time.
 */
function timeOfIn(take, fps) {
  const pool = take?.sprite?.pool;
  if (!pool) return null;
  const ids = Object.keys(pool);
  return (n) => {
    const from = pool[ids[n - 1]]?.from;
    if (Number.isFinite(from?.timeSec)) return from.timeSec;
    return Number.isInteger(from?.index) ? from.index / fps : null;
  };
}

/**
 * resampleState(ctx, { characterId, actionId, fps, ifMatchRev }, target) → 202 { characterId,
 * actionId, uploadId, fps }. `ifMatchRev` must equal the record's rev in `target`.
 */
export function resampleState(ctx, { characterId, actionId, fps, ifMatchRev }, target) {
  assertId(characterId, "characterId");
  assertId(actionId, "actionId");
  if (!Number.isInteger(fps) || fps < 1 || fps > FPS_MAX)
    fail("BAD_FIELD", `fps must be a whole number from 1 to ${FPS_MAX}`);
  if (ifMatchRev == null) fail("BAD_FIELD", "re-sampling needs If-Match: <the record's rev>");
  const { doc } = readSprite(target.root, bundlePaths(target.root, characterId).json);
  if (doc.rev !== ifMatchRev)
    fail("REVISION_CONFLICT", `the sprite is at rev ${doc.rev}, not ${ifMatchRev}`, 409);
  const checkoutId = checkoutOf(ctx.root, target);
  const view = viewFor(ctx.root, readCharacter(ctx.root, characterId), checkoutId);
  const action = findAction(view, actionId);
  const takeId =
    action.artifacts?.clean?.takeId ?? fail("NOT_READY", "this state has no frames yet", 409);
  const sel =
    readSelection(ctx.root, { characterId, actionId, spriteSet: view, checkoutId }) ??
    fail("NOT_READY", "this state has no selection yet", 409);
  const take = readTakeRecord(ctx.root, characterId, actionId, takeId);
  const file =
    take?.clip?.file ??
    fail("NO_CLIP", "this state has no source clip on this machine to re-sample", 409);
  const fromFps = take.sourceFps ?? sel.fps;
  const enqueue = ctx.deps?.enqueueImport ?? enqueueImport;
  const { uploadId } = enqueue(
    ctx,
    {
      characterId,
      actionId,
      sourcePath: join(paths(ctx.root).takeDir(characterId, actionId, takeId), file),
      kind: KIND_OF_EXT[file.slice(file.lastIndexOf(".")).toLowerCase()],
      lineage: lineageOf(take),
      fps,
      target: checkoutId,
    },
    ctx.importDeps,
  );
  const times = timeOfIn(take, fromFps);
  const snapshot = {
    frames: sel.frames,
    events: sel.events,
    fps: sel.fps,
    pingpong: sel.pingpong,
    ...(sel.durationsMs ? { durationsMs: sel.durationsMs } : {}),
  };
  mutateCharacter(
    ctx.root,
    characterId,
    (draft) => {
      const a = findAction(draft, actionId);
      const clip = a.spriteState?.clip ?? {};
      const timesSec = times ? snapshot.frames.map((n) => times(n)) : null;
      a.spriteState = {
        ...(a.spriteState ?? { name: actionId }),
        clip: {
          ...clip,
          uploadId,
          sampledFps: fps,
          resample: { fromFps, selection: snapshot, timesSec, ifMatchRev },
        },
      };
    },
    { now: ctx.now },
  );
  return { characterId, actionId, uploadId, fps };
}

/** The re-extracted take landed: the snapshot remapped by time, saved, the record saved. */
export function finishResample(ctx, { characterId, actionId, view, action, clean, fps }, target) {
  const r = action.spriteState.clip.resample;
  const byPos = r.timesSec ? new Map(r.selection.frames.map((n, i) => [n, r.timesSec[i]])) : null;
  const out = remapSelection(r.selection, {
    fromFps: r.fromFps,
    toFps: fps,
    toCount: clean.frameCount,
    timeOf: byPos ? (n) => byPos.get(n) : null,
  });
  if (out.frames.length < 2)
    fail("BAD_FIELD", "fewer than two selected frames map to the new rate", 409);
  saveSelection(ctx.root, {
    characterId,
    actionId,
    takeId: clean.takeId,
    frames: out.frames,
    fps: r.selection.fps,
    pingpong: r.selection.pingpong,
    events: out.events,
    // Two old frames may land on one new frame: each position keeps its own duration, so the
    // record keeps every entry rather than merging them into one hold.
    durationsMs: out.durationsMs ?? out.frames.map(() => Math.round(1000 / r.selection.fps)),
    ifMatchRev: revFor(view, actionId),
    now: ctx.now,
    target,
  });
  const saved = saveFromStore(ctx, { characterId, ifMatchRev: r.ifMatchRev }, target);
  mutateCharacter(
    ctx.root,
    characterId,
    (draft) => {
      const a = findAction(draft, actionId);
      a.spriteState.clip = { ...a.spriteState.clip, resample: null, inSec: null, outSec: null };
    },
    { now: ctx.now },
  );
  return {
    ...saved,
    frames: out.frames.length,
    unmapped: out.unmapped,
    lostEvents: out.lostEvents,
  };
}
