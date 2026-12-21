#!/usr/bin/env node
// footage-quality — THE PRODUCER for the five post-registration quality metrics
// footage-refusals.mjs' spanQualityGate can score and footage-intake.mjs' `approve`
// stage can OPTIONALLY apply via `--metrics <json>`.
//
// DELIBERATELY NOT AUTOMATIC, and this is the state to preserve — not a loose end to
// tidy up. Nothing calls this module. `footage-intake.mjs approve` reaches
// spanQualityGate only when an operator has run this producer, saved its output, and
// passed `--metrics <path>` by hand. That hand-off is the wiring, in full.
//
// WHY, because the automatic version was already tried and was wrong. See
// `_footage-reading.md` §2.4 (G27): promoted from a plate-extraction threshold into a
// general span-USABILITY gate, these five metrics dropped 7 of 8 validated spans — one
// by 0.001, and the win-celebration span scored exactly 0 on temporal consistency
// BECAUSE CONFETTI IS WHAT WINNING LOOKS LIKE. That is a Tier-2 plate threshold wearing
// a Tier-1 gate's name.
//
// So: these metrics answer "can I extract a clean background plate here?", NOT "is this
// span usable?". Do not wire them as the latter without the capability-tag redesign that
// scopes a metric to the question actually being asked of a span (an `intent` on the span
// — `plate-extraction` vs `span-validity` — rather than one global metric set answering
// every question, which is the literal shape of the G27 failure).
//
// WHY IT EXISTS. QUALITY_THRESHOLDS names plateSharpness, ghosting, maskStability,
// inlierRatio and temporalConsistency, and the gate fails CLOSED on any one of them
// being absent ("a missing quality metric is never a pass"). Nothing in the harness
// produced a single one of them: all five names appeared only in the module that
// CHECKS them. So `approve` could never be satisfied, `quality-approved` could never
// be reached, and downstreamSpanSet — which every later stage is gated on — was
// unreachable by construction. This module closes that loop with measurements, not
// with a plausible number.
//
// THE HONESTY CONTRACT, which is the whole point of the gate. A metric that cannot
// be measured for a span is emitted as `null`, and null is exactly what the gate
// reads as "not measured — span dropped". A producer that returned 0.9 whenever it
// was unsure would satisfy every threshold and destroy the property the gate exists
// to hold; it would be strictly worse than having no producer at all. Every metric
// below therefore has a stated condition under which it refuses to answer.
//
// RAW VIDEO NEVER REACHES AN AGENT CONTEXT: ffmpeg writes frames to a scratch dir,
// this process decodes them to numbers and deletes them, and the caller gets JSON.
//
// CLI:
//   node footage-quality.mjs --analysis <footage-analysis.json> --video <path>
//                            [--spans span-02,span-04] [--width 360] [--work <dir>]
//                            --out <metrics.json> [--explain]
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { clampRegion, estimateTranslation, luma } from "./footage-pixels.mjs";
import { QUALITY_THRESHOLDS } from "./footage-refusals.mjs";

export const METRIC_NAMES = Object.keys(QUALITY_THRESHOLDS);

// UNBENCHMARKED, in the same sense as CAMERA_DEFAULTS: every constant here is a
// STATED reference point with a reason, not one measured against a labelled corpus.
// They are the normalisation denominators, so they are reported beside every value
// (--explain) rather than buried — a normalised metric whose denominator is invisible
// is not a measurement, it is an opinion with a decimal point.
export const QUALITY_DEFAULTS = {
  // Variance-of-Laplacian that normalises to exactly 0.5. 100 is the conventional
  // blurry/sharp boundary in the variance-of-Laplacian focus literature
  // (Pech-Pacheco et al.), so the gate's 0.35 floor lands at VoL ~= 54 — inside the
  // blurred band, which is where a plate SHOULD be refused.
  sharpnessHalf: 100,
  // Mean absolute luma difference that counts as one full unit of change. 24 is
  // ~9.4% of the 8-bit luma range: a frame pair differing by that much ON AVERAGE
  // is a scene changing, not a plate holding still.
  diffScale: 24,
  // Luma deviation from the temporal median that counts a pixel as foreground.
  // 8 is roughly a just-noticeable step at 8-bit; below it a "moving" pixel is
  // compression noise.
  deviationTol: 8,
  // Mask area, as a fraction of the frame, below which there is no foreground to be
  // unstable ABOUT. MEASURED, and it is not a nicety: without it span-09 — a span
  // whose ghosting is 0.012 and whose frames are 99% identical — scored 0.218,
  // because its "mask" was a few hundred codec-speckle pixels that never landed
  // twice in the same place, and an IoU over speckle measures the codec.
  minMaskFrac: 0.001,
  maxShift: 3, // +/- search radius for the inlier blocks (post-registration residual is small)
  blocks: 5, // blocks per axis — 25 sampled blocks per pair
  blockFrac: 0.125, // each block's side as a fraction of the frame
  inlierTol: 1, // pixels a block may differ from the dominant shift and still agree
  minDecidedFrac: 0.25, // share of block estimates that must be DECIDED or inlierRatio is NOT measured
  maxInlierPairs: 8, // frame pairs sampled for the inlier statistic
  minFrames: 6, // below this NOTHING about the span is measurable and every metric is null
};

