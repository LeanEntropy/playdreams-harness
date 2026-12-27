// footage-container — a SECOND, INDEPENDENT reading of how many items the region
// can hold.
//
// Capacity is the number a fail condition hangs on, and one confident number with a
// single source behind it is how a wrong one gets inherited. The first reading is
// behavioural: the most items ever seen at once. This one is structural: find the
// container's own left and right borders, and count how many item pitches fit
// between them. On a real container the two agree. When they disagree, no capacity
// is claimed — which is the same discipline the earlier slot-counting pass used, and
// the reason it is worth repeating is that phase 1 read its capacity off a box drawn
// by a layout decomposition rather than off the container itself.
//
// The container is only visible when the region is EMPTY. Taking a temporal median
// over every frame does not show it: the leftmost slot holds an item most of the
// time, so the median there is an item, and the "container" comes back the width of
// one tile.
import { luma } from "./footage-pixels.mjs";

// Per-pixel temporal median RGB over a set of frames, restricted to a row window.
// The median, not the mean: a mean is dragged by every bright animation frame that
// slips into the sample, and the whole point is a picture of the region at rest.
export function temporalMedian(frames, { y0, y1 }) {
  const W = frames[0].width;
  const H = y1 - y0;
  const data = new Uint8Array(W * H * 3);
  const buf = new Array(frames.length);
  for (let y = y0; y < y1; y++)
    for (let x = 0; x < W; x++)
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < frames.length; k++) buf[k] = frames[k].data[(y * W + x) * 4 + c];
        buf.sort((a, b) => a - b);
        data[((y - y0) * W + x) * 3 + c] = buf[buf.length >> 1];
      }
  return { width: W, height: H, data };
}

// Horizontal edge energy per column of the median image. Deliberately NOT "how far
// this column sits from the backdrop colour": that needs a backdrop colour, and any
// way of picking one is a guess about which flat region is the backdrop and which is
// the container interior. Worse, guessing wrong makes every backdrop column read as
// deviant and the whole band fuses into one run with no borders in it. A border is a
// LOCAL CONTRAST, which needs no reference colour at all — and flat regions, whatever
// their colour, stay silent.
export function columnEdgeEnergy(median) {
  const { width: W, height: H, data } = median;
  const e = new Float64Array(W);
  for (let x = 1; x < W - 1; x++) {
    let s = 0;
    for (let y = 0; y < H; y++)
      for (let c = 0; c < 3; c++)
        s += Math.abs(data[(y * W + x + 1) * 3 + c] - data[(y * W + x - 1) * 3 + c]);
    e[x] = s / (H * 3);
  }
  return e;
}

// The container's borders: the deviation run closest to the item origin on its left,
// and the closest one to the right of the last position items were ever seen in.
// Anchoring on the items is what keeps decorative artwork at the frame edges — which
// also deviates from the backdrop — from being mistaken for the container.
export function containerExtent(energy, { x0, rightmostItemX, threshold, minRun = 2 }) {
  const runs = [];
  let s = -1;
  for (let x = 0; x < energy.length; x++) {
    if (energy[x] >= threshold) {
      if (s < 0) s = x;
    } else if (s >= 0) {
      if (x - s >= minRun) runs.push({ start: s, end: x - 1 });
      s = -1;
    }
  }
  if (s >= 0 && energy.length - s >= minRun) runs.push({ start: s, end: energy.length - 1 });
  const left = runs.filter((r) => r.end < x0).pop();
  const right = runs.find((r) => r.start > rightmostItemX);
  if (!left || !right)
    return {
      ok: false,
      reason: `no border run found ${left ? "right" : "left"} of the item positions`,
      runs,
    };
  return {
    ok: true,
    left: { ...left },
    right: { ...right },
    innerLeft: left.end + 1,
    innerRight: right.start - 1,
    innerWidth: right.start - left.end - 1,
  };
}

// The two readings, side by side, and whether they corroborate.
export function capacityReadings({ observedMax, extent, geometry, x0 }) {
  if (!extent.ok)
    return {
      ok: false,
      observedMax,
      byWidth: null,
      agreement: "container not found",
      reason: extent.reason,
    };
  const usable = extent.innerRight - x0 + 1;
  const byWidth = Math.max(1, Math.floor((usable - geometry.itemWidth) / geometry.pitch) + 1);
  const agree = Math.abs(byWidth - observedMax) <= 0;
  return {
    ok: true,
    observedMax,
    byWidth,
    rawByWidth: Number(((usable - geometry.itemWidth) / geometry.pitch + 1).toFixed(2)),
    innerLeft: extent.innerLeft,
    innerRight: extent.innerRight,
    capacity: agree ? observedMax : null,
    agreement: agree ? "corroborated" : "disagreement",
    evidence: `the container's interior runs ${extent.innerLeft}..${extent.innerRight}px and items pack from ${x0} at a ${geometry.pitch}px pitch, so ${byWidth} fit; the most ever held at once was ${observedMax} — ${agree ? "the two readings corroborate" : "THE TWO READINGS DISAGREE, so no capacity is claimed"}`,
  };
}

// Convenience: the median image's mean luma, used only as a sanity signal in tests.
export function medianMeanLuma(median) {
  let s = 0;
  const n = median.width * median.height;
  for (let i = 0; i < n; i++)
    s += luma([median.data[i * 3], median.data[i * 3 + 1], median.data[i * 3 + 2], 255], 0);
  return s / n;
}
