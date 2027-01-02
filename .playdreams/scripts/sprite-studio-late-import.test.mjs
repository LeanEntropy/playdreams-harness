// The real import of a paid video (ffmpeg, background removal, frames) and the choice of the take: what
// sprite-studio-take-choice.test.mjs proves about the rule, proven here through defaultImportFn.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { paidProject } from "./playdreams-mcp/studio-paid-testkit.mjs";
import { defaultImportFn } from "./sprite-studio-generate-run.mjs";
import { createJobRecord, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { recleanTake } from "./sprite-studio-reclean.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { choiceNow } from "./sprite-studio-take-choice.mjs";
import { takeLocator } from "./sprite-studio-take-run.mjs";
import { allocateTake, approveTake, recordClean } from "./sprite-studio-takes.mjs";

const A = { characterId: "goblin", actionId: "walk" };
const ffmpeg = ffmpegPreflight();
const skip = ffmpeg.ok ? false : `ffmpeg: ${ffmpeg.reason}`;
const actionOf = (root) => readCharacter(root, "goblin").actions.find((a) => a.id === "walk");
const rev = (root) => readCharacter(root, "goblin").rev;

/** One second of a green box on magenta, as a provider would deliver it. */
function clip() {
  const file = join(makeTempDir("late-clip-"), "clip.mp4");
  const box = "drawbox=x=100:y=40:w=50:h=70:color=green:t=fill,format=yuv420p";
  const src = ["-f", "lavfi", "-i", "color=0xFF00FF:s=256x144:r=4:d=1", "-vf", box];
  execFileSync(ffmpeg.bin, ["-loglevel", "error", "-y", ...src, file]);
  return file;
}

/** A take whose job was sent while `choiceAtSend` was chosen. */
function sent(root, operationId, choiceAtSend) {
  const { takeId } = allocateTake(root, A.characterId, A.actionId);
  const ids = { ...A, takeId };
  mkdirSync(paths(root).takeDir(...Object.values(ids)), { recursive: true });
  const locator = takeLocator(root, ids);
  createJobRecord(root, { itemId: takeId, operationId, estimatedUsd: 0, reservedUsd: 0, locator });
  patchJobRecord(root, takeId, { choiceAtSend }, { locator });
  return ids;
}
const user = (root) => {
  const { takeId } = allocateTake(root, A.characterId, A.actionId);
  recordClean(root, A.characterId, A.actionId, takeId, {
    ...{ recipeHash: "a".repeat(64), frameCount: 8 },
  });
  return takeId;
};

test("a video that arrives late keeps the user's choice, and can be approved", {
  skip,
}, async () => {
  const { store } = paidProject();
  const late = sent(store, "op_1", choiceNow(store, A, null));
  const mine = user(store);
  const before = actionOf(store);
  const out = await defaultImportFn(store, late, { clipPath: clip() });
  assert.equal(out.keptTake, mine);
  assert.equal(out.cleanCount, 4);
  assert.deepEqual(actionOf(store), before);
  approveTake(store, ...Object.values(late), { ifMatchRev: rev(store) });
  assert.equal(actionOf(store).selectedTake, late.takeId);
});

test("a new background removal is a choice: the next take of the batch leaves it", {
  skip,
}, async () => {
  const { store } = paidProject();
  const none = choiceNow(store, A, null);
  const [first, second] = [sent(store, "op_1", none), sent(store, "op_1", none)];
  const clipPath = clip();
  assert.equal((await defaultImportFn(store, first, { clipPath })).keptTake, undefined);
  assert.equal(actionOf(store).selectedTake, first.takeId, "chosen by itself");
  recleanTake(store, {
    ...first,
    key: { r: 255, g: 0, b: 255, tolerance: 40 },
    ifMatchRev: rev(store),
  });
  const out = await defaultImportFn(store, second, { clipPath });
  assert.equal(out.keptTake, first.takeId);
  assert.equal(actionOf(store).selectedTake, first.takeId);
});
