import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { unknownFlags } from "./footage-camera.mjs";
import {
  blockGrid,
  dominantShift,
  explainLines,
  foregroundMask,
  ghosting,
  inlierPairIndices,
  inlierRatio,
  lumaPlane,
  METRIC_NAMES,
  maskStability,
  measureSpan,
  plateSharpness,
  QUALITY_DEFAULTS,
  QUALITY_FLAGS,
  QUALITY_SAMPLING,
  samplingFps,
  temporalComposite,
  temporalConsistency,
  varianceOfLaplacian,
} from "./footage-quality.mjs";
import { spanQualityGate } from "./footage-refusals.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

// ── synthesized frames, same construction as footage-camera.test.mjs: a smooth
// aperiodic texture sampled at world coordinates, so the expected answer is known.
const W = 64;
const tex = (x, y) => 128 + 90 * Math.sin(x * 0.35) * Math.cos(y * 0.27);
function frameOf(sample, w = W, h = W) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = sample(x, y);
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}
const clip = (n, offsetAt, w = W, h = W) =>
  Array.from({ length: n }, (_, k) => frameOf(offsetAt(k), w, h));

const staticClip = (n = 10, w = W, h = W) => clip(n, () => (x, y) => tex(x, y), w, h);
const flatClip = (n = 10) => clip(n, () => () => 120);
// Every frame a different phase: the whole frame turns over between samples, which is
// exactly the span a temporal median would average into something never on screen.
const churnClip = (n = 10) =>
  clip(n, (k) => (x, y) => 128 + 110 * Math.sin(x * 0.31 + k * 1.7) * Math.cos(y * 0.29 + k * 2.3));
// A static plate with one sprite sliding across it — the normal gameplay case.
const spriteClip = (n = 10) =>
  clip(n, (k) => (x, y) => (x > 10 + 3 * k && x < 22 + 3 * k && y > 20 && y < 34 ? 20 : tex(x, y)));

const planesOf = (frames) => frames.map(lumaPlane);

test("all five gated metric names are produced, and only those", () => {
  const r = measureSpan({ planes: planesOf(staticClip()), loadFrame: (i) => staticClip()[i] });
  assert.deepEqual(Object.keys(r.metrics).sort(), [...METRIC_NAMES].sort());
  assert.equal(METRIC_NAMES.length, 5);
});

test("a static, textured span measures all five and passes the gate", () => {
  const frames = staticClip();
  const r = measureSpan({ planes: planesOf(frames), loadFrame: (i) => frames[i] });
  for (const name of METRIC_NAMES)
    assert.equal(typeof r.metrics[name], "number", `${name}: ${JSON.stringify(r.detail[name])}`);
  assert.equal(spanQualityGate(r.metrics).ok, true, JSON.stringify(r.metrics));
  assert.deepEqual(r.notes, []);
});

test("TOO FEW FRAMES emits five nulls, never a fabricated pass", () => {
  const r = measureSpan({ planes: planesOf(staticClip(3)), loadFrame: (i) => staticClip(3)[i] });
  for (const name of METRIC_NAMES) assert.equal(r.metrics[name], null);
  const gate = spanQualityGate(r.metrics);
  assert.equal(gate.ok, false);
  assert.equal(gate.reasons.length, 5);
  assert.match(gate.reasons.join(" "), /not measured/);
  assert.match(r.notes.join(" "), /floor is 6/);
});

test("a FEATURELESS span cannot produce an inlier ratio — it is null, not 1.0", () => {
  const frames = flatClip();
  const r = measureSpan({ planes: planesOf(frames), loadFrame: (i) => frames[i] });
  assert.equal(r.metrics.inlierRatio, null, JSON.stringify(r.detail.inlierRatio));
  assert.match(r.detail.inlierRatio.reason, /NOT measured/);
  assert.equal(spanQualityGate(r.metrics).ok, false);
  // ...and its sharpness is a real 0, not a null: a flat plate WAS measured, and it failed.
  assert.equal(r.metrics.plateSharpness, 0);
});

test("no RGBA frames supplied means inlierRatio is NOT MEASURED — an absent input is not a pass", () => {
  const r = measureSpan({ planes: planesOf(staticClip()) });
  assert.equal(r.metrics.inlierRatio, null);
  assert.match(r.detail.inlierRatio.reason, /NOT measured/);
  assert.equal(spanQualityGate(r.metrics).ok, false);
});

test("the producer can FAIL a span: churning content fails temporalConsistency and ghosting", () => {
  const frames = churnClip();
  const r = measureSpan({ planes: planesOf(frames), loadFrame: (i) => frames[i] });
  assert.ok(
    r.metrics.temporalConsistency < 0.7,
    `temporalConsistency=${r.metrics.temporalConsistency}`,
  );
  assert.ok(r.metrics.ghosting > 0.25, `ghosting=${r.metrics.ghosting}`);
  const gate = spanQualityGate(r.metrics);
  assert.equal(gate.ok, false);
  assert.match(gate.reasons.join(" "), /temporalConsistency|ghosting/);
});

