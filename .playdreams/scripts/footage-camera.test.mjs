import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAMERA_DEFAULTS,
  CLASSIFY_REFERENCE_WIDTH,
  classifySpan,
  classifySpanAtWidth,
  combineSignals,
  driftVsJitter,
  lazyFrameWindow,
  MIN_CLASSIFY_FRAMES,
  REGIMES,
  regionMotion,
  scaledDefaults,
  translationSeries,
} from "./footage-camera.mjs";
import {
  plateOperationDecision,
  requiresRegistration,
  spanQualityGate,
  spanSetDecision,
} from "./footage-refusals.mjs";

// ── synthesized frames (plan §13.1): a smooth, aperiodic-enough texture sampled
// at world coordinates. Translating the sampling origin translates the CONTENT,
// so the expected answer is known exactly and the whole fixture is ~10 lines.
const W = 48;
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
const clip = (n, offsetAt) => Array.from({ length: n }, (_, k) => frameOf(offsetAt(k)));

const staticClip = (n = 6) => clip(n, () => (x, y) => tex(x, y));
const panClip = (n = 6) => clip(n, (k) => (x, y) => tex(x + 3 * k, y)); // coherent drift
const shakeClip = (n = 6) => clip(n, (k) => (x, y) => tex(x + (k % 2 ? 3 : 0), y)); // travels, arrives nowhere
const zoomClip = (n = 6) =>
  clip(n, (k) => {
    const s = 1 + 0.06 * k;
    return (x, y) => tex(W / 2 + (x - W / 2) * s, W / 2 + (y - W / 2) * s);
  });
// One corner's content slides; the frame does not. The normal static-camera
// puzzle-game case: an entity moves, the camera does not.
const movingEntityClip = (n = 6) =>
  clip(n, (k) => (x, y) => (x < W * 0.3 && y < W * 0.3 ? tex(x + 2 * k, y - 2 * k) : tex(x, y)));
// Two halves scrolling at DIFFERENT speeds: parallax layers, non-uniform and
// non-radial (the two left corners push out, the two right corners pull in).
const parallaxLayersClip = (n = 6) =>
  clip(n, (k) => (x, y) => (x < W / 2 ? tex(x + 3 * k, y) : tex(x + 1 * k, y)));
const flatClip = (n = 6) => clip(n, () => () => 120);

test("a static span classifies as static", () => {
  const c = classifySpan(staticClip());
  assert.equal(c.regime, "static");
  assert.equal(c.shakeOnly, false);
  assert.equal(c.agreement, true);
});

test("a translating span classifies as affine with coherent drift, not shake", () => {
  const c = classifySpan(panClip());
  assert.equal(c.regime, "affine");
  assert.equal(c.shakeOnly, false);
  assert.ok(
    c.signals.drift.coherence >= CAMERA_DEFAULTS.coherentMin,
    JSON.stringify(c.signals.drift),
  );
});

test("a jittering span classifies as affine + shakeOnly (travels far, arrives nowhere)", () => {
  const c = classifySpan(shakeClip());
  assert.equal(c.regime, "affine");
  assert.equal(c.shakeOnly, true);
  assert.ok(c.signals.drift.pathLength > c.signals.drift.driftMag);
});

test("a parallax/zoom span classifies as parallax-zoom", () => {
  const c = classifySpan(zoomClip());
  assert.equal(c.regime, "parallax-zoom", JSON.stringify(c.signals.regions));
  assert.ok(c.signals.regions.agreeingCorners >= CAMERA_DEFAULTS.radialCorners);
});

test("a moving ENTITY on a still camera stays static — content motion is not camera motion", () => {
  const c = classifySpan(movingEntityClip());
  assert.equal(c.regime, "static", JSON.stringify(c.signals));
  assert.equal(c.agreement, true);
});

test("layers scrolling at different speeds are mixed, never mistaken for a zoom", () => {
  const c = classifySpan(parallaxLayersClip());
  assert.equal(c.regime, "mixed", JSON.stringify(c.signals.regions));
  assert.ok(c.signals.regions.agreeingCorners < CAMERA_DEFAULTS.radialCorners);
});

