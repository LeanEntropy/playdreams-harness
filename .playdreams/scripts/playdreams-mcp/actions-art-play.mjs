// art_test_play (Phase 3): the artist's tab plays a take at its game fps (the saved selection's fps,
// or `fps`), records the interval between every frame change it paints, and composes the played
// frames into a strip on a canvas; no spawn. The host recomputes the timing verdict from the raw
// intervals (studio-capture-core.js timingStats, the same module the page loads) and writes the
// strip under .playdreams/var/screenshots/studio/.

import { FPS_MAX, FPS_MIN } from "../sprite-studio-assets/picker-state.js";
import {
  MAX_STRIP_FRAMES,
  PLAY_LOOPS,
  timingStats,
} from "../sprite-studio-assets/studio-capture-core.js";
import { loadCleanFrames } from "../sprite-studio-seam.mjs";
import { unverifiable, verdict } from "../verdict.mjs";
import { askTab, TAB_ID, tabFor } from "./actions-studio-shot.mjs";
import { fail, repoOf, storeOf, TAKE_PROPS } from "./art-test-input.mjs";
import { writeShot } from "./capture-store.mjs";

const MAX_WAIT_MS = 60000;

function frameCount(deps, ids) {
  try {
    return loadCleanFrames(storeOf(deps), ids).frames.length;
  } catch (e) {
    throw fail(e.code === "NOT_FOUND" ? 404 : 400, e.code ?? "BAD_TAKE", e.message);
  }
}

export const ART_PLAY_ACTIONS = [
  {
    name: "art_test_play",
    scope: "read",
    kind: "domain",
    paid: false,
    destructive: false,
    button: false,
    description: `Play a take in the artist's studio tab at its game fps (the saved selection's, or fps) for ${PLAY_LOOPS} loops. Returns the frame timing the page painted (measured fps, mean and max interval, dropped frames; on target = within 10% and at most 10% dropped) and a strip PNG of the played frames.`,
    schema: {
      type: "object",
      properties: {
        ...TAKE_PROPS,
        fps: { type: "integer", minimum: FPS_MIN, maximum: FPS_MAX },
        order: {
          type: "array",
          maxItems: MAX_STRIP_FRAMES,
          items: { type: "integer", minimum: 1, maximum: 9999 },
          description:
            "1-based clean-frame play order; default the saved selection, else every frame",
        },
        tab_id: TAB_ID,
      },
      required: ["characterId", "actionId", "takeId"],
      additionalProperties: false,
    },
    handler: async (args, deps) => {
      const { characterId, actionId, takeId, fps, order, tab_id } = args;
      const ids = { characterId, actionId, takeId };
      const n = frameCount(deps, ids);
      if (n < 2)
        return { verdict: unverifiable("the take has fewer than two clean frames"), ...ids };
      if (order?.some((k) => k > n)) throw fail(400, "BAD_ARGS", `order names a frame past ${n}`);
      const tabId = tabFor(deps.hub, tab_id);
      const steps = PLAY_LOOPS * (order?.length ?? n);
      const wait = Math.min(MAX_WAIT_MS, (steps * 1000) / (fps ?? FPS_MIN) + 10000);
      const payload = {
        kind: "play",
        ...ids,
        loops: PLAY_LOOPS,
        ...(fps ? { fps } : {}),
        ...(order ? { order } : {}),
      };
      const { answer, refused } = await askTab(
        deps.hub,
        tabId,
        payload,
        deps.captureTimeoutMs ?? wait,
      );
      if (refused) return { ...ids, tab_id: tabId, ...refused };
      const played = Number.isInteger(answer.fps) && answer.fps >= FPS_MIN && answer.fps <= FPS_MAX;
      const target = fps ?? (played ? answer.fps : null);
      const out = writeShot(repoOf(deps), "play", answer.png);
      const timing = timingStats(answer.intervals, target ?? 0);
      const unit = "frame interval(s)";
      const said = `${timing.measuredFps?.toFixed(1)} fps measured vs ${target} target, ${timing.dropped} dropped`;
      const v = !target
        ? unverifiable("the page reported no usable fps")
        : !timing.count
          ? unverifiable("the page painted no frame changes")
          : timing.onTarget
            ? verdict({
                status: "pass",
                checked: timing.count,
                of: timing.count,
                unit,
                detail: said,
              })
            : verdict({
                status: "fail",
                checked: timing.count,
                of: timing.count,
                unit,
                reason: said,
              });
      return {
        verdict: v,
        ...ids,
        tab_id: tabId,
        fps: target,
        frames: answer.frames,
        timing,
        ...out,
      };
    },
  },
];