test("a static plate scores strictly better than a churning one on every directional metric", () => {
  const s = measureSpan({ planes: planesOf(staticClip()) }).metrics;
  const c = measureSpan({ planes: planesOf(churnClip()) }).metrics;
  assert.ok(s.temporalConsistency > c.temporalConsistency);
  assert.ok(s.ghosting < c.ghosting);
  assert.ok(s.maskStability > c.maskStability);
});

test("plateSharpness normalisation is the stated saturating curve, not a tuned constant", () => {
  const sharp = plateSharpness(planesOf(staticClip()));
  assert.equal(
    sharp.value,
    Number((sharp.raw / (sharp.raw + QUALITY_DEFAULTS.sharpnessHalf)).toFixed(3)),
  );
  assert.match(sharp.normalisation, /variance-of-Laplacian/);
  // The half-point maps to exactly 0.5 — the property that makes it citable.
  const half = QUALITY_DEFAULTS.sharpnessHalf;
  assert.equal(Number((half / (half + half)).toFixed(3)), 0.5);
  assert.equal(varianceOfLaplacian(lumaPlane(frameOf(() => 90))), 0);
});

test("temporalConsistency is 1 on a frozen span and drops with frame-to-frame difference", () => {
  assert.equal(temporalConsistency(planesOf(staticClip())).value, 1);
  assert.ok(temporalConsistency(planesOf(churnClip())).value < 1);
  assert.equal(temporalConsistency(planesOf(staticClip(1))).value, null);
});

test("ghosting counts pixels the span DISAGREES with its own median about", () => {
  // A sprite occupying a strip for part of the span leaves those pixels unsupported.
  const withSprite = ghosting(temporalComposite(planesOf(spriteClip()), QUALITY_DEFAULTS)).value;
  const clean = ghosting(temporalComposite(planesOf(staticClip()), QUALITY_DEFAULTS)).value;
  assert.equal(clean, 0);
  assert.ok(withSprite > clean, `sprite=${withSprite} clean=${clean}`);
});

test("maskStability treats a still span as perfectly stable and reports WHY", () => {
  const planes = planesOf(staticClip());
  const r = maskStability(planes, temporalComposite(planes, QUALITY_DEFAULTS), QUALITY_DEFAULTS);
  assert.equal(r.value, 1);
  assert.equal(r.emptyPairs, planes.length - 1); // stable because still, and it says so
  assert.equal(maskStability(planesOf(staticClip(1)), { data: [] }, QUALITY_DEFAULTS).value, null);
});

test("CODEC SPECKLE on a frozen span is not an unstable mask — erosion is why", () => {
  // One deviating pixel per frame, never in the same place: exactly what a lossy
  // screen capture puts on a completely static frame. Un-eroded, consecutive masks
  // never intersect and the IoU is 0; the span is frozen and should score 1.
  let seed = 7;
  const speckled = clip(10, (k) => (x, y) => {
    seed = (seed * 1103515245 + 12345 + k) & 0x7fffffff;
    return (x * 7 + y * 11 + seed) % 997 === 0 ? 255 : tex(x, y);
  });
  const planes = planesOf(speckled);
  const composite = temporalComposite(planes, QUALITY_DEFAULTS);
  const eroded = foregroundMask(planes[0], composite.data, QUALITY_DEFAULTS);
  assert.equal(
    eroded.reduce((a, b) => a + b, 0),
    0,
    "isolated pixels survived the erosion",
  );
  assert.equal(maskStability(planes, composite, QUALITY_DEFAULTS).value, 1);
});

test("a real sprite SURVIVES the erosion — the mask is denoised, not deleted", () => {
  const planes = planesOf(spriteClip());
  const composite = temporalComposite(planes, QUALITY_DEFAULTS);
  const mask = foregroundMask(planes[0], composite.data, QUALITY_DEFAULTS);
  assert.ok(mask.reduce((a, b) => a + b, 0) > 50, "the 12x14 sprite was eroded away");
  const r = maskStability(planes, composite, QUALITY_DEFAULTS);
  assert.ok(r.value < 1 && r.value > 0, `sprite mask stability=${r.value}`);
  assert.ok(r.emptyPairs < planes.length - 1);
});

test("inlierRatio excludes undecided blocks but refuses to answer on too few of them", () => {
  const flat = flatClip(3);
  const r = inlierRatio([[flat[0], flat[1]]]);
  assert.equal(r.value, null);
  assert.ok(r.decidedFrac < QUALITY_DEFAULTS.minDecidedFrac);
  const s = staticClip(3);
  const ok = inlierRatio([[s[0], s[1]]]);
  assert.equal(ok.value, 1);
  assert.equal(ok.decidedFrac, 1);
});

