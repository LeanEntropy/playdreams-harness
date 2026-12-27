#!/usr/bin/env node
// footage-camera — PER-SPAN camera-motion classification for the reference
// footage intake (plan v2 I1). There is deliberately NO global `cameraModel`:
// one clip routinely contains a still menu, a scrolling gameplay stretch and a
// cut, and collapsing those into one model was v1's mistake. Each span is
// classified on its own.
//
// TWO INDEPENDENT SIGNALS, never averaged:
//   1. global drift-vs-jitter  — does the span move at all, and coherently?
//   2. corner-vs-centre        — is the motion uniform, radial (zoom/parallax),
//                                or differential?
// When the signals contradict each other the verdict is `unknown` WITH the two
// readings recorded. An average of two disagreeing measurements is a number
// nobody measured, and plan §9 forbids inventing one.
//
// Regimes: static | affine | parallax-zoom | mixed | unknown.
// `affine` carries `shakeOnly` when the motion is incoherent (handheld/UI shake
// rather than a pan) — and shake-only STILL requires registration before any
// plate-class operation, which is what plateOperationDecision enforces.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { estimateTranslation, samplingRegions } from "./footage-pixels.mjs";

export const REGIMES = ["static", "affine", "parallax-zoom", "mixed", "unknown"];

// UNBENCHMARKED (plan §11 I5): every threshold here is a stated starting point,
// not a measured one. Until the I5 corpus produces a precision figure and a regime
// limit, this classifier is `experimental` and runs with mandatory human
// confirmation — which is exactly how I1 specifies it.
export const CAMERA_DEFAULTS = {
  maxShift: 6, // +/- pixel search radius per pair
  staticPixels: 0.35, // per-frame path length below which the span does not translate
  residualLuma: 6, // post-alignment mean-abs-luma residual that still counts as motion
  coherentMin: 0.6, // drift/path at or above which motion is a coherent pan
  uniformTol: 1.0, // per-frame spread across regions that still reads as uniform
  radialMin: 0.6, // share of corner motion pointing radially (zoom/parallax)
  radialCorners: 3, // corners that must agree on the radial SIGN before calling zoom
  minMovingRegions: 3, // of the five regions, how many must move before the FRAME moves
  minDecidedFrac: 0.6, // fraction of region estimates that must be DECIDED
};

const hyp = (x, y) => Math.hypot(x, y);

// ── signal 1: global drift vs jitter ─────────────────────────────────────────

// Frame-to-frame whole-frame translation over a span.
export function translationSeries(frames, { maxShift = CAMERA_DEFAULTS.maxShift } = {}) {
  const out = [];
  for (let i = 1; i < frames.length; i++) {
    const f = frames[i];
    const region = { x: 0, y: 0, w: f.width, h: f.height };
    out.push(estimateTranslation(frames[i - 1], f, region, { maxShift }));
  }
  return out;
}

// DRIFT is the net displacement; PATH is the distance travelled. A pan has
// drift ~ path; a shake travels far and arrives nowhere. That ratio is the whole
// signal, and it is the one thing vidstab's drift/jitter split actually gives us.
export function driftVsJitter(series, opts = {}) {
  const { staticPixels, coherentMin, residualLuma } = { ...CAMERA_DEFAULTS, ...opts };
  const n = series.length;
  let sx = 0;
  let sy = 0;
  let path = 0;
  let residual = 0;
  for (const s of series) {
    sx += s.dx;
    sy += s.dy;
    path += hyp(s.dx, s.dy);
    residual += Number.isFinite(s.score) ? s.score : 0;
  }
  const driftMag = hyp(sx, sy);
  const perFramePath = n ? path / n : 0;
  const meanResidual = n ? residual / n : 0;
  // Translation alone cannot see a zoom: a symmetric push has ZERO net shift while
  // every pixel moves. So "does it move" is translation OR post-alignment residual —
  // otherwise signal 1 would report "still" on a zoom and contradict signal 2 for
  // no reason but its own blind spot.
  const translating = perFramePath > staticPixels;
  const deforming = meanResidual > residualLuma;
  const motionPresent = translating || deforming;
  const coherence = path > 0 ? driftMag / path : 1;
  return {
    signal: "drift-vs-jitter",
    frames: n + (n ? 1 : 0),
    driftMag: Number(driftMag.toFixed(3)),
    pathLength: Number(path.toFixed(3)),
    perFramePath: Number(perFramePath.toFixed(3)),
    meanResidual: Number(meanResidual.toFixed(3)),
    coherence: Number(coherence.toFixed(3)),
    motionPresent,
    shakeOnly: translating && coherence < coherentMin,
    verdict: !motionPresent
      ? "still"
      : !translating
        ? "moving-nonrigid"
        : coherence < coherentMin
          ? "moving-shake"
          : "moving-coherent",
  };
}

