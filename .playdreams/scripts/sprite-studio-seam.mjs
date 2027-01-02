// The suggested loop: score every candidate window's wrapped seam and offer the best one. Read-only
// compute over a take's CLEAN frames — no mutation, no money, no filesystem path on the wire. The
// seam metric itself lives in the browser-safe seam-core.js so the server and the live readout agree.
import { readFileSync } from "node:fs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { decodePng } from "./png-codec.mjs";
import { premultipliedMad } from "./sprite-studio-assets/seam-core.js";
import { revFor, viewFor } from "./sprite-studio-checkout-state.mjs";
import { cleanDirOf } from "./sprite-studio-clean-sets.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

export const MIN_LOOP = 2; // a loop needs two frames to have a wrap at all
export const SUGGEST_STRIDES = [1, 2, 3]; // 24 / 12 / 8 fps decimation of a fixed source rate
export const SUGGEST_TARGETS = [8, 12, 16]; // the loop lengths the sheet grid is built around
export const SUGGEST_COUNT_PENALTY = 0.01; // score added per frame of distance from the nearest target

// Pure seam of ONE ordered loop (spec §6.8): the MAD between its last and its first frame. `frames`
// is indexed by clean-frame number minus one — `frames[n-1] = { width, height, data }` (flat RGBA);
// `order` is the 1-based play order. Fewer than two frames has no wrap and scores 0. A named frame
// that is not loaded, or a size mismatch across the wrap (a corrupt take), is an error, never a 0.
export function seamScore(frames, order) {
  if (!Array.isArray(order) || order.length < MIN_LOOP) return 0;
  const first = frames[order[0] - 1];
  const last = frames[order[order.length - 1] - 1];
  if (!first || !last)
    throw new StoreError("BAD_FRAME", "the seam order names a frame that is not loaded");
  if (first.width !== last.width || first.height !== last.height)
    throw new StoreError("SEAM_MISMATCH", "clean frames differ in size; the take is corrupt");
  return premultipliedMad(last.data, first.data);
}

const distanceToTarget = (count, targets) => Math.min(...targets.map((t) => Math.abs(count - t)));

// Search every (in, out, stride) window near the target lengths and return the best by seam, lightly
// penalised for straying from 8/12/16 frames. Deterministic: strides then counts then start, ascending,
// and a strict improvement keeps the FIRST of any tie (so an exact-target, earliest window wins). The
// returned `score` is the raw seam of the chosen loop, penalty excluded. Fewer than two clean frames
// has nothing to loop -> { order: [], score: null }.
export function suggestLoop(frames, opts = {}) {
  const strides = opts.strides ?? SUGGEST_STRIDES;
  const targets = opts.targets ?? SUGGEST_TARGETS;
  const penalty = opts.countPenalty ?? SUGGEST_COUNT_PENALTY;
  const n = frames.length;
  if (n < MIN_LOOP) return { order: [], score: null };
  const maxCount = Math.min(Math.max(...targets) + 2, n);
  const seamCache = new Map(); // "first:last" -> raw seam, so equal endpoints are scored once
  const seamOf = (first, last) => {
    const key = `${first}:${last}`;
    let m = seamCache.get(key);
    if (m === undefined) {
      m = seamScore(frames, [first, last]);
      seamCache.set(key, m);
    }
    return m;
  };
  let best = null;
  for (const stride of strides)
    for (let count = MIN_LOOP; count <= maxCount; count++) {
      const span = (count - 1) * stride;
      const dist = distanceToTarget(count, targets);
      for (let first = 1; first + span <= n; first++) {
        const seam = seamOf(first, first + span);
        const ranked = seam + dist * penalty;
        if (best && ranked >= best.ranked) continue;
        const order = [];
        for (let k = 0; k < count; k++) order.push(first + k * stride);
        best = { ranked, seam, order };
      }
    }
  return best ? { order: best.order, score: best.seam } : { order: [], score: null };
}

// Decode a take's clean frames off disk, in index order, for scoring. Absence of the take (or a wrong
// id) is NOT_FOUND; a frame that will not decode is BAD_FRAME — the two facts stay apart. Zero clean
// frames returns an empty array, which suggestLoop reads as "nothing to suggest", not an error.
export function loadCleanFrames(root, { characterId, actionId, takeId, checkoutId }) {
  // `checkoutId`: that checkout's clean set and If-Match rev (plan 2026-11-18 §9.6).
  const doc = viewFor(root, readCharacter(root, characterId), checkoutId);
  const action = findAction(doc, actionId);
  if (!action.takes.includes(takeId)) throw new StoreError("NOT_FOUND", `no take "${takeId}"`);
  const dir = cleanDirOf(root, characterId, actionId, takeId, action.artifacts?.clean);
  const frames = [];
  for (const path of listFrames(dir)) {
    try {
      frames.push(decodePng(readFileSync(path)));
    } catch {
      throw new StoreError("BAD_FRAME", `a clean frame of "${takeId}" will not decode`);
    }
  }
  return { rev: revFor(doc, actionId), frames };
}
