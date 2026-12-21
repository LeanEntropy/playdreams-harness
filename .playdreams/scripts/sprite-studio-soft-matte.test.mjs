import assert from "node:assert/strict";
import test from "node:test";
import { cleanFrame } from "./jen-video-to-frames.mjs";
import {
  chromaWeightedDistance,
  edgePartialFraction,
  frameComponents,
  frameRiskScore,
  matteReport,
  smoothstep,
  softAlphaMatte,
  suppressSpill,
  trackComponents,
  worstFirstOrder,
} from "./sprite-studio-soft-matte.mjs";

function frame(width, height, fill = [0, 0, 0, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    data[p * 4] = fill[0];
    data[p * 4 + 1] = fill[1];
    data[p * 4 + 2] = fill[2];
    data[p * 4 + 3] = fill[3];
  }
  return { data, width, height };
}
const setPx = (f, x, y, [r, g, b, a]) => {
  const i = (y * f.width + x) * 4;
  f.data[i] = r;
  f.data[i + 1] = g;
  f.data[i + 2] = b;
  f.data[i + 3] = a;
};
const alphaAt = (data, width, x, y) => data[(y * width + x) * 4 + 3];

test("smoothstep is 0 below edge0, 1 above edge1, and strictly rising between", () => {
  assert.equal(smoothstep(0.1, 0.26, 0.05), 0);
  assert.equal(smoothstep(0.1, 0.26, 0.3), 1);
  const mid = smoothstep(0.1, 0.26, 0.18);
  assert.ok(mid > 0 && mid < 1, "the midpoint feathers");
  assert.ok(smoothstep(0.1, 0.26, 0.15) < smoothstep(0.1, 0.26, 0.2), "monotonic");
  assert.equal(smoothstep(0.2, 0.2, 0.25), 1, "a degenerate band is a hard step");
});

test("chroma-weighted distance is 0 at the key and treats a luma-only shift as FAR", () => {
  const key = { r: 255, g: 0, b: 255 };
  assert.equal(chromaWeightedDistance(255, 0, 255, key), 0, "the key colour is distance 0");
  // A magenta-adjacent highlight: same hue, much brighter (luma up). Because luma is down-weighted it
  // must stay well clear of a same-magnitude CHROMA change (a green pixel).
  const lumaShift = chromaWeightedDistance(255, 120, 255, key); // pinker/brighter magenta
  const green = chromaWeightedDistance(40, 160, 90, key);
  assert.ok(green > lumaShift, "an equal-ish green (chroma) reads farther than a luma-only shift");
});

test("softAlphaMatte feathers the edge: 0 at the key, 255 far, PARTIAL between (§5.10.2)", () => {
  const f = frame(3, 1);
  setPx(f, 0, 0, [255, 0, 255, 255]); // exact key
  setPx(f, 1, 0, [230, 40, 230, 255]); // a keyed-background fringe, part-way out
  setPx(f, 2, 0, [40, 160, 90, 255]); // subject — far
  const out = softAlphaMatte(f.data, {
    r: 255,
    g: 0,
    b: 255,
    distanceInner: 0.02,
    distanceOuter: 0.22,
  });
  assert.equal(alphaAt(out, 3, 0, 0), 0, "the exact key is fully transparent");
  const mid = alphaAt(out, 3, 1, 0);
  assert.ok(mid > 0 && mid < 255, `the fringe is feathered partial alpha, got ${mid}`);
  assert.equal(alphaAt(out, 3, 2, 0), 255, "the subject is fully opaque");
});

test("softAlphaMatte only cuts — it never makes an already-transparent pixel more opaque", () => {
  const f = frame(1, 1);
  setPx(f, 0, 0, [40, 160, 90, 40]); // a subject-colour pixel that was already mostly transparent
  const out = softAlphaMatte(f.data, {
    r: 255,
    g: 0,
    b: 255,
    distanceInner: 0.02,
    distanceOuter: 0.22,
  });
  assert.equal(alphaAt(out, 1, 0, 0), 40, "the lower source alpha wins");
});

test("suppressSpill pulls a pink rim toward the subject hue and leaves a clean pixel alone (§5.10.3)", () => {
  const f = frame(2, 1);
  setPx(f, 0, 0, [180, 150, 175, 255]); // green subject edge contaminated with magenta bleed
  setPx(f, 1, 0, [40, 160, 90, 255]); // a clean subject pixel: R,B already below G
  const out = suppressSpill(f.data, { r: 255, g: 0, b: 255 });
  assert.ok(
    out[0] <= 150 && out[2] <= 150,
    "the key-high channels (R,B) are capped at the guard (G)",
  );
  assert.ok(out[0] < 180 && out[2] < 175, "the pink rim is reduced");
  assert.deepEqual([out[4], out[5], out[6]], [40, 160, 90], "a clean pixel is untouched");
});

test("frameComponents finds each blob with its centroid and size", () => {
  const f = frame(5, 1, [0, 0, 0, 0]);
  setPx(f, 0, 0, [1, 1, 1, 255]);
  setPx(f, 1, 0, [1, 1, 1, 255]); // a 2-px blob at x 0..1
  setPx(f, 4, 0, [1, 1, 1, 255]); // a 1-px blob at x 4
  const { comps } = frameComponents(f.data, 5, 1);
  assert.equal(comps.length, 2);
  assert.equal(comps[0].size, 2);
  assert.equal(comps[0].cx, 0.5);
  assert.equal(comps[1].size, 1);
});