// ── signal 2: corner vs centre ───────────────────────────────────────────────

// Cumulative per-region translation, normalised per frame pair. `decidedFrac` is
// the share of estimates whose SAD minimum was actually decided — a featureless
// region produces a confident-looking (0,0) that means nothing, so an
// under-decided signal reports `unknown` instead of "still".
export function regionMotion(frames, opts = {}) {
  const {
    maxShift,
    uniformTol,
    radialMin,
    radialCorners,
    staticPixels,
    minMovingRegions,
    minDecidedFrac,
  } = {
    ...CAMERA_DEFAULTS,
    ...opts,
  };
  const pairs = Math.max(0, frames.length - 1);
  if (pairs === 0)
    return {
      signal: "corner-vs-centre",
      verdict: "unknown",
      reason: "span has fewer than two frames",
    };
  const regions = samplingRegions(frames[0]);
  const acc = {};
  let decided = 0;
  let total = 0;
  let residual = 0;
  for (const [name, r] of Object.entries(regions)) {
    acc[name] = { dx: 0, dy: 0 };
    for (let i = 1; i < frames.length; i++) {
      const e = estimateTranslation(frames[i - 1], frames[i], r, { maxShift });
      acc[name].dx += e.dx;
      acc[name].dy += e.dy;
      residual += Number.isFinite(e.score) ? e.score : 0;
      total++;
      if (e.decided) decided++;
    }
  }
  const vec = {};
  for (const [name, v] of Object.entries(acc)) vec[name] = { dx: v.dx / pairs, dy: v.dy / pairs };
  const decidedFrac = total ? decided / total : 0;
  if (decidedFrac < minDecidedFrac)
    return {
      signal: "corner-vs-centre",
      verdict: "unknown",
      decidedFrac: Number(decidedFrac.toFixed(3)),
      vectors: vec,
      reason: `only ${(decidedFrac * 100).toFixed(0)}% of region estimates were decided — too featureless to classify`,
    };
  const names = Object.keys(vec);
  let spread = 0;
  for (const a of names)
    for (const b of names)
      spread = Math.max(spread, hyp(vec[a].dx - vec[b].dx, vec[a].dy - vec[b].dy));
  const meanResidual = total ? residual / total : 0;
  // "The FRAME moves" is a MAJORITY of the sampling regions moving — not any one of
  // them. A static-camera 2D puzzle game has entities sliding around inside an
  // otherwise fixed frame all the time; counting one moving corner as camera motion
  // would make the normal case contradict signal 1 and resolve everything to
  // `unknown`. Local content motion is content, not camera.
  const movingRegions = names.filter((n) => hyp(vec[n].dx, vec[n].dy) > staticPixels).length;
  const motionPresent = movingRegions >= minMovingRegions;
  const radial = radialSignature(vec, regions, frames[0]);
  let verdict = "uniform";
  if (!motionPresent) verdict = "still";
  else if (spread <= uniformTol) verdict = "uniform";
  else if (radial.share >= radialMin && radial.agreeingCorners >= radialCorners) verdict = "radial";
  else verdict = "differential";
  return {
    signal: "corner-vs-centre",
    verdict,
    motionPresent,
    movingRegions,
    spread: Number(spread.toFixed(3)),
    meanResidual: Number(meanResidual.toFixed(3)),
    radialShare: Number(radial.share.toFixed(3)),
    agreeingCorners: radial.agreeingCorners,
    decidedFrac: Number(decidedFrac.toFixed(3)),
    vectors: vec,
  };
}

// The zoom/parallax fingerprint: corner motion that points ALONG the ray from the
// frame centre, and — the part that stops one drifting sprite masquerading as a
// camera push — points the SAME WAY (all out, or all in) on at least
// `radialCorners` of the four. A single moving corner scores a high share by
// accident; it can never score agreement.
function radialSignature(vec, regions, frame) {
  const cx = frame.width / 2;
  const cy = frame.height / 2;
  let radial = 0;
  let magnitude = 0;
  let outward = 0;
  let inward = 0;
  for (const name of ["nw", "ne", "sw", "se"]) {
    const r = regions[name];
    const rx = r.x + r.w / 2 - cx;
    const ry = r.y + r.h / 2 - cy;
    const rl = hyp(rx, ry) || 1;
    const v = vec[name];
    const m = hyp(v.dx, v.dy);
    const proj = (v.dx * rx + v.dy * ry) / rl;
    magnitude += m;
    radial += Math.abs(proj);
    if (Math.abs(proj) > 0.25) proj > 0 ? outward++ : inward++;
  }
  return {
    share: magnitude > 0 ? radial / magnitude : 0,
    agreeingCorners: Math.max(outward, inward),
  };
}

