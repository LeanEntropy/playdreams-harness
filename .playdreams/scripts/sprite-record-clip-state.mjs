// "Add state from clip" (plan 2026-11-20 §6.2, §6.6, S7): a Gallery clip becomes a new state of a
// sprite. The clip is resolved through the registry (never a path from the request), a new store
// action is named after the state, and the clip is extracted at `sampledFps` by the SAME queued
// importer an upload uses (read in place, lineage recorded). The state's in/out ride on the action
// (`spriteState.clip`), so finishing needs only the action: the frames whose time lies between in
// and out become the selection, and the store is saved into the record in the tab's edit target.

import { clipSource } from "./sprite-record-clip-link.mjs";
import { finishResample } from "./sprite-record-clip-resample.mjs";
import { bundlePaths } from "./sprite-record-io.mjs";
import { nativeSampling } from "./sprite-record-resample.mjs";
import { storeFps } from "./sprite-record-store.mjs";
import { saveFromStore } from "./sprite-record-workspace.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { checkoutOf, revFor, viewFor } from "./sprite-studio-checkout-state.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { enqueueImport, readUploadStatus } from "./sprite-studio-import-queue.mjs";
import { MAX_FRAMES, saveSelection } from "./sprite-studio-selection.mjs";
import { createCharacter, mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction, readTakeRecord } from "./sprite-studio-takes.mjs";

const KIND_OF_EXT = { ".mp4": "mp4", ".mov": "mp4", ".webm": "webm" };
const EPS = 1e-6;
const fail = (code, message, status) => {
  const e = new StoreError(code, message);
  if (status) e.status = status;
  throw e;
};
const slug = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 56)
    .replace(/-+$/, "");
const nameOf = (rel) => {
  const parts = String(rel).split("/");
  const leaf = parts.at(-1).replace(/\.[^.]+$/, "");
  return leaf === "clip" && parts.length > 1 ? parts.at(-2) : leaf;
};

function character(storeRoot, id, { create, now }) {
  try {
    return readCharacter(storeRoot, id);
  } catch (e) {
    if (e.code !== "NOT_FOUND" || !create) throw e;
  }
  createCharacter(storeRoot, { id, displayName: id, kind: "character" }, { now });
  return readCharacter(storeRoot, id);
}

