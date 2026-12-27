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
import { recordGenerated } from "./sprite-studio-take-choice.mjs";
import { advanceTake } from "./sprite-studio-take-run.mjs";
import { RUNNING_WAIT_MS } from "./sprite-studio-take-wait.mjs";
import { importCleanRecipe } from "./sprite-studio-takes.mjs";

const isoNow = () => new Date().toISOString();
const SLEEP_MS = 2000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A take still worth polling. Anything else — terminal, unresolved-manual, or owned by another
// runner — is dropped from the loop.
const POLLABLE = new Set(["submitting", "submitted", "running", "downloading"]);

// The takes a loop of this process is polling, so the resume sweep starts no second one.
const driven = new Set();
const driveKey = (root, ids) => [root, ids.characterId, ids.actionId, ids.takeId].join("|");
export const isDriven = (root, ids) => driven.has(driveKey(root, ids));

/**
 * Advance each take until it leaves the pollable set. `idsList` is `{characterId,actionId,takeId}`.
 * `deps` is the advanceTake bundle (provider, ctx, importFn, …). Fire-and-forget in production;
 * a test injects `sleepFn` and a fast clock. Every failure is logged and drops that take, never
 * throws out of the loop. After an error a take waits as long as its record says; when the trouble
 * lasts, the loop leaves it to the studio's sweep (sprite-studio-paid-resume.mjs).
 */
export async function driveTakes(root, idsList, deps, opts = {}) {
  const { maxRounds = 600, delayMs = RUNNING_WAIT_MS, firstWaitMs = 0 } = opts;
  const { sleepFn = sleep, clock = Date.now, record, paid } = opts;
  const pending = new Map(idsList.map((ids) => [ids.takeId, { ids, wait: firstWaitMs }]));
  for (const { ids } of pending.values()) driven.add(driveKey(root, ids));
  const drop = (takeId) => {
    driven.delete(driveKey(root, pending.get(takeId).ids));
    pending.delete(takeId);
  };
  const leaveAll = () => [...pending.keys()].forEach(drop);
  const start = clock();
  // One `tool-run` row per take THIS runner drove to an end (plan Wave 2.1). Never for a take another
  // runner owns or one already terminal on arrival (a recovery revisit) — that run was counted then.
  const done = (fields) =>
    (record ?? recordToolRun)({
      name: "sprite-studio-take",
      durationMs: clock() - start,
      ...fields,
    });
  // Sleeps in short pieces, so a closing host is noticed. False when it closes.
  const sleepUntilDue = async () => {
    const least = Math.min(...[...pending.values()].map((p) => p.wait));
    for (let left = least; left > 0; left -= SLEEP_MS) {
      if (paid?.closing) return false;
      await sleepFn(Math.min(left, SLEEP_MS));
    }
    for (const p of pending.values()) p.wait -= least;
    return !paid?.closing;
  };
  for (let round = 0; round < maxRounds && pending.size > 0; round++) {
    if (!(await sleepUntilDue())) return leaveAll(); // the next host goes on from the saved job number
    for (const [takeId, p] of [...pending]) {
      if (p.wait > 0) continue;
      if (paid?.closing) return leaveAll();
      let out;
      try {
        const step = () => advanceTake(root, p.ids, deps); // free, and the next host can repeat it
        out = await (paid ? paid.poll(step) : step());
      } catch (e) {
        console.error(`[sprite-studio] driveTakes advance failed for ${takeId}: ${e.message}`);
        drop(takeId);
        done({ outcome: "fail", failReason: reasonOfError(e) });
        continue;
      }
      p.wait = Math.max(delayMs, out?.waitMs ?? 0);
      const keepPolling =
        out?.rescheduled === true || (out?.jobState && POLLABLE.has(out.jobState) && !out.done);
      if (out?.handOver) drop(takeId);
      else if (!keepPolling || TERMINAL.has(out?.jobState) || out?.action) {
        drop(takeId);
        const fields = takeRunFields(out);
        if (fields) done(fields);
      }
    }
  }
  for (const _ of pending.values()) done({ outcome: "other", failReason: "poll-rounds-exhausted" });
  leaveAll();
}

// A take's end state -> tool-run fields, or null when this runner did not drive it to that end.
export function takeRunFields(out) {
  if (out?.done || out?.again || out?.action === "owned-elsewhere") return null;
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
  // `target`: the job's checkout, so the auto-select never lands in main for a linked job.
  const { keptTake } = recordGenerated(root, ids, { recipe, cleanCount, now, target });
  return {
    ...{ extracted: true, rawCount: rawPaths.length, cleanCount },
    ...(keptTake ? { keptTake } : {}),
  };
}