// ── the combined per-span verdict ────────────────────────────────────────────

// Combine the two signals WITHOUT averaging. They answer different questions —
// signal 1 "does it move", signal 2 "is the motion uniform" — so the only
// contradiction possible is on the shared axis (motion present or not), and a
// contradiction resolves to `unknown`, never to a blend or a preferred signal.
export function classifySpan(frames, opts = {}) {
  return combineSignals(
    driftVsJitter(translationSeries(frames, opts), opts),
    regionMotion(frames, opts),
  );
}

// The combination rule, exposed on its own so the disagreement branch is testable
// without having to synthesize footage that fools one detector.
export function combineSignals(drift, regions) {
  const signals = { drift, regions };
  if (regions.verdict === "unknown")
    return {
      regime: "unknown",
      shakeOnly: false,
      agreement: false,
      reason: regions.reason,
      signals,
    };
  if (drift.motionPresent !== regions.motionPresent)
    return {
      regime: "unknown",
      shakeOnly: false,
      agreement: false,
      reason: `signals disagree on whether the span moves (drift-vs-jitter: ${drift.verdict}, corner-vs-centre: ${regions.verdict}) — recorded as unknown, never averaged`,
      signals,
    };
  if (!drift.motionPresent)
    return {
      regime: "static",
      shakeOnly: false,
      agreement: true,
      reason: "no motion on either signal",
      signals,
    };
  if (regions.verdict === "radial")
    return {
      regime: "parallax-zoom",
      shakeOnly: false,
      agreement: true,
      reason: "corner motion is radial about the frame centre",
      signals,
    };
  if (regions.verdict === "uniform")
    return {
      regime: "affine",
      shakeOnly: drift.shakeOnly,
      agreement: true,
      reason: drift.shakeOnly
        ? "uniform, incoherent motion — shake rather than a pan"
        : "uniform, coherent motion",
      signals,
    };
  return {
    regime: "mixed",
    shakeOnly: false,
    agreement: true,
    reason: "region motion is non-uniform and non-radial",
    signals,
  };
}

// ── resolution: the classifier's own blind spot ──────────────────────────────

// The frame width every pixel-domain threshold above was stated at — a 720-wide
// phone capture. Anything narrower is a PROXY and is treated as one.
export const CLASSIFY_REFERENCE_WIDTH = 720;

// The frame-count floor below which NO signal may produce a verdict. Both signals
// are means over frame PAIRS; at three or four pairs a single mis-matched block
// moves the mean enough to manufacture a coherence or a radial share out of noise.
// This is a hard floor, checked before the signals run — not a tie-breaker they
// get to argue with.
export const MIN_CLASSIFY_FRAMES = 8;

// Frames per second the CLI samples a span at. Camera regime is a second-scale
// property (a pan lasts a second, a cut does not), so 5 fps resolves it while
// keeping the pair count — and therefore the runtime — linear in span seconds.
export const CLASSIFY_FPS = 5;

