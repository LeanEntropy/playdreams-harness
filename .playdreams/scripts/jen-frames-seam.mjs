// jen-frames-seam — measure a loop instead of eyeballing it. A seam reads as a loop only relative
// to how much the frames already move, so the test compares the wrap delta (out -> in) with the
// mean consecutive delta INSIDE the window being looped (never the whole clip: per-step motion
// swings by orders of magnitude across a clip). Also: a window search that skips frame 1 (image-to-
// video models re-render the input still, so frame 1 often diverges), the frame-1 divergence tell,
// and a frame-order check (numeric order, gaps, duplicates) so a loop is never built on a hole.
// Method from scenario-labs/skills skills/scenario-sprite-animation (MIT, (c) 2026 Scenario).
import { basename } from "node:path";
import { fitTo, premultBoxDownscale } from "./jen-frames-matte.mjs";

export function thumb(frame, maxdim = 64) {
  const { width, height } = fitTo(frame.width, frame.height, maxdim);
  return {
    width,
    height,
    data: premultBoxDownscale(frame.data, frame.width, frame.height, width, height),
  };
}

export function frameDelta(a, b) {
  if (a.width !== b.width || a.height !== b.height) throw new Error("frames differ in size");
  const d = a.data;
  const e = b.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    const fa = d[i + 3] / 255;
    const fb = e[i + 3] / 255;
    sum +=
      Math.abs(d[i] * fa - e[i] * fb) +
      Math.abs(d[i + 1] * fa - e[i + 1] * fb) +
      Math.abs(d[i + 2] * fa - e[i + 2] * fb) +
      Math.abs(d[i + 3] - e[i + 3]);
  }
  return sum / (d.length * 255);
}

function stepSums(thumbs) {
  const prefix = [0];
  for (let t = 0; t + 1 < thumbs.length; t++)
    prefix.push(prefix[t] + frameDelta(thumbs[t], thumbs[t + 1]));
  return prefix;
}

function windowAt(thumbs, prefix, inFrame, outFrame, { maxRatio, motionFloor }) {
  const baseline = (prefix[outFrame - 1] - prefix[inFrame - 1]) / (outFrame - inFrame);
  const seam = frameDelta(thumbs[outFrame - 1], thumbs[inFrame - 1]);
  const ratio = baseline > 0 ? seam / baseline : Number.POSITIVE_INFINITY;
  const moving = baseline >= motionFloor;
  const closes = moving ? ratio <= maxRatio : seam < motionFloor;
  return { inFrame, outFrame, baseline, seam, ratio, moving, closes };
}

export function seamCheck(thumbs, { inFrame, outFrame, maxRatio = 1, motionFloor = 0.002 }) {
  const n = thumbs.length;
  if (
    !Number.isInteger(inFrame) ||
    !Number.isInteger(outFrame) ||
    inFrame < 1 ||
    outFrame > n ||
    outFrame - inFrame < 2
  )
    throw new Error(`window ${inFrame}..${outFrame} needs at least 3 frames inside 1..${n}`);
  return windowAt(thumbs, stepSums(thumbs), inFrame, outFrame, { maxRatio, motionFloor });
}

export function suggestWindows(
  thumbs,
  { minLen = 6, maxRatio = 1, motionFloor = 0.002, skipFirst = true, top = 3 } = {},
) {
  const prefix = stepSums(thumbs);
  const out = [];
  for (let i = skipFirst ? 2 : 1; i <= thumbs.length; i++)
    for (let j = i + Math.max(2, minLen - 1); j <= thumbs.length; j++) {
      const w = windowAt(thumbs, prefix, i, j, { maxRatio, motionFloor });
      if (w.moving) out.push(w);
    }
  out.sort((a, b) => a.ratio - b.ratio || b.outFrame - b.inFrame - (a.outFrame - a.inFrame));
  return out.slice(0, top);
}

export function firstFrameDiverges(thumbs, { factor = 3, motionFloor = 0.002 } = {}) {
  if (thumbs.length < 4) return false;
  const steps = [];
  for (let t = 0; t + 1 < thumbs.length; t++) steps.push(frameDelta(thumbs[t], thumbs[t + 1]));
  const rest = steps.slice(1).sort((a, b) => a - b);
  const median = rest[Math.floor(rest.length / 2)];
  return steps[0] >= motionFloor && steps[0] > factor * Math.max(median, motionFloor);
}

export function orderCheck(names) {
  const nums = [];
  const nonNumeric = [];
  for (const name of names) {
    const m = basename(name).match(/(\d+)(?!.*\d)/);
    if (m) nums.push(Number(m[1]));
    else nonNumeric.push(name);
  }
  nums.sort((a, b) => a - b);
  const gaps = [];
  const duplicates = [];
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === nums[i - 1]) {
      if (!duplicates.includes(nums[i])) duplicates.push(nums[i]);
    } else if (nums[i] - nums[i - 1] > 1) gaps.push([nums[i - 1], nums[i]]);
  }
  return {
    ok: !gaps.length && !duplicates.length && !nonNumeric.length,
    gaps,
    duplicates,
    nonNumeric,
  };
}
