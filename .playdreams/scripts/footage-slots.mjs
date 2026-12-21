// footage-slots — COUNTING a countable component. When the causal pass says a
// region behaves like a tray, this is the confirmation step: how many items does it
// hold?
//
// The number is never assumed. The ITEM WIDTH is discovered from the footage as the
// most common run width in the region's fill profile, and the capacity is then read
// TWO independent ways — the most items ever present at once, and how many item
// pitches fit across the interior. On a real tray they agree; when they do not, no
// count is claimed. That matters because the failure this whole phase exists to
// prevent was a tray built with the wrong capacity, and one confident number with a
// single source behind it is how that happens again.
import { modalItemWidth, profileRuns } from "./footage-regions.mjs";

// Slot counting for a countable component. The item width is DISCOVERED from the
// footage (the modal run width), never assumed, and two independent readings are
// reported: how many items were ever present at once, and how many item-pitches fit
// across the box. They corroborate each other on a real tray and disagree loudly
// otherwise, which is worth more than one number that hides the disagreement.
export function countSlots({ inner, profiles, minFrac = 0.1 }) {
  const thr = Math.max(2, Math.round(inner.h * 0.4));
  const widths = profiles.flatMap((p) =>
    profileRuns(p.profile, { threshold: thr, minRun: 2, bridge: 2 }).map(
      (r) => r.end - r.start + 1,
    ),
  );
  const item = modalItemWidth(widths, inner.w, { minFrac });
  if (!item)
    return {
      countable: false,
      evidence: "no repeating item-width could be discovered inside the box",
    };
  const minRun = Math.max(2, Math.round(item * 0.6));
  let observedMax = 0;
  let observedMin = Number.POSITIVE_INFINITY;
  let atS = null;
  let bestRuns = [];
  for (const p of profiles) {
    const runs = profileRuns(p.profile, { threshold: thr, minRun, bridge: 2 });
    if (runs.length > observedMax) {
      observedMax = runs.length;
      atS = p.atS;
      bestRuns = runs;
    }
    observedMin = Math.min(observedMin, runs.length);
  }
  const starts = bestRuns.map((r) => r.start);
  const pitches = starts
    .slice(1)
    .map((s, k) => s - starts[k])
    .sort((a, b) => a - b);
  const pitch = pitches.length ? pitches[pitches.length >> 1] : item;
  const widthCapacity = Math.max(1, Math.round(inner.w / pitch));
  const agree = Math.abs(widthCapacity - observedMax) <= 1;
  return {
    count: agree ? Math.max(observedMax, widthCapacity) : null,
    observedMax,
    observedMin: Number.isFinite(observedMin) ? observedMin : null,
    widthCapacity,
    itemWidthPx: item,
    pitchPx: pitch,
    observedAtS: atS,
    agreement: agree ? "corroborated" : "disagreement",
    countable: observedMax >= 2 && observedMin <= 1,
    evidence: `item width ${item}px / pitch ${pitch}px discovered from the footage; at most ${observedMax} items present at once (at ${atS?.toFixed(1)}s), at least ${observedMin}; the ${inner.w}px interior fits ${widthCapacity} pitches — ${agree ? "the two readings corroborate" : "THE TWO READINGS DISAGREE, so no count is claimed"}`,
  };
}

// The interior of a countable component, inset past its own border.
export function innerBox(box, inset = 2) {
  return {
    x: box.x + inset,
    y: box.y + inset,
    w: Math.max(3, box.w - 2 * inset),
    h: Math.max(3, box.h - 2 * inset),
  };
}