// DOWNSCALING IS NOT VERDICT-NEUTRAL, AND IT DOES NOT FAIL SAFE. Measured on a real
// run: one span classified `unknown` ("too featureless") at native 720 px and a
// confident `parallax-zoom` at 180 px. Losing pixels moved it TOWARD confidence,
// because a coarse SAD surface has fewer, deeper minima and every one of them looks
// decided. So the two threshold families are scaled in OPPOSITE directions:
//
//   pixel-domain (maxShift, staticPixels, uniformTol) scale DOWN with the frames,
//     so "0.35 px of drift" keeps meaning the same physical motion at any width;
//   confidence-domain (minDecidedFrac, radialMin, radialCorners) are HARDENED as
//     resolution drops, so a proxy must clear a higher bar than the native frames
//     would have to earn the same verdict, and falls to `unknown` when it cannot.
//
// residualLuma and coherentMin are deliberately NOT scaled: one is a luma
// magnitude and one is a dimensionless ratio, and neither is denominated in pixels.
export function scaledDefaults(
  width,
  { base = CAMERA_DEFAULTS, referenceWidth = CLASSIFY_REFERENCE_WIDTH } = {},
) {
  const scale = width > 0 ? Math.min(1, width / referenceWidth) : 1;
  const penalty = 1 / scale; // 1 at native, 2 at half width, 4 at a quarter
  // Move a threshold the remaining fraction of the way to 1 in proportion to how
  // much resolution was thrown away. Never past 0.95: a bar nothing can clear is a
  // refusal to classify, not a stricter classifier.
  const harden = (v) => Number(Math.min(0.95, v + (1 - v) * (1 - 1 / penalty)).toFixed(3));
  return {
    ...base,
    maxShift: Math.max(2, Math.round(base.maxShift * scale)),
    staticPixels: Number((base.staticPixels * scale).toFixed(4)),
    uniformTol: Number((base.uniformTol * scale).toFixed(4)),
    minDecidedFrac: harden(base.minDecidedFrac),
    radialMin: harden(base.radialMin),
    // Below half resolution a zoom must agree on ALL FOUR corners. Three-of-four is
    // exactly what the false `parallax-zoom` above cleared, on noise.
    radialCorners: penalty > 2 ? 4 : base.radialCorners,
    scale: Number(scale.toFixed(4)),
    confidencePenalty: Number(penalty.toFixed(3)),
  };
}

// classifySpan with the resolution contract applied and the provenance attached.
// WRAPS classifySpan — the combination rule is untouched, because a verdict that
// changed with the wrapper would be a different classifier wearing the same name.
export function classifySpanAtWidth(
  frames,
  { width, referenceWidth, minFrames, ...overrides } = {},
) {
  const opts = { ...scaledDefaults(width, { referenceWidth }), ...overrides };
  const floor = minFrames ?? MIN_CLASSIFY_FRAMES;
  const provenance = {
    width,
    referenceWidth: referenceWidth ?? CLASSIFY_REFERENCE_WIDTH,
    frames: frames.length,
    minFrames: floor,
    thresholds: opts,
  };
  if (frames.length < floor)
    return {
      regime: "unknown",
      shakeOnly: false,
      agreement: false,
      reason: `span decoded ${frames.length} frame(s) and the floor is ${floor} — too few pairs for either signal to mean anything, so the verdict is unknown regardless of what they read`,
      signals: null,
      provenance,
    };
  return { ...classifySpan(frames, opts), provenance };
}

// An array-SHAPED view over frames that live on disk, holding at most `cache` of
// them at once. classifySpan takes an array and walks it FORWARD, touching only
// i-1 and i, six times over (once for the global series, once per sampling region) —
// so insertion order IS recency and evicting the oldest is a correct sliding window.
//
// WHY IT EXISTS: a hand-written driver that retained every decoded frame reached
// 1113 MB RSS and was still climbing when it was killed — 283 frames of a 56 s
// 720x1558 clip at 4.49 MB each. Re-decoding a frame costs milliseconds; retaining
// all of them costs the machine. (`footage-quality.mjs` solves the same problem a
// different way, by keeping luma planes and dropping the RGBA frames; that path
// needs only luma, this one needs the images, so the two fixes do not overlap.)
export function lazyFrameWindow(paths, { load, cache = 4 } = {}) {
  const held = new Map();
  const get = (i) => {
    if (held.has(i)) return held.get(i);
    const frame = load(paths[i]);
    held.set(i, frame);
    while (held.size > cache) held.delete(held.keys().next().value);
    return frame;
  };
  return new Proxy(
    { length: paths.length },
    {
      get(target, key) {
        if (key === "length") return paths.length;
        const i = typeof key === "string" ? Number(key) : Number.NaN;
        return Number.isInteger(i) && i >= 0 && i < paths.length ? get(i) : target[key];
      },
    },
  );
}

// The refusals these classifications feed (registration, plate-class operations,
// post-registration quality, the clip-level span-set decision) live in
// footage-refusals.mjs — a separate module because they are gates, not detectors.
//
// NOTHING DOWNSTREAM MAY CONSUME THESE CLASSIFICATIONS DIRECTLY. They are an input to
// footage-intake.mjs, the intake state machine that owns progression and is the only thing that may
// issue permission to proceed; plate-class work and every downstream emission go through its
// `plateOperation` / `downstreamSpanSet` entry points, which refuse without a validated-span token.
// Calling a predicate here and acting on its answer is exactly the bypass finding #6 named.

// ── CLI ──────────────────────────────────────────────────────────────────────

export const CLASSIFY_FLAGS = new Set([
  "analysis",
  "video",
  "spans",
  "width",
  "fps",
  "work",
  "out",
]);
const CLASSIFY_BOOLEANS = new Set([]);

