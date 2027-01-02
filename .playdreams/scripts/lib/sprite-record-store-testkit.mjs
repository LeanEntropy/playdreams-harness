// Store fixtures for the store <-> record suite (plan 2026-11-20 S2): a take built from a clip held
// in the store, a selection save in any checkout, and a two-action character. Not a *.test.mjs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addAction } from "../sprite-studio-actions.mjs";
import { revFor, viewFor } from "../sprite-studio-checkout-state.mjs";
import { writeFrameFolder } from "../sprite-studio-fixture.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { hashRecipe } from "../sprite-studio-recipes.mjs";
import { saveSelection } from "../sprite-studio-selection.mjs";
import { createCharacter, readCharacter } from "../sprite-studio-store-core.mjs";
import {
  allocateTake,
  importCleanRecipe,
  recordClean,
  writeTakeRecord,
} from "../sprite-studio-takes.mjs";
import { MAGENTA_PROMPT_SUFFIX } from "../video-providers/prompt-suffix.mjs";
import { sha } from "./sprite-record-testkit.mjs";
import { makeRepo, NOW } from "./sprite-studio-take-fixture.mjs";

export const C = "sparrow";

/** One take from a clip held in the store: clean frames, a take record, the clean pointer. */
export function clipTake(root, { actionId, count, size, record, clip, target }) {
  try {
    readCharacter(root, C);
  } catch {
    createCharacter(root, { id: C, displayName: "Café sparrow", kind: "character" }, { now: NOW });
  }
  if (!readCharacter(root, C).actions.some((a) => a.id === actionId))
    addAction(root, C, { actionId, label: actionId, kind: "loop", now: NOW });
  const { takeId } = allocateTake(root, C, actionId, { now: NOW });
  const p = paths(root);
  const ids = [C, actionId, takeId];
  writeFrameFolder(p.frameSetDir(...ids, "raw"), count, { size });
  writeFrameFolder(p.frameSetDir(...ids, "clean"), count, { size });
  writeFileSync(join(p.takeDir(...ids), "clip.mp4"), clip);
  const recipe = importCleanRecipe({ source: "x", sourceSha: sha(clip), cleaner: null });
  const recipeHash = hashRecipe(recipe);
  writeTakeRecord(root, ...ids, {
    takeId,
    characterId: C,
    actionId,
    rawCount: count,
    cleanCount: count,
    cleanRecipe: recipe,
    cleanRecipeHash: recipeHash,
    createdAt: NOW(),
    ...record,
  });
  recordClean(root, ...ids, { recipeHash, frameCount: count, now: NOW, target });
  return { takeId, recipeHash };
}

export function select(root, actionId, takeId, sel, target) {
  const view = viewFor(root, readCharacter(root, C), target?.checkoutId);
  return saveSelection(root, {
    characterId: C,
    actionId,
    takeId,
    pingpong: false,
    ifMatchRev: revFor(view, actionId),
    now: NOW,
    target,
    ...sel,
  });
}

export const FLY_CLIP = Buffer.from("fly-clip-bytes");
export const GENERATED = {
  kind: "take",
  request: {
    prompt: `a sparrow flaps, ${MAGENTA_PROMPT_SUFFIX}`,
    negativePrompt: "blur",
    seed: 7,
    durationSec: 5,
    resolution: "720p",
    aspectRatio: "9:16",
  },
  provenanceMeta: { providerId: "fal", modelId: "wan-2.5" },
  providerJobId: "req-1",
  estimatedUsd: 0.1,
  billing: { actualUsd: 0.13 },
  sourceFps: 30,
};

export function twoActionStore(prefix) {
  const { repo, root } = makeRepo(prefix);
  const fly = clipTake(root, {
    actionId: "fly",
    count: 4,
    size: 32,
    clip: FLY_CLIP,
    record: GENERATED,
  });
  select(root, "fly", fly.takeId, {
    frames: [1, 2, 2, 3],
    fps: 12,
    pingpong: true,
    events: [{ name: "flap", pos: 2 }],
  });
  const land = clipTake(root, {
    actionId: "land",
    count: 3,
    size: 24,
    clip: Buffer.from("land-clip"),
    record: {
      source: "imported-video",
      sourceFps: 24,
      clip: { file: "clip.mp4", sha256: sha(Buffer.from("land-clip")), width: 720, height: 1280 },
      lineage: { from: "gallery", artId: "a-land", path: "art/ui/wip/land.mp4" },
    },
  });
  select(root, "land", land.takeId, { frames: [3, 1], fps: 24, durationsMs: [20, 30] });
  return { repo, root, fly, land };
}