test("PER-SPAN, not one global model: menu + gameplay scroll + zoom give three regimes", () => {
  // The same clip, cut into three spans. v1's global `cameraModel` collapsed this
  // to one answer; v2 refuses to and this is the proof.
  const spans = { "span-01": staticClip(), "span-02": panClip(), "span-03": zoomClip() };
  const perSpan = Object.fromEntries(
    Object.entries(spans).map(([id, f]) => [id, classifySpan(f).regime]),
  );
  assert.deepEqual(perSpan, {
    "span-01": "static",
    "span-02": "affine",
    "span-03": "parallax-zoom",
  });
  assert.equal(new Set(Object.values(perSpan)).size, 3);
  // A single classification over the concatenation cannot represent all three.
  const global = classifySpan([
    ...spans["span-01"],
    ...spans["span-02"],
    ...spans["span-03"],
  ]).regime;
  assert.ok(
    Object.values(perSpan).some((r) => r !== global),
    `global "${global}" hid a regime`,
  );
});

test("a featureless span is unknown, never 'still' — an undecided minimum is not a measurement", () => {
  const r = regionMotion(flatClip());
  assert.equal(r.verdict, "unknown");
  assert.match(r.reason, /decided/);
  assert.equal(classifySpan(flatClip()).regime, "unknown");
});

test("two signals disagreeing yields unknown, never an average", () => {
  const drift = {
    signal: "drift-vs-jitter",
    motionPresent: true,
    verdict: "moving-coherent",
    shakeOnly: false,
    coherence: 0.9,
  };
  const regions = { signal: "corner-vs-centre", motionPresent: false, verdict: "still" };
  const c = combineSignals(drift, regions);
  assert.equal(c.regime, "unknown");
  assert.equal(c.agreement, false);
  assert.match(c.reason, /never averaged/);
  // Both readings survive in the record — an unknown must stay auditable.
  assert.equal(c.signals.drift.verdict, "moving-coherent");
  assert.equal(c.signals.regions.verdict, "still");
});

test("every regime the classifier can emit is a declared regime", () => {
  for (const frames of [
    staticClip(),
    panClip(),
    shakeClip(),
    zoomClip(),
    movingEntityClip(),
    flatClip(),
  ])
    assert.ok(REGIMES.includes(classifySpan(frames).regime));
});

test("translationSeries + driftVsJitter separate drift from jitter", () => {
  const pan = driftVsJitter(translationSeries(panClip()));
  const shake = driftVsJitter(translationSeries(shakeClip()));
  assert.ok(pan.coherence > shake.coherence);
  assert.equal(pan.verdict, "moving-coherent");
  assert.equal(shake.verdict, "moving-shake");
});

// ── refusals ────────────────────────────────────────────────────────────────

test("a shake-only span refuses plate-class work UNTIL registration has run", () => {
  const c = classifySpan(shakeClip());
  assert.equal(requiresRegistration(c), true);
  const before = plateOperationDecision(c, { registered: false });
  assert.equal(before.allowed, false);
  assert.match(before.reason, /until registration has run/);
  assert.equal(plateOperationDecision(c, { registered: true }).allowed, true);
});

test("only a genuinely static span skips registration", () => {
  assert.equal(requiresRegistration(classifySpan(staticClip())), false);
  assert.equal(plateOperationDecision(classifySpan(staticClip())).allowed, true);
  assert.equal(plateOperationDecision(null).allowed, false);
  for (const f of [panClip(), zoomClip(), flatClip()])
    assert.equal(plateOperationDecision(classifySpan(f)).allowed, false);
});

test("an unmeasured quality metric drops the span — 'not measured' is never a pass", () => {
  const full = {
    plateSharpness: 0.8,
    ghosting: 0.1,
    maskStability: 0.9,
    inlierRatio: 0.9,
    temporalConsistency: 0.9,
  };
  assert.equal(spanQualityGate(full).ok, true);
  const missing = { ...full };
  delete missing.inlierRatio;
  const r = spanQualityGate(missing);
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(" "), /inlierRatio: not measured/);
  assert.equal(spanQualityGate({}).reasons.length, 5);
  assert.equal(spanQualityGate({ ...full, ghosting: 0.9 }).ok, false);
});

test("mixed footage is refused until the user validates a span set", () => {
  const spans = [
    { id: "span-01", ambiguous: false },
    { id: "span-02", ambiguous: false },
  ];
  const classifications = { "span-01": { regime: "static" }, "span-02": { regime: "affine" } };
  const refused = spanSetDecision({ spans, classifications, selectedIds: null });
  assert.equal(refused.ok, false);
  assert.equal(refused.refusal, "mixed-or-ambiguous-footage-requires-user-validated-spans");
  const accepted = spanSetDecision({ spans, classifications, selectedIds: ["span-02"] });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.selected, ["span-02"]);
});