test("trackComponents FLAGS a component that vanishes mid-clip (the thrown-knife signature §5.10.4)", () => {
  // A body blob present in all 3 frames, plus a small detached prop present in frames 0,1 then gone.
  const frames = [0, 1, 2].map(() => {
    const f = frame(10, 3, [0, 0, 0, 0]);
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) setPx(f, x, y, [9, 9, 9, 255]); // body
    return f;
  });
  setPx(frames[0], 8, 1, [9, 9, 9, 255]); // prop, frame 0
  setPx(frames[1], 8, 1, [9, 9, 9, 255]); // prop, frame 1 — same place
  // frame 2: prop absent
  const { tracks, disappearances } = trackComponents(frames, { minPersistenceFrames: 2 });
  assert.ok(tracks.length >= 2, "the body and the prop are two tracks");
  assert.equal(disappearances.length, 1, "exactly one disappearance");
  assert.equal(disappearances[0].goneAt, 2, "flagged at the frame it vanished");
  assert.equal(disappearances[0].lastFrame, 1);
});

test("trackComponents does NOT flag a component present through the last frame", () => {
  const frames = [0, 1].map(() => {
    const f = frame(6, 3, [0, 0, 0, 0]);
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) setPx(f, x, y, [9, 9, 9, 255]);
    return f;
  });
  const { disappearances } = trackComponents(frames, { minPersistenceFrames: 2 });
  assert.equal(disappearances.length, 0);
});

test("cleanFrame is BYTE-IDENTICAL with matte absent vs matte:null, and the soft matte changes the bytes", () => {
  // A magenta ground with a green subject blob — the exact shape the hard key path handles today.
  const f = frame(6, 4, [255, 0, 255, 255]);
  for (let x = 1; x < 4; x++) for (let y = 1; y < 3; y++) setPx(f, x, y, [40, 160, 90, 255]);
  const base = cleanFrame(f, null, {}); // the default path, exactly as before this feature
  const withNull = cleanFrame(f, null, { matte: null }); // the guard is inert when matte is null
  assert.deepEqual(withNull.data, base.data, "matte:null takes the untouched hard-key path");
  assert.equal(withNull.width, base.width);
  assert.equal(withNull.height, base.height);
  const soft = cleanFrame(f, null, {
    matte: {
      mode: "soft",
      distanceInner: 0.05,
      distanceOuter: 0.3,
      despill: true,
      componentPolicy: "all",
      minComponentPx: 0,
    },
  });
  assert.notDeepEqual(soft.data, base.data, "the soft matte produces different pixels");
});

test("edgePartialFraction is 0 for a hard-cut frame and positive for a feathered one", () => {
  const hard = frame(2, 1, [0, 0, 0, 0]);
  setPx(hard, 0, 0, [9, 9, 9, 255]); // opaque, no partial
  assert.equal(edgePartialFraction(hard.data), 0);
  const soft = frame(2, 1, [0, 0, 0, 0]);
  setPx(soft, 0, 0, [9, 9, 9, 255]);
  setPx(soft, 1, 0, [9, 9, 9, 128]); // a feathered edge pixel
  assert.equal(edgePartialFraction(soft.data), 0.5);
});

test("matteReport surfaces the disappearance frame FIRST in worst-first order (§5.10 review stage)", () => {
  const frames = [0, 1, 2].map(() => {
    const f = frame(10, 3, [0, 0, 0, 0]);
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) setPx(f, x, y, [9, 9, 9, 255]);
    return f;
  });
  setPx(frames[0], 8, 1, [9, 9, 9, 255]); // prop present f0,f1 then gone at f2
  setPx(frames[1], 8, 1, [9, 9, 9, 255]);
  const report = matteReport(frames, { minPersistenceFrames: 2, minComponentPx: 24 });
  assert.equal(report.disappearances.length, 1);
  assert.equal(report.disappearances[0].goneAt, 2);
  assert.equal(report.worstFirst[0], 2, "the frame the component vanished at is reviewed first");
  assert.equal(report.perFrame.length, 3);
});

test("frameRiskScore ranks a disappearance frame above a clean one; worstFirstOrder is worst-first stable", () => {
  const bad = frameRiskScore({ disappearedHere: true, tinyComponents: 1, edgePartialFraction: 0 });
  const ok = frameRiskScore({ disappearedHere: false, tinyComponents: 0, edgePartialFraction: 1 });
  assert.ok(bad > ok, "a disappearance frame is worse");
  assert.deepEqual(worstFirstOrder([0.1, 0.9, 0.5]), [1, 2, 0]);
  assert.deepEqual(worstFirstOrder([0.5, 0.5, 0.5]), [0, 1, 2], "ties keep source order (stable)");
});

test("frameRiskScore scores a BLANK (total-loss) frame worst, and matteReport ranks it FIRST", () => {
  // A blank frame is the worst possible outcome — it must beat a disappearance frame and a hard cut.
  assert.equal(frameRiskScore({ blank: true }), 1, "a blank frame is maximum risk");
  assert.ok(
    frameRiskScore({ blank: true }) > frameRiskScore({ disappearedHere: true, tinyComponents: 3 }),
    "blank outranks a disappearance",
  );
  // Two healthy frames and one fully-keyed-out (blank) frame in the MIDDLE — no track disappears, so
  // only the blank signal can foreground it. It must sort first.
  const healthy = () => {
    const f = frame(6, 3, [0, 0, 0, 0]);
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) setPx(f, x, y, [9, 9, 9, 255]);
    return f;
  };
  const frames = [healthy(), frame(6, 3, [0, 0, 0, 0]), healthy()]; // index 1 is blank
  const report = matteReport(frames, { minComponentPx: 1 });
  assert.equal(
    report.disappearances.length,
    0,
    "no track disappears — only blankness marks frame 1",
  );
  assert.equal(report.worstFirst[0], 1, "the blank frame is reviewed first");
  assert.equal(report.perFrame[1].score, 1);
});