test("dominantShift breaks ties toward the smaller shift, never by iteration order", () => {
  const est = [
    { dx: 3, dy: 3, decided: true },
    { dx: 0, dy: 1, decided: true },
  ];
  assert.deepEqual({ dx: dominantShift(est).dx, dy: dominantShift(est).dy }, { dx: 0, dy: 1 });
  assert.deepEqual({ ...dominantShift([...est].reverse()) }.dx, 0);
  assert.equal(dominantShift([]), null);
});

test("block grid and pair sampling span the whole frame and the whole span", () => {
  const g = blockGrid(frameOf(() => 1, 100, 200));
  assert.equal(g.length, QUALITY_DEFAULTS.blocks ** 2);
  assert.equal(g[0].x, 0);
  assert.equal(g.at(-1).x + g.at(-1).w, 100);
  assert.deepEqual(inlierPairIndices(4), [1, 2, 3]);
  assert.equal(inlierPairIndices(50).length, QUALITY_DEFAULTS.maxInlierPairs);
  assert.equal(inlierPairIndices(50).at(-1), 49);
  assert.deepEqual(inlierPairIndices(1), []);
});

test("the sample INTERVAL is fixed across spans — it is the unit three metrics are in", () => {
  const { fps, maxFrames, minFps } = QUALITY_SAMPLING;
  assert.equal(samplingFps(2), fps); // a 1.8 s span and...
  assert.equal(samplingFps(20), fps); // ...a 19.6 s one are measured at the SAME rate
  assert.equal(
    samplingFps(maxFrames / fps + 10),
    Number((maxFrames / (maxFrames / fps + 10)).toFixed(4)),
  );
  assert.ok(samplingFps(10_000) >= minFps); // the cap only ever lowers the rate, to a floor
});

test("--explain reports the raw value, the normalisation and the threshold faced", () => {
  const frames = staticClip();
  const lines = explainLines(
    "span-04",
    measureSpan({ planes: planesOf(frames), loadFrame: (i) => frames[i] }),
  ).join("\n");
  for (const name of METRIC_NAMES) assert.match(lines, new RegExp(name));
  assert.match(lines, />= 0\.35/); // the plateSharpness floor
  assert.match(lines, /<= 0\.25/); // the ghosting ceiling
  assert.match(lines, /raw=/);
  assert.match(lines, /variance-of-Laplacian/);
});

test("every declared flag is accepted, including the valueless --explain", () => {
  // A boolean flag left out of the DECLARED set reads as unrecognised and exits
  // nonzero — which is what this producer did to its own --explain on first run.
  assert.deepEqual(
    unknownFlags(
      ["--analysis", "a.json", "--video", "v.mov", "--out", "m.json", "--explain"],
      QUALITY_FLAGS,
      new Set(["explain"]),
    ),
    [],
  );
  assert.ok(QUALITY_FLAGS.has("explain"));
  assert.deepEqual(unknownFlags(["--metrics", "m.json"], QUALITY_FLAGS, new Set(["explain"])), [
    "--metrics",
  ]);
});

// ── REALISTIC CAPTURE RESOLUTION ─────────────────────────────────────────────
// The existing camera tests run at 48x48. The reference clip is 720x1558, and the
// gap between those two is exactly why a memory defect (1113 MB RSS and climbing on
// a 56 s clip) survived a green test suite. This one runs the real decode path — PNG
// on disk, decoded one frame at a time — at capture resolution.

test("measures a 720x1558 span through the real PNG decode path with a bounded resident set", () => {
  const dir = makeTempDir("fq-native-");
  try {
    const frames = staticClip(8, 720, 1558);
    const paths = frames.map((f, i) => {
      const p = join(dir, `f_${String(i + 1).padStart(3, "0")}.png`);
      writeFileSync(p, encodePng(f));
      return p;
    });
    // Only the luma planes are retained; the RGBA frames are decoded on demand and
    // dropped. 8 native frames are ~36 MB as RGBA and ~9 MB as planes.
    const planes = paths.map((p) => lumaPlane(decodePng(readFileSync(p))));
    assert.equal(planes[0].width, 720);
    assert.equal(planes[0].height, 1558);
    const before = process.memoryUsage().heapUsed;
    const r = measureSpan({
      planes,
      loadFrame: (i) => decodePng(readFileSync(paths[i])),
      opts: { maxInlierPairs: 2 },
    });
    const grew = (process.memoryUsage().heapUsed - before) / 1e6;
    for (const name of METRIC_NAMES) assert.equal(typeof r.metrics[name], "number", name);
    assert.equal(spanQualityGate(r.metrics).ok, true, JSON.stringify(r.metrics));
    // Retaining every decoded RGBA frame would be ~36 MB on top of the planes; the
    // pair-at-a-time inlier pass must not approach that.
    assert.ok(grew < 25, `measureSpan grew the heap by ${grew.toFixed(1)} MB at 720x1558`);
    // Sharpness is resolution-dependent, so the width belongs in provenance — this
    // asserts the two widths genuinely disagree rather than trusting that they do.
    const small = measureSpan({ planes: planesOf(staticClip(8)) }).metrics.plateSharpness;
    assert.notEqual(small, r.metrics.plateSharpness);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