// Sampling. A FIXED rate, dropped only when a span is long enough to blow the frame
// cap. Three of these five metrics are per-frame-PAIR quantities, so the sample
// INTERVAL is their unit — and an adaptive "N frames per span" rate makes that unit
// different for every span while the gate applies one threshold to all of them.
// MEASURED: the first version of this module spread 24 frames across each span, which
// sampled span-07 at 1.22 fps; its temporalConsistency of 0.691 was a statement about
// 0.8 s gaps, not about the span. At a fixed 4 fps every value below means the same
// thing on every span, and the cap only ever LOWERS the rate — visibly, in provenance.
export const QUALITY_SAMPLING = { fps: 4, maxFrames: 160, minFps: 0.5 };

export function samplingFps(durationS, { fps, maxFrames, minFps } = QUALITY_SAMPLING) {
  if (!(durationS > 0)) return fps;
  return Number(Math.max(minFps, Math.min(fps, maxFrames / durationS)).toFixed(4));
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const round3 = (v) => Number(v.toFixed(3));

// ── luma planes (the working representation) ─────────────────────────────────

// One frame reduced to its luma plane. Every metric below is luma-only, and a plane
// is a quarter the size of the RGBA frame it came from — which is what lets a whole
// span's worth of samples stay resident while the RGBA frames do not.
export function lumaPlane(frame) {
  const n = frame.width * frame.height;
  const data = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) data[i] = luma(frame.data, i * 4);
  return { width: frame.width, height: frame.height, data };
}

export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

// ── plateSharpness ───────────────────────────────────────────────────────────

// Variance of the 4-neighbour Laplacian over the interior pixels — the standard
// no-reference focus measure. Edges make it large; a blurred or flat plate makes it
// small.
export function varianceOfLaplacian(plane) {
  const { width: w, height: h, data } = plane;
  if (w < 3 || h < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - w] - data[i + w];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  return n ? sumSq / n - (sum / n) ** 2 : 0;
}

// The MEDIAN frame's focus measure, saturating-normalised to 0..1. Median, not mean:
// one motion-blurred frame in a span should not condemn the plate, and one crisp
// frame should not rescue it.
//
// NORMALISATION: s = v / (v + sharpnessHalf). Saturating rather than linear because
// there is no maximum focus measure to divide by — a linear scale would need an
// arbitrary ceiling, and any ceiling chosen to clear the 0.35 floor is the
// fabrication this module exists to avoid. The half-point is the only free
// parameter and it is a stated, citable one.
//
// RESOLUTION CAVEAT: downscaling RAISES this measure (it discards the smooth
// low-frequency area faster than the edges). The width is recorded in provenance;
// values from different widths are not comparable.
export function plateSharpness(planes, { sharpnessHalf } = QUALITY_DEFAULTS) {
  if (!planes.length) return { value: null, raw: null, reason: "no frames" };
  const raw = median(planes.map(varianceOfLaplacian));
  return {
    value: round3(raw / (raw + sharpnessHalf)),
    raw: round3(raw),
    normalisation: `v / (v + ${sharpnessHalf})  [variance-of-Laplacian, median over ${planes.length} frames]`,
  };
}

// ── temporalConsistency ──────────────────────────────────────────────────────