// Every `--name` in argv that is not a declared flag. A flag's VALUE is skipped, so
// a value that happens to look like a flag is not reported as one — and a value
// MISSING after a known flag lets the next real flag be consumed, which is exactly
// the shape a required-flag check catches a moment later.
//
// WHY THIS IS LOAD-BEARING: this CLI used to accept `--analysis X --video Y --span Z`,
// ignore all three, print a self-description and EXIT 0. The caller reads a zero and a
// JSON object and believes it classified something. That is the same defect as
// `footage-clips.mjs --help` quietly emitting a degraded brief: silent fall-through to
// a plausible-looking wrong answer. An unrecognised flag is now a nonzero exit.
export function unknownFlags(argv, known = CLASSIFY_FLAGS, booleans = CLASSIFY_BOOLEANS) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const name = token.slice(2).split("=")[0];
    if (!known.has(name)) {
      out.push(token);
      continue;
    }
    if (!booleans.has(name) && !token.includes("=")) i++; // the next token is its value
  }
  return out;
}

const USAGE = `usage:
  node footage-camera.mjs classify --analysis <footage-analysis.json> --video <path> --out <classifications.json>
                                   [--spans span-02,span-04] [--width ${CLASSIFY_REFERENCE_WIDTH}] [--fps ${CLASSIFY_FPS}] [--work <dir>]
  node footage-camera.mjs defaults     # the regimes and thresholds this classifier declares
  node footage-camera.mjs --help

classify decodes each span's frames at --width, classifies it, and writes the map
footage-intake.mjs classify --classifications consumes. --width below ${CLASSIFY_REFERENCE_WIDTH} is a PROXY:
the confidence thresholds harden with the downscale and the verdict may become unknown.`;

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
          .map((x) => x.trim())
          .filter(Boolean)
      : [];
  const die = (msg) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(2);
  };
  const cmd = argv[0];
  // No arguments at all keeps the old read-only self-description — the one behaviour
  // that was never a lie about what ran.
  if (!cmd || cmd === "defaults") {
    console.log(
      JSON.stringify(
        {
          regimes: REGIMES,
          defaults: CAMERA_DEFAULTS,
          referenceWidth: CLASSIFY_REFERENCE_WIDTH,
          minFrames: MIN_CLASSIFY_FRAMES,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(USAGE);
    process.exit(0);
  }
  if (cmd !== "classify") die(`unknown command "${cmd}"`);
  const stray = unknownFlags(argv.slice(1));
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

  const width = Number(flag("width") ?? CLASSIFY_REFERENCE_WIDTH);
  const fps = Number(flag("fps") ?? CLASSIFY_FPS);
  if (!(width > 0) || !(fps > 0)) die("--width and --fps must be positive numbers");
  const workRoot = flag("work") ?? join(REFERENCE_FRAMES_DIR, "camera");
  const spans = JSON.parse(readFileSync(analysisPath, "utf8")).spans ?? [];
  const wanted = list("spans");
  for (const id of wanted)
    if (!spans.some((sp) => sp.id === id)) die(`"${id}" is not a span this clip produced`);
  const picked = wanted.length ? spans.filter((sp) => wanted.includes(sp.id)) : spans;
  if (!picked.length) die("no spans to classify");

  const classifications = {};
  for (const span of picked) {
    const dir = join(workRoot, span.id);
    const paths = extractWindowFrames({
      video,
      startS: span.startS,
      durationS: Number((span.endS - span.startS).toFixed(3)),
      fps,
      width,
      outDir: dir,
      preflight,
    });
    // The frames stay on disk and are decoded through the sliding window; only the
    // classification survives the span. Nothing here holds an image.
    const frames = lazyFrameWindow(paths, { load: (fp) => decodePng(readFileSync(fp)) });
    const c = classifySpanAtWidth(frames, { width });
    classifications[span.id] = {
      ...c,
      provenance: {
        ...c.provenance,
        video,
        spanId: span.id,
        startS: span.startS,
        endS: span.endS,
        fps,
        decodedFrames: paths.length,
      },
    };
    rmSync(dir, { recursive: true, force: true });
    console.error(
      `[V] ${span.id} ${span.startS}-${span.endS}s (${paths.length}f @ ${width}px): ${c.regime}${c.shakeOnly ? " (shake-only)" : ""}`,
    );
  }
  const out = flag("out");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(classifications, null, 2)}\n`);
  console.log(JSON.stringify(classifications, null, 2));
  process.exit(0);
}