test("a single wholly-static span needs no selection; an ambiguous one does", () => {
  const one = [{ id: "span-01", ambiguous: false }];
  const c = { "span-01": { regime: "static" } };
  assert.equal(spanSetDecision({ spans: one, classifications: c, selectedIds: null }).ok, true);
  const amb = [{ id: "span-01", ambiguous: true }];
  assert.equal(spanSetDecision({ spans: amb, classifications: c, selectedIds: null }).ok, false);
});

// ── resolution: the classifier's own blind spot ─────────────────────────────
//
// Downscaling is NOT verdict-neutral and does NOT fail safe. On a real run one span read `unknown`
// ("too featureless") at native 720 px and a confident `parallax-zoom` at 180 px — losing pixels
// moved it TOWARD confidence, because a coarse SAD surface has fewer, deeper minima and every one
// of them looks decided. The classifier shipped with no resolution contract at all.

test("narrowing the frames scales the pixel thresholds DOWN and hardens the confidence ones", () => {
  const native = scaledDefaults(CLASSIFY_REFERENCE_WIDTH);
  assert.deepEqual(
    {
      maxShift: native.maxShift,
      staticPixels: native.staticPixels,
      minDecidedFrac: native.minDecidedFrac,
    },
    {
      maxShift: CAMERA_DEFAULTS.maxShift,
      staticPixels: CAMERA_DEFAULTS.staticPixels,
      minDecidedFrac: CAMERA_DEFAULTS.minDecidedFrac,
    },
    "at the reference width the contract is a no-op",
  );
  let prev = native;
  for (const w of [360, 180, 90]) {
    const t = scaledDefaults(w);
    // pixel-domain: the same physical motion, expressed in fewer pixels
    assert.ok(t.staticPixels < prev.staticPixels, `staticPixels at ${w}`);
    assert.ok(t.uniformTol < prev.uniformTol, `uniformTol at ${w}`);
    assert.ok(t.maxShift <= prev.maxShift, `maxShift at ${w}`);
    // confidence-domain: NEVER easier than at native resolution
    assert.ok(t.minDecidedFrac >= prev.minDecidedFrac, `minDecidedFrac at ${w}`);
    assert.ok(t.radialMin >= prev.radialMin, `radialMin at ${w}`);
    assert.ok(t.radialCorners >= prev.radialCorners, `radialCorners at ${w}`);
    prev = t;
  }
  // Below half resolution a zoom must agree on ALL FOUR corners — three-of-four is what the false
  // `parallax-zoom` cleared at 180 px, on noise.
  assert.equal(scaledDefaults(180).radialCorners, 4);
  // Upscaling past the reference buys nothing: the thresholds were stated there.
  assert.deepEqual(scaledDefaults(1440), scaledDefaults(CLASSIFY_REFERENCE_WIDTH));
  // A bar nothing can clear is a refusal to classify, not a stricter classifier.
  for (const w of [12, 4, 1]) {
    assert.ok(scaledDefaults(w).minDecidedFrac <= 0.95);
    assert.ok(scaledDefaults(w).radialMin <= 0.95);
  }
});

// FIRES: this is the measured defect, reproduced on synthesized frames.
test("a span never GAINS confidence by losing pixels — the proxy refuses where native committed", () => {
  // A pan over a frame whose bottom third is featureless: the region estimates are 60% decided,
  // which clears the native floor and misses every proxy floor. Same frames, same signals — only
  // the bar the verdict has to clear moves.
  const spotty = clip(10, (k) => (x, y) => (y > W * 0.7 ? 120 : tex(x + 3 * k, y)));
  assert.equal(regionMotion(spotty).decidedFrac, 0.6);
  assert.equal(classifySpanAtWidth(spotty, { width: CLASSIFY_REFERENCE_WIDTH }).regime, "mixed");
  for (const w of [360, 180])
    assert.equal(classifySpanAtWidth(spotty, { width: w }).regime, "unknown", `at ${w}px`);
});

test("below the frame-count floor the verdict is unknown REGARDLESS of what the signals read", () => {
  const short = panClip(MIN_CLASSIFY_FRAMES - 1);
  // Left to itself the classifier is confident about these frames...
  assert.equal(classifySpan(short).regime, "affine");
  // ...and the floor overrides it without ever running them.
  const c = classifySpanAtWidth(short, { width: CLASSIFY_REFERENCE_WIDTH });
  assert.equal(c.regime, "unknown");
  assert.equal(c.signals, null);
  assert.match(c.reason, /floor is 8/);
  assert.equal(classifySpanAtWidth(panClip(MIN_CLASSIFY_FRAMES), { width: 720 }).regime, "affine");
});