// 1 - normalised mean frame-to-frame absolute luma difference. Static content scores
// high; a span where the whole frame turns over between samples scores low, and a
// plate built from it would be an average of things that were never simultaneously
// on screen.
export function temporalConsistency(planes, { diffScale } = QUALITY_DEFAULTS) {
  if (planes.length < 2) return { value: null, raw: null, reason: "fewer than two frames" };
  let total = 0;
  for (let k = 1; k < planes.length; k++) {
    const a = planes[k - 1].data;
    const b = planes[k].data;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    total += sum / a.length;
  }
  const raw = total / (planes.length - 1);
  return {
    value: round3(clamp01(1 - raw / diffScale)),
    raw: round3(raw),
    normalisation: `1 - mad/${diffScale}  [mean abs luma diff over ${planes.length - 1} frame pairs]`,
  };
}

// ── the temporal median composite (what a background plate actually is) ──────

// Per-pixel temporal median plus, for each pixel, the SUPPORT: the fraction of frames
// that agree with the median to within deviationTol. Both come out of one pass
// because ghosting and maskStability are both statements about that composite.
// COUNTING SORT over the 256 luma bins, not a comparison sort per pixel: the median
// is taken over as many frames as the span has samples (up to 160), and a per-pixel
// sort would make this quadratic in the one dimension that grows. Counting sort is
// exact, O(1) in the frame count, and the same histogram answers the support query.
export function temporalComposite(planes, { deviationTol } = QUALITY_DEFAULTS) {
  const { width, height } = planes[0];
  const n = width * height;
  const k = planes.length;
  const med = new Uint8ClampedArray(n);
  const support = new Float32Array(n);
  const bins = new Uint16Array(256);
  const half = k >> 1; // even k takes the upper-middle: deterministic, no interpolation
  for (let i = 0; i < n; i++) {
    bins.fill(0);
    for (let f = 0; f < k; f++) bins[planes[f].data[i]]++;
    let seen = 0;
    let m = 0;
    for (let v = 0; v < 256; v++) {
      seen += bins[v];
      if (seen > half) {
        m = v;
        break;
      }
    }
    med[i] = m;
    let agree = 0;
    for (let v = Math.max(0, m - deviationTol); v <= Math.min(255, m + deviationTol); v++)
      agree += bins[v];
    support[i] = agree / k;
  }
  return { width, height, data: med, support };
}

// ── ghosting ─────────────────────────────────────────────────────────────────

// The share of the composite's pixels whose median value most of the span DISAGREES
// with. A background pixel the foreground never covered is agreed on by nearly every
// frame (support ~ 1) and contributes nothing; a pixel a moving sprite occupied for
// half the span has a median no majority supports, and that is precisely the pixel
// that comes out of a temporal median as a doubled edge.
//
// WHY NOT the obvious "mean absolute difference between the composite and the
// individual frames": that quantity is a rescaling of the frame-to-frame difference
// temporalConsistency already reports, so the gate would be enforcing ONE measurement
// under two names and would think it had two independent checks. Support is
// genuinely independent: a pixel can flicker on every single frame and still keep
// full support if it keeps returning to the same value, while a pixel that changes
// once and stays changed loses it.
export function ghosting(composite) {
  const s = composite.support;
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += 1 - s[i];
  const raw = sum / s.length;
  return {
    value: round3(clamp01(raw)),
    raw: round3(raw),
    normalisation:
      "mean over pixels of (1 - fraction of frames within deviationTol of the temporal median)",
  };
}

// ── maskStability ────────────────────────────────────────────────────────────

// Mean IoU of the moving-foreground mask between consecutive frames, where the mask
// is "deviates from the temporal median by more than deviationTol". A static camera
// over a flat background produces a mask that either stays empty or keeps covering
// the same sprites, and both are stable; a mask that jumps around between frames
// means the composite it is measured against is not a background.
//
// A pair where BOTH masks are empty scores 1: nothing moved and nothing moved again,
// which is perfect stability, not an undefined ratio. That case is reported in
// `emptyPairs` so a reader can tell "stable because still" from "stable because
// consistently occluded" instead of having to trust the number.
// The moving-foreground mask of one frame against the composite, ERODED by a
// plus-shaped kernel: a pixel survives only if its four neighbours also deviate.
//
// The erosion is not cosmetic. A lossy screen capture puts isolated deviating pixels
// all over a completely static frame, and isolated pixels never land in the same
// place twice — so an un-eroded mask over a frozen span is pure noise and its
// frame-to-frame IoU measures the encoder. Real foreground (a game piece, a
// particle, a falling tile) is many pixels across and survives an erosion by one.
export function foregroundMask(plane, med, { deviationTol } = QUALITY_DEFAULTS) {
  const { width: w, height: h, data } = plane;
  const raw = new Uint8Array(w * h);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.abs(data[i] - med[i]) > deviationTol ? 1 : 0;
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (raw[i] && raw[i - 1] && raw[i + 1] && raw[i - w] && raw[i + w]) out[i] = 1;
    }
  return out;
}

