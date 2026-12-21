// The in-process poll loop that advances submitted video takes to a terminal state, and the DEFAULT
// extraction seam Task 9 left injected. driveTakes is fire-and-forget from the endpoint (the browser
// polls GET job for state); a test awaits it with an injected clock and a stub provider. The default
// importFn reuses the EXISTING console extraction pipeline (ffmpeg → windowed clean → recordClean),
// the same functions the uploaded-clip path uses (§5.5) — it builds NO new extraction path, only
// runs the shared one against the clip onSucceeded already downloaded into the take directory.

import { mkdirSync } from "node:fs";
import { deriveFfprobeBin, parseProbeJson, probeArgs, sha256File } from "./footage-sweep.mjs";
import { extractFrames, ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { DEFAULT_KEY } from "./jen-frames-matte.mjs";
import { DEFAULT_MAXDIM, decodeOne } from "./jen-video-to-frames.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { reasonOfError, recordToolRun } from "./lib/pipeline-event.mjs";
import { assertLive, checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { cleanWindowed } from "./sprite-studio-clean-windowed.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { TERMINAL } from "./sprite-studio-jobs.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import { advanceTake } from "./sprite-studio-take-run.mjs";
import { importCleanRecipe, recordClean } from "./sprite-studio-takes.mjs";

const isoNow = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A take still worth polling. Anything else — terminal, unresolved-manual, or owned by another
// runner — is dropped from the loop.
const POLLABLE = new Set(["submitting", "submitted", "running", "downloading"]);

/**
 * Advance each take until it leaves the pollable set. `idsList` is `{characterId,actionId,takeId}`.
 * `deps` is the advanceTake bundle (provider, ctx, importFn, …). Fire-and-forget in production;
 * a test injects `sleepFn` and a fast clock. Every failure is logged and drops that take, never
 * throws out of the loop.
 */
export async function driveTakes(root, idsList, deps, opts = {}) {
  const { maxRounds = 600, delayMs = 2000, sleepFn = sleep, clock = Date.now, record } = opts;
  const pending = new Map(idsList.map((ids) => [ids.takeId, ids]));
  const start = clock();
  // One `tool-run` row per take THIS runner drove to an end (plan Wave 2.1). Never for a take another
  // runner owns or one already terminal on arrival (a recovery revisit) — that run was counted then.
  const done = (fields) =>
    (record ?? recordToolRun)({
      name: "sprite-studio-take",
      durationMs: clock() - start,
      ...fields,
    });
  for (let round = 0; round < maxRounds && pending.size > 0; round++) {
    for (const [takeId, ids] of [...pending]) {
      let out;
      try {
        out = await advanceTake(root, ids, deps);
      } catch (e) {
        console.error(`[sprite-studio] driveTakes advance failed for ${takeId}: ${e.message}`);
        pending.delete(takeId);
        done({ outcome: "fail", failReason: reasonOfError(e) });
        continue;
      }
      const keepPolling =
        out?.rescheduled === true || (out?.jobState && POLLABLE.has(out.jobState) && !out.done);
      if (!keepPolling || TERMINAL.has(out?.jobState) || out?.action) {
        pending.delete(takeId);
        const fields = takeRunFields(out);
        if (fields) done(fields);
      }
    }
    if (pending.size > 0) await sleepFn(delayMs);
  }
  for (const _ of pending.values()) done({ outcome: "other", failReason: "poll-rounds-exhausted" });
}

// A take's end state -> tool-run fields, or null when this runner did not drive it to that end.
export function takeRunFields(out) {
  if (out?.done || out?.action === "owned-elsewhere") return null;
  if (out?.jobState === "succeeded") return { outcome: "ok" };
  if (out?.jobState === "failed") return { outcome: "fail", failReason: "failed" };
  const reason = out?.action ?? out?.jobState ?? "unknown";
  return { outcome: "other", failReason: String(reason) };
}

function probeVideo(video, preflight) {
  return parseProbeJson(
    execFileSync(deriveFfprobeBin(preflight.bin), probeArgs(video), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }),
  );
}

/**
 * The default importFn passed to advanceTake: extract the finished clip into the take's raw/ and
 * clean/ frames and record the clean artifact, so a generated take becomes pickable frames exactly
 * as an uploaded clip does. Reuses ffmpeg extraction + the windowed clean pass + recordClean — the
 * one shared pipeline. Runs only where ffmpeg is present; a test/scenario injects a lighter seam.
 */
export async function defaultImportFn(root, ids, { clipPath, now = isoNow, target } = {}) {
  const { characterId, actionId, takeId } = ids;
  // The job's checkout vanished: refuse before extracting (the paid clip stays on record).
  if (checkoutOf(root, target)) assertLive(target);
  const p = paths(root);
  const preflight = ffmpegPreflight();
  if (!preflight.ok) throw new StoreError("NO_FFMPEG", `${preflight.reason}. ${preflight.hint}`);
  const probe = probeVideo(clipPath, preflight);
  const fps = probe.avgFrameRate;
  if (!(fps > 0)) throw new StoreError("BAD_FIELD", "the generated clip reported no frame rate");
  const rawDir = p.frameSetDir(characterId, actionId, takeId, "raw");
  const cleanDir = p.frameSetDir(characterId, actionId, takeId, "clean");
  mkdirSync(rawDir, { recursive: true });
  mkdirSync(cleanDir, { recursive: true });
  const rawPaths = extractFrames({ video: clipPath, fps, outDir: rawDir, preflight });
  if (rawPaths.length === 0)
    throw new StoreError("BAD_FIELD", "ffmpeg extracted no frames from the generated clip");
  const cleaner = {
    keepAll: false,
    maxdim: DEFAULT_MAXDIM,
    autocrop: true,
    key: { ...DEFAULT_KEY },
  };
  const { cleanCount } = cleanWindowed(rawPaths, {
    decode: decodeOne,
    outDir: cleanDir,
    options: cleaner,
  });
  const recipe = importCleanRecipe({
    source: "generated-video",
    sourceSha: sha256File(clipPath),
    cleaner,
  });
  recordClean(root, characterId, actionId, takeId, {
    recipeHash: hashRecipe(recipe),
    frameCount: cleanCount,
    now,
    target, // the job's checkout: the auto-select never lands in main for a linked job
  });
  return { extracted: true, rawCount: rawPaths.length, cleanCount };
}