test("every classification records the width it was taken at", () => {
  const c = classifySpanAtWidth(panClip(10), { width: 360 });
  assert.equal(c.provenance.width, 360);
  assert.equal(c.provenance.referenceWidth, CLASSIFY_REFERENCE_WIDTH);
  assert.equal(c.provenance.frames, 10);
  assert.equal(c.provenance.minFrames, MIN_CLASSIFY_FRAMES);
  assert.deepEqual(c.provenance.thresholds, scaledDefaults(360));
  assert.ok(REGIMES.includes(c.regime));
});

test("classifySpanAtWidth WRAPS classifySpan — the combination rule itself is untouched", () => {
  const frames = panClip(12);
  const wrapped = classifySpanAtWidth(frames, { width: CLASSIFY_REFERENCE_WIDTH });
  const bare = classifySpan(frames, scaledDefaults(CLASSIFY_REFERENCE_WIDTH));
  const { provenance, ...rest } = wrapped;
  assert.deepEqual(
    rest,
    bare,
    "a verdict that moved with the wrapper would be a different classifier",
  );
});

// ── the decode path: bounded memory ─────────────────────────────────────────

test("lazyFrameWindow gives the SAME verdict as the eager array it stands in for", () => {
  const frames = panClip(12);
  const lazy = lazyFrameWindow(
    frames.map((_, i) => i),
    { cache: 4, load: (i) => frames[i] },
  );
  assert.equal(lazy.length, 12);
  // Bit-for-bit, signals included: bounding memory must not move a verdict.
  assert.deepEqual(classifySpan(lazy), classifySpan(frames));
  assert.equal(lazy[3], frames[3]);
  assert.equal(lazy[99], undefined); // out of range is absent, never a wrapped index
});

test("the sliding window RE-DECODES rather than retaining — the 1113 MB defect made structural", () => {
  const frames = staticClip(12);
  let loads = 0;
  const lazy = lazyFrameWindow(
    frames.map((_, i) => i),
    {
      cache: 4,
      load: (i) => {
        loads++;
        return frames[i];
      },
    },
  );
  classifySpan(lazy);
  // classifySpan walks the span six times (the global series, then once per sampling region). A
  // cache that retained everything would load each frame exactly once.
  assert.ok(
    loads > frames.length,
    `only ${loads} loads for ${frames.length} frames — frames are being retained`,
  );
});

// ── REALISTIC CAPTURE RESOLUTION ────────────────────────────────────────────
// Every test above runs at 48x48. A phone capture is 720x1558 — 500x the pixels — and that gap is
// why a run reached 1113 MB RSS and was still climbing when it was killed.

test("classifies a 720x1558 span through the sliding window without retaining the span", () => {
  const NW = 720;
  const NH = 1558;
  const nativeFrame = (k) => {
    const data = new Uint8ClampedArray(NW * NH * 4);
    for (let y = 0; y < NH; y++)
      for (let x = 0; x < NW; x++) {
        const i = (y * NW + x) * 4;
        const v = ((x + k) * 13 + y * 7 + (((x + k) * y) >> 5)) & 255;
        data[i] = data[i + 1] = data[i + 2] = v;
        data[i + 3] = 255;
      }
    return { width: NW, height: NH, data };
  };
  const paths = Array.from({ length: 16 }, (_, k) => k);
  const before = process.memoryUsage().heapUsed;
  const frames = lazyFrameWindow(paths, { cache: 4, load: nativeFrame });
  // maxShift is pinned to 1 for RUNTIME ONLY — the exhaustive search at this resolution is a
  // separate performance problem and is not what this asserts.
  const c = classifySpanAtWidth(frames, { width: NW, maxShift: 1 });
  const grew = (process.memoryUsage().heapUsed - before) / 1e6;
  assert.ok(REGIMES.includes(c.regime));
  assert.equal(c.provenance.width, NW);
  assert.equal(c.provenance.frames, 16);
  // 16 native frames retained is ~72 MB; a 4-frame window is ~18 MB.
  assert.ok(grew < 40, `classifying 16 720x1558 frames grew the heap by ${grew.toFixed(1)} MB`);
});