export function maskStability(planes, composite, opts = QUALITY_DEFAULTS) {
  if (planes.length < 2) return { value: null, raw: null, reason: "fewer than two frames" };
  const cfg = { ...QUALITY_DEFAULTS, ...opts };
  const med = composite.data;
  const floor = Math.max(1, Math.round(planes[0].data.length * cfg.minMaskFrac));
  let total = 0;
  let emptyPairs = 0;
  let prev = foregroundMask(planes[0], med, cfg);
  for (let k = 1; k < planes.length; k++) {
    const cur = foregroundMask(planes[k], med, cfg);
    let inter = 0;
    let union = 0;
    for (let i = 0; i < cur.length; i++) {
      if (prev[i] & cur[i]) inter++;
      if (prev[i] | cur[i]) union++;
    }
    if (union < floor) {
      emptyPairs++;
      total += 1;
    } else total += inter / union;
    prev = cur;
  }
  const raw = total / (planes.length - 1);
  return {
    value: round3(clamp01(raw)),
    raw: round3(raw),
    emptyPairs,
    normalisation: `mean IoU of the eroded foreground mask over ${planes.length - 1} frame pairs (a pair whose union is under ${floor}px, ${cfg.minMaskFrac * 100}% of the frame, counts as 1)`,
  };
}

// ── inlierRatio ──────────────────────────────────────────────────────────────

// A lattice of small blocks across the frame. Small and many, rather than large and
// few: the statistic is "do independent parts of the frame agree on one motion", and
// four quadrant-sized blocks cannot answer that.
export function blockGrid(frame, { blocks, blockFrac } = QUALITY_DEFAULTS) {
  const w = Math.max(8, Math.round(frame.width * blockFrac));
  const h = Math.max(8, Math.round(frame.height * blockFrac));
  const out = [];
  for (let r = 0; r < blocks; r++)
    for (let c = 0; c < blocks; c++)
      out.push(
        clampRegion(frame, {
          x: Math.round(((frame.width - w) * c) / Math.max(1, blocks - 1)),
          y: Math.round(((frame.height - h) * r) / Math.max(1, blocks - 1)),
          w,
          h,
        }),
      );
  return out;
}

