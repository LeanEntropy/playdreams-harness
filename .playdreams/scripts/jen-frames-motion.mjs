// jen-frames-motion — the motion profile of a frame sequence (I106, I109): per-frame figure bbox and
// centroid, the amplitude of every edge and of the centroid across the window, and the loop-closure
// distance (how far the last frame's figure sits from the first's). A whole-frame seam delta hides a
// small figure's pose; these numbers are in pixels of the figure itself. Pure; no fs.
// "Figure" = alpha > 0 after the same magenta key the matte uses, so matted and keyed frames both
// work; an opaque, unkeyed frame has no separable figure and the profile is unverifiable.
import { chromaKeyMagenta, DEFAULT_KEY } from "./jen-frames-matte.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

// Heuristic defaults, not measured from footage — override per run (see _video-to-frames.md).
// The wrap fails when the closure exceeds BOTH the pixel floor and RATIO x the median frame step.
export const MAX_LOOP_GAP_PX = 8;
export const LOOP_GAP_RATIO = 2;

// { bbox, centroid, ink } of one frame's figure; null when the frame has no figure pixel.
export function figureStats(img, { key = DEFAULT_KEY } = {}) {
  const { width, height } = img;
  const a = chromaKeyMagenta(img.data, key);
  let [minX, minY, maxX, maxY, ink, sx, sy] = [width, height, -1, -1, 0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (a[(y * width + x) * 4 + 3] === 0) continue;
      ink++;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  if (!ink) return null;
  const r = (n) => Math.round(n * 100) / 100;
  return { bbox: { minX, minY, maxX, maxY }, centroid: { x: r(sx / ink), y: r(sy / ink) }, ink };
}

// How far apart two figures are: the larger of the centroid shift and the largest bbox-edge shift.
export function poseDistance(a, b) {
  const c = Math.hypot(a.centroid.x - b.centroid.x, a.centroid.y - b.centroid.y);
  const e = ["minX", "minY", "maxX", "maxY"].map((k) => Math.abs(a.bbox[k] - b.bbox[k]));
  return Math.round(Math.max(c, ...e) * 100) / 100;
}

const range = (xs) => Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100;
const median = (xs) => {
  const s = [...xs].sort((p, q) => p - q);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
    : 0;
};

// The profile of `frames` (already cut to the loop window). Never throws on bad input: an empty
// list, an empty frame or an unkeyed opaque frame is recorded in `missing` / `opaque`.
export function motionProfile(frames, { key = DEFAULT_KEY } = {}) {
  const stats = frames.map((f) => figureStats(f, { key }));
  const missing = stats.flatMap((s, i) => (s ? [] : [i + 1]));
  const opaque = stats.flatMap((s, i) =>
    s && s.ink === frames[i].width * frames[i].height ? [i + 1] : [],
  );
  const profile = { frames: stats, missing, opaque, amplitude: null, medianStep: 0, closure: 0 };
  if (!frames.length || missing.length || opaque.length) return profile;
  const edges = { left: "minX", top: "minY", right: "maxX", bottom: "maxY" };
  const amplitude = Object.fromEntries(
    Object.entries(edges).map(([name, k]) => [name, range(stats.map((s) => s.bbox[k]))]),
  );
  amplitude.centroidX = range(stats.map((s) => s.centroid.x));
  amplitude.centroidY = range(stats.map((s) => s.centroid.y));
  const [axis, max] = Object.entries(amplitude).reduce((m, e) => (e[1] > m[1] ? e : m));
  amplitude.max = max;
  amplitude.axis = axis;
  const steps = stats.slice(1).map((s, i) => poseDistance(stats[i], s));
  profile.amplitude = amplitude;
  profile.medianStep = median(steps);
  profile.closure = poseDistance(stats[stats.length - 1], stats[0]);
  return profile;
}

// The motion verdict. `loop` grades the closure (a loop window was declared); otherwise the
// closure is reported, not judged, since a one-shot clip is not meant to wrap.
export function motionVerdict(
  profile,
  {
    loop = false,
    maxLoopGapPx = MAX_LOOP_GAP_PX,
    loopGapRatio = LOOP_GAP_RATIO,
    subject = "motion",
  } = {},
) {
  const n = profile.frames.length;
  const o = { unit: "frame(s)", subject };
  if (!n) return unverifiable("no frames to profile", o);
  if (profile.opaque.length)
    return unverifiable(
      `no separable figure in frame(s) ${profile.opaque.join(", ")}: not matted and no magenta key — matte first`,
      o,
    );
  if (profile.missing.length)
    return unverifiable(`no figure in frame(s) ${profile.missing.join(", ")}`, o);
  const a = profile.amplitude;
  const limit = Math.max(maxLoopGapPx, loopGapRatio * profile.medianStep);
  const detail = `amplitude ${a.max}px (${a.axis}; top ${a.top}, bottom ${a.bottom}, left ${a.left}, right ${a.right}), median step ${profile.medianStep}px, loop closure ${profile.closure}px${loop ? ` (limit ${limit}px)` : ""}`;
  if (loop && profile.closure > limit)
    return verdict({
      status: "fail",
      checked: n,
      of: n,
      ...o,
      reason: `the loop does not close: loop closure ${profile.closure}px > ${limit}px (max of --max-loop-gap ${maxLoopGapPx}px and --loop-gap-ratio ${loopGapRatio} x median step ${profile.medianStep}px)`,
      detail,
    });
  return verdict({ status: "pass", checked: n, of: n, ...o, detail });
}
