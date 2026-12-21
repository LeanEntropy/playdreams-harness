// footage-scroll — the scroll gate on screen segmentation (A36). footage-screens' rolling-median
// model assumes the base screen holds still around a moving play area; on a vertically scrolling
// game (a climber) the whole world slides, every cell deviates, and the scroll itself is read as a
// stream of overlays (a fixture of a climber yields 28 "screens" and no base screen). So the screen
// inventory carries a scroll estimate, and a detected scroll marks the screen COUNT unusable instead
// of reporting a number the model cannot produce on this footage.
//
// ESTIMATE. For each signature pair one `lagS` apart: the median per-cell |difference| at row shift
// 0 versus the best row shift in ±1..maxShift (rows overlapping only). A pair "scrolls" when content
// changed (shift-0 median >= `floor` luma) and some vertical shift explains it far better (< `ratio`
// of shift 0). The MEDIAN keeps a static HUD row and a churning board cell from deciding it.
// Detected when at least `minShare` of all pairs scroll. Pure; coarse by design (signature rows).
import { buildScreens as buildScreensRaw, quantile, SIGNATURE_GRID } from "./footage-screens.mjs";

export const SCROLL_DEFAULTS = { lagS: 1, maxShift: 4, ratio: 0.6, floor: 2, minShare: 0.3 };

function medianShiftDiff(a, b, shift, gx, gy) {
  const diffs = [];
  for (let r = Math.max(0, -shift); r < Math.min(gy, gy - shift); r++)
    for (let c = 0; c < gx; c++) diffs.push(Math.abs(a[r * gx + c] - b[(r + shift) * gx + c]));
  return diffs.length ? quantile(diffs, 0.5) : Number.POSITIVE_INFINITY;
}

/** `{ detected, share, pairs, lagFrames }` — the share of frame pairs a vertical shift explains. */
export function estimateScroll(sigs, { fps, ...opts } = {}) {
  const cfg = { ...SCROLL_DEFAULTS, ...opts };
  const { gx, gy } = SIGNATURE_GRID;
  const lag = Math.max(1, Math.round(cfg.lagS * fps));
  let pairs = 0;
  let scrolled = 0;
  for (let i = 0; i + lag < sigs.length; i++) {
    pairs++;
    const d0 = medianShiftDiff(sigs[i], sigs[i + lag], 0, gx, gy);
    if (d0 < cfg.floor) continue;
    let best = Number.POSITIVE_INFINITY;
    for (let s = 1; s <= cfg.maxShift; s++)
      best = Math.min(
        best,
        medianShiftDiff(sigs[i], sigs[i + lag], s, gx, gy),
        medianShiftDiff(sigs[i], sigs[i + lag], -s, gx, gy),
      );
    if (best < cfg.ratio * d0) scrolled++;
  }
  const share = pairs ? Math.round((scrolled / pairs) * 1000) / 1000 : 0;
  return { detected: pairs > 0 && share >= cfg.minShare, share, pairs, lagFrames: lag };
}

/** footage-screens' inventory, with the scroll estimate carried on `deviation.scroll`. */
export function buildScreens(args) {
  const r = buildScreensRaw(args);
  return {
    ...r,
    deviation: { ...r.deviation, scroll: estimateScroll(args.sigs, { fps: args.fps }) },
  };
}

/** The layout doc's `counts`: the screen count is null (unusable) when scroll was detected. */
export function screenCounts(screens, transient, scroll) {
  if (!scroll?.detected) return { screens, transient };
  return {
    screens: null,
    screensMeasured: screens,
    transient,
    screensUnusable: `vertical scroll detected in ${Math.round(scroll.share * 100)}% of frame pairs — the rolling-median segmentation reads scroll as overlays, so this screen count is not a measurement`,
  };
}