// The most common shift among the DECIDED blocks. Ties break toward the smaller
// shift, so a two-way tie never resolves by iteration order.
export function dominantShift(estimates) {
  const counts = new Map();
  for (const e of estimates) {
    const key = `${e.dx},${e.dy}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = null;
  for (const [key, count] of counts) {
    const [dx, dy] = key.split(",").map(Number);
    const mag = Math.abs(dx) + Math.abs(dy);
    if (!best || count > best.count || (count === best.count && mag < best.mag))
      best = { dx, dy, count, mag };
  }
  return best;
}

// The fraction of sampled blocks whose own best-match shift agrees with the span's
// dominant shift — the standard registration-quality statistic.
//
// UNDECIDED BLOCKS ARE NOT COUNTED IN THE DENOMINATOR. A featureless block produces a
// flat SAD minimum, which is not a correspondence that disagreed — it is not a
// correspondence at all, and counting it as an outlier would make a clean plate over
// a flat background look like a failed registration. But that exclusion is exactly
// how a ratio of 1.0 gets computed over two blocks out of fifty, so a span whose
// decided share falls below minDecidedFrac returns NULL: there were not enough
// correspondences to have an opinion, and the gate must drop the span rather than
// read a confident number off nothing.
export function inlierRatio(pairs, opts = QUALITY_DEFAULTS) {
  const { maxShift, inlierTol, minDecidedFrac } = { ...QUALITY_DEFAULTS, ...opts };
  let decided = 0;
  let total = 0;
  let inliers = 0;
  let counted = 0;
  for (const [a, b] of pairs) {
    const estimates = [];
    for (const region of blockGrid(a, { ...QUALITY_DEFAULTS, ...opts })) {
      const e = estimateTranslation(a, b, region, { maxShift });
      total++;
      if (e.decided) {
        decided++;
        estimates.push(e);
      }
    }
    const dom = dominantShift(estimates);
    if (!dom) continue;
    for (const e of estimates) {
      counted++;
      if (Math.abs(e.dx - dom.dx) <= inlierTol && Math.abs(e.dy - dom.dy) <= inlierTol) inliers++;
    }
  }
  const decidedFrac = total ? decided / total : 0;
  if (!counted || decidedFrac < minDecidedFrac)
    return {
      value: null,
      raw: null,
      decidedFrac: round3(decidedFrac),
      reason: `only ${(decidedFrac * 100).toFixed(0)}% of ${total} block estimates were decided (floor ${minDecidedFrac * 100}%) — too few correspondences to compute an inlier ratio, so it is NOT measured`,
    };
  const raw = inliers / counted;
  return {
    value: round3(raw),
    raw: round3(raw),
    decidedFrac: round3(decidedFrac),
    normalisation: `inliers / decided blocks, agreement within +/-${inlierTol}px of the dominant shift (${counted} decided blocks over ${pairs.length} pairs)`,
  };
}

// Evenly spaced frame-pair indices. The inlier statistic describes the SPAN, not
// every pair in it, so it is sampled across the whole span rather than taken from
// the first few pairs — which on a match-3 capture would be whichever cascade
// happened to open the span.
export function inlierPairIndices(frameCount, max = QUALITY_DEFAULTS.maxInlierPairs) {
  const pairs = frameCount - 1;
  if (pairs <= 0) return [];
  if (pairs <= max) return Array.from({ length: pairs }, (_, k) => k + 1);
  return Array.from({ length: max }, (_, k) => 1 + Math.round((k * (pairs - 1)) / (max - 1)));
}

// ── the per-span measurement ─────────────────────────────────────────────────

// `loadFrame(i)` returns the RGBA frame for plane index i and is used ONLY by the
// inlier pass, two frames at a time. Omit it and inlierRatio reports NOT MEASURED
// rather than a default — the caller not supplying pixels is not evidence of quality.
export function measureSpan({ planes = [], loadFrame = null, opts = {} } = {}) {
  const cfg = { ...QUALITY_DEFAULTS, ...opts };
  const nulls = Object.fromEntries(METRIC_NAMES.map((n) => [n, null]));
  if (planes.length < cfg.minFrames)
    return {
      metrics: nulls,
      detail: {},
      notes: [
        `span yielded ${planes.length} sampled frame(s) and the floor is ${cfg.minFrames} — nothing about it is measurable, so every metric is null and the gate will drop it`,
      ],
    };
  const composite = temporalComposite(planes, cfg);
  const detail = {
    plateSharpness: plateSharpness(planes, cfg),
    temporalConsistency: temporalConsistency(planes, cfg),
    ghosting: ghosting(composite),
    maskStability: maskStability(planes, composite, cfg),
    inlierRatio: loadFrame
      ? inlierRatio(
          inlierPairIndices(planes.length, cfg.maxInlierPairs).map((i) => [
            loadFrame(i - 1),
            loadFrame(i),
          ]),
          cfg,
        )
      : {
          value: null,
          raw: null,
          reason: "no RGBA frames supplied — the block search could not run, so it is NOT measured",
        },
  };
  const metrics = Object.fromEntries(METRIC_NAMES.map((n) => [n, detail[n]?.value ?? null]));
  const notes = METRIC_NAMES.filter((n) => metrics[n] === null).map(
    (n) => `${n}: ${detail[n]?.reason ?? "not measured"}`,
  );
  return { metrics, detail, notes };
}

// The --explain record: every metric's raw value, the normalisation that produced the
// gated number, and the threshold it faces. A normalised metric is unreadable without
// all three, and a reader who cannot check the normalisation cannot catch a producer
// that tuned one to clear a floor.
export function explainLines(spanId, result) {
  const out = [
    `${spanId}  (${result.notes.length ? "SOME METRICS NOT MEASURED" : "all five measured"})`,
  ];
  for (const name of METRIC_NAMES) {
    const d = result.detail[name] ?? {};
    const t = QUALITY_THRESHOLDS[name];
    const bound = t.min != null ? `>= ${t.min}` : `<= ${t.max}`;
    const value = result.metrics[name];
    const verdict =
      value === null
        ? "[X] NOT MEASURED"
        : (t.min != null ? value >= t.min : value <= t.max)
          ? "[V] passes"
          : "[X] fails";
    out.push(`  ${name.padEnd(20)} ${String(value).padEnd(8)} ${bound.padEnd(9)} ${verdict}`);
    out.push(`  ${"".padEnd(20)} raw=${d.raw ?? "n/a"}  ${d.normalisation ?? d.reason ?? ""}`);
  }
  return out;
}

// ── CLI ──────────────────────────────────────────────────────────────────────

// `explain` is in BOTH sets: the first says it is a declared flag, the second says it
// takes no value — a boolean missing from the declared set is reported as unknown.
export const QUALITY_FLAGS = new Set([
  "analysis",
  "video",
  "spans",
  "width",
  "work",
  "out",
  "explain",
]);
const QUALITY_BOOLEANS = new Set(["explain"]);

const USAGE = `usage:
  node footage-quality.mjs --analysis <footage-analysis.json> --video <path> --out <metrics.json>
                           [--spans span-02,span-04] [--width 360] [--work <dir>] [--explain]

Writes { "<span-id>": { plateSharpness, ghosting, maskStability, inlierRatio, temporalConsistency } }
— the exact shape footage-intake.mjs approve --metrics consumes. A metric that could
not be measured is emitted as null, which the quality gate reads as a DROP. That is
deliberate: "not measured" is not "fine".`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (n) =>
    flag(n)
      ? flag(n)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const die = (msg) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(2);
  };
  if (argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, QUALITY_FLAGS, QUALITY_BOOLEANS);
  if (stray.length) die(`unrecognised flag(s): ${stray.join(" ")}`);
  for (const required of ["analysis", "video", "out"])
    if (!flag(required)) die(`--${required} is required`);

  const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { decodePng } = await import("./png-codec.mjs");
  const { extractWindowFrames, ffmpegPreflight } = await import("./jen-frames-ffmpeg.mjs");
  const { REFERENCE_FRAMES_DIR } = await import("./paths.mjs");

  const analysisPath = flag("analysis");
  const video = flag("video");
  if (!existsSync(analysisPath)) die(`no analysis file at ${analysisPath}`);
  if (!existsSync(video)) die(`no video at ${video}`);
  const preflight = ffmpegPreflight();
  if (!preflight.ok) die(`${preflight.reason}. ${preflight.hint}`);

  const width = Number(flag("width") ?? 360);
  if (!(width > 0)) die("--width must be a positive number");
  const explain = argv.includes("--explain");
  const workRoot = flag("work") ?? join(REFERENCE_FRAMES_DIR, "quality");
  const spans = JSON.parse(readFileSync(analysisPath, "utf8")).spans ?? [];
  const wanted = list("spans");
  for (const id of wanted)
    if (!spans.some((s) => s.id === id)) die(`"${id}" is not a span this clip produced`);
  const picked = wanted.length ? spans.filter((s) => wanted.includes(s.id)) : spans;
  if (!picked.length) die("no spans to measure");

  const metricsBySpan = {};
  const explained = [];
  for (const span of picked) {
    const durationS = Number((span.endS - span.startS).toFixed(3));
    const fps = samplingFps(durationS);
    const dir = join(workRoot, span.id);
    const paths = extractWindowFrames({
      video,
      startS: span.startS,
      durationS,
      fps,
      width,
      outDir: dir,
      preflight,
    });
    // Decode once, keep the LUMA PLANE, drop the RGBA frame. A plane is a quarter the
    // size, and this is what bounds the resident set: the frame cap times a 360x779
    // plane is ~45 MB, where retaining the decoded RGBA frames would be ~180 MB — and
    // at native width ~717 MB, which is how the previous driver reached 1113 MB RSS.
    const planes = paths.map((p) => lumaPlane(decodePng(readFileSync(p))));
    const result = measureSpan({ planes, loadFrame: (i) => decodePng(readFileSync(paths[i])) });
    metricsBySpan[span.id] = result.metrics;
    rmSync(dir, { recursive: true, force: true });
    if (explain)
      explained.push(
        ...explainLines(span.id, result),
        `  sampled ${planes.length} frames @ ${fps}fps, ${width}px wide, span ${span.startS}-${span.endS}s`,
        "",
      );
    for (const note of result.notes) console.error(`[X] ${span.id} ${note}`);
  }
  const out = flag("out");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(metricsBySpan, null, 2)}\n`);
  if (explain) console.log(explained.join("\n"));
  else console.log(JSON.stringify(metricsBySpan, null, 2));
  process.exit(0);
}