function uniqueState(doc, wanted) {
  const taken = new Set(doc.actions.map((a) => (a.spriteState?.name ?? a.id).toLowerCase()));
  let name = String(wanted).trim().slice(0, 120) || "state";
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${String(wanted).slice(0, 110)}-${n}`;
  const ids = new Set(doc.actions.map((a) => a.id));
  const base = slug(name) || "state";
  let actionId = base;
  for (let n = 2; ids.has(actionId) || !ID_RE.test(actionId); n++) actionId = `${base}-${n}`;
  return { name, actionId };
}

/**
 * addClipState(ctx, { characterId, clipId, name?, inSec?, outSec?, sampledFps? }, { target,
 * create, rate }) → { characterId, actionId, state, uploadId, sampledFps }. `create` makes the
 * character when the store has none; `rate(meta)` picks the extraction fps when none is given.
 */
export function addClipState(ctx, body, { target = null, create = false, rate = null } = {}) {
  const clip = clipSource(
    ctx,
    { id: body.clipId, inSec: body.inSec, outSec: body.outSec, sampledFps: body.sampledFps },
    { probe: ctx.deps?.probeVideo },
  );
  const fps =
    body.sampledFps ??
    rate?.(clip) ??
    clip.fps ??
    fail("BAD_FIELD", "the clip has no known frame rate: give sampledFps");
  if (!(fps > 0 && fps <= 60)) fail("BAD_FIELD", "sampledFps must be above 0 and at most 60");
  const characterId = body.characterId ?? slug(nameOf(clip.path));
  if (!ID_RE.test(String(characterId))) fail("BAD_ID", "characterId is not a store id");
  const doc = character(ctx.root, characterId, { create, now: ctx.now });
  const { name, actionId } = uniqueState(doc, body.name ?? nameOf(clip.path));
  addAction(ctx.root, characterId, { actionId, label: name, kind: "loop", now: ctx.now });
  const ext = clip.path.slice(clip.path.lastIndexOf(".")).toLowerCase();
  const enqueue = ctx.deps?.enqueueImport ?? enqueueImport;
  const { uploadId } = enqueue(
    ctx,
    {
      characterId,
      actionId,
      sourcePath: clip.abs,
      kind: KIND_OF_EXT[ext],
      lineage: { from: "gallery", artId: clip.artId, path: clip.path },
      fps,
      target: checkoutOf(ctx.root, target),
    },
    ctx.importDeps,
  );
  mutateCharacter(
    ctx.root,
    characterId,
    (draft) => {
      findAction(draft, actionId).spriteState = {
        name,
        direction: "forward",
        fps: storeFps(fps),
        repeat: null,
        pivot: null,
        clip: { uploadId, inSec: clip.inSec, outSec: clip.outSec, sampledFps: fps },
      };
    },
    { now: ctx.now },
  );
  return { characterId, actionId, state: name, uploadId, sampledFps: fps };
}

const pendingOf = (storeRoot, characterId, actionId) => {
  const action = findAction(readCharacter(storeRoot, characterId), actionId);
  return { action, clip: action.spriteState?.clip ?? null };
};

/** The state's extraction progress: the queue's status ({ state, raw, clean, total, takeId, error }). */
export function clipStateStatus(ctx, { characterId, actionId }) {
  const { clip } = pendingOf(ctx.root, characterId, actionId);
  if (!clip?.uploadId) return { state: "none" };
  const reader = ctx.deps?.readUploadStatus ?? readUploadStatus;
  return {
    ...(reader(ctx.root, clip.uploadId) ?? { state: "queued" }),
    inSec: clip.inSec,
    outSec: clip.outSec,
    sampledFps: clip.sampledFps,
  };
}

/** Clean-frame numbers whose time (n - 1) / fps lies between in and out (at most 1024). */
export function framesBetween(count, fps, inSec, outSec) {
  const out = [];
  for (let n = 1; n <= count && out.length < MAX_FRAMES; n++) {
    const t = (n - 1) / fps;
    if (t + EPS >= inSec && t - EPS <= outSec) out.push(n);
  }
  return out;
}

/**
 * finishClipState(ctx, { characterId, actionId }, target) → the record save { path, rev, changed }
 * plus { frames }: once the extraction is done, the in/out frames become the action's selection.
 */
export function finishClipState(ctx, { characterId, actionId }, target) {
  const status = clipStateStatus(ctx, { characterId, actionId });
  if (status.state !== "done") fail("NOT_READY", `the clip is still ${status.state}`, 409);
  const view = viewFor(
    ctx.root,
    readCharacter(ctx.root, characterId),
    checkoutOf(ctx.root, target),
  );
  const action = findAction(view, actionId);
  const clean = action.artifacts?.clean;
  if (!clean?.takeId) fail("NOT_READY", "the clip has no clean frames yet", 409);
  const rec = readTakeRecord(ctx.root, characterId, actionId, clean.takeId);
  const fps = rec?.sourceFps ?? status.sampledFps;
  if (action.spriteState?.clip?.resample)
    return finishResample(ctx, { characterId, actionId, view, action, clean, fps }, target);
  const frames = framesBetween(
    clean.frameCount,
    fps,
    status.inSec ?? 0,
    status.outSec ?? Number.POSITIVE_INFINITY,
  );
  if (frames.length < 2) fail("BAD_FIELD", "fewer than two frames lie between in and out");
  saveSelection(ctx.root, {
    characterId,
    actionId,
    takeId: clean.takeId,
    frames,
    fps: action.spriteState?.fps ?? storeFps(fps),
    pingpong: false,
    ifMatchRev: revFor(view, actionId),
    now: ctx.now,
    target,
  });
  return { ...saveFromStore(ctx, { characterId }, target), frames: frames.length };
}

/**
 * stateFromClip(ctx, { clipId, characterId?, name?, inSec?, outSec?, sampledFps? }, { target }) →
 * 202 { characterId, actionId, state, uploadId, sampledFps, jsonRel }: picking a clip opens the
 * sprite editor at once (§6.6). No character → a new sprite named after the clip. Extraction runs at
 * the clip's native fps capped at 60; a clip whose native frame count passes 1024, picked with no
 * in/out and no rate, is refused with CLIP_TOO_LONG and the prefilled in/out for the modal.
 */
export function stateFromClip(ctx, body, { target }) {
  const asked =
    body.inSec !== undefined || body.outSec !== undefined || body.sampledFps !== undefined;
  const rate = (clip) => {
    const s = nativeSampling(clip);
    if (s.overLong && !asked) {
      const e = new StoreError(
        "CLIP_TOO_LONG",
        `the clip has ${s.frames} frames at ${s.fps} fps; choose in/out or a lower rate`,
      );
      e.status = 409;
      e.detail = s;
      throw e;
    }
    return s.fps;
  };
  const out = addClipState(ctx, body, { target, create: true, rate });
  return { ...out, jsonRel: bundlePaths(".", out.characterId).json };
}
