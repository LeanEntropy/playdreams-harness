// The matte review stage (spec §5.10): the owner looks at a take's clean frames — worst frames first,
// each over the checkerboard, with any component that vanished mid-clip flagged — and records ONE of
// three verdicts. The verdict names the clean recipe it was given for, so re-cleaning or a newer take
// voids it — the exact record stageOf() reads.
//
// The three verdicts, each with a legitimate downstream:
//   keyed-accepted — reviewed and accepted as keyed (the M1 verdict)
//   keyed-adjusted — accepted after soft-alpha / despill / component tweaks (the adjustments live in
//                    the clean recipe the re-clean produced; this verdict records that it happened)
//   opaque         — no keyable background; every frame is the subject at full alpha (an EXPLICIT
//                    opaque export, warned about downstream — sprite-studio-sheet records the verdict)
// The verdict vocabulary is imported from recipes.mjs (its single source), so the sheet gate
// (matteReviewOf) and the stage machine (stageOf) can never drift apart.
import { readFileSync } from "node:fs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { decodePng } from "./png-codec.mjs";
import { checkoutOf, mutateFor, viewFor } from "./sprite-studio-checkout-state.mjs";
import { cleanDirOf } from "./sprite-studio-clean-sets.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { assertTakeId } from "./sprite-studio-paths.mjs";
import { MATTE_VERDICTS } from "./sprite-studio-recipes.mjs";
import { matteReport } from "./sprite-studio-soft-matte.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

export { MATTE_VERDICTS };

export function matteReviewOf(action) {
  const clean = action.artifacts?.clean;
  const review = action.artifacts?.matteReview;
  if (!clean || !review) return null;
  if (
    review.takeId !== clean.takeId ||
    review.recipeHash !== clean.recipeHash ||
    !MATTE_VERDICTS.includes(review.verdict)
  )
    return null;
  return review;
}

// The review report for a take's CURRENT clean frames: worst frames first, plus any tracked component
// that vanished mid-clip. Read-only — it decodes the clean set and runs the pure matteReport under the
// CHARACTER's render.matte thresholds (minComponentPx / minPersistenceFrames), which are the review's
// own knobs; they are advisory and may differ from the matte a given take was actually cleaned under.
// A take with no clean frames yields an empty report, never a throw.
export function matteReportFor(root, { characterId, actionId, takeId, checkoutId }) {
  assertTakeId(takeId);
  // `checkoutId`: that checkout's clean set when its pointer names one (sprite-studio-clean-sets.mjs).
  const doc = viewFor(root, readCharacter(root, characterId), checkoutId);
  const action = findAction(doc, actionId); // asserts the action exists (NOT_FOUND otherwise)
  const m = doc.render?.matte ?? {};
  const cleanDir = cleanDirOf(root, characterId, actionId, takeId, action.artifacts?.clean);
  const frames = listFrames(cleanDir).map((p) => {
    const png = decodePng(readFileSync(p));
    return { data: png.data, width: png.width, height: png.height };
  });
  return matteReport(frames, {
    minComponentPx: m.minComponentPx ?? 24,
    minPersistenceFrames: m.minPersistenceFrames ?? 3,
  });
}

export function approveClean(
  root,
  {
    characterId,
    actionId,
    takeId,
    verdict = "keyed-accepted",
    ifMatchRev,
    now = () => new Date().toISOString(),
    target,
  },
) {
  assertTakeId(takeId);
  if (ifMatchRev == null)
    throw new StoreError("BAD_FIELD", "approving clean frames needs If-Match: <rev>");
  if (!MATTE_VERDICTS.includes(verdict))
    throw new StoreError("BAD_FIELD", `verdict must be one of ${MATTE_VERDICTS.join(" | ")}`);
  // The verdict is part of `target`'s selection state (§9.6); absent or w-main is today's.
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
      const review = { takeId, recipeHash: clean.recipeHash, verdict, approvedAt: now() };
      action.artifacts = { ...action.artifacts, matteReview: review };
      return review;
    },
    { ifMatchRev, now, target },
  );
  return { rev: out.rev, review: out.result };
}
