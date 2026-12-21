import assert from "node:assert/strict";
import test from "node:test";
import {
  buildScreens,
  clusterScreens,
  deviationRuns,
  localDeviation,
  meanSignature,
  quantile,
  representativeFrame,
  screenRole,
  signature,
  signatureBoundaries,
  signatureDistance,
  stillArgs,
} from "./footage-screens.mjs";

function frame(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = at(x, y);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width, height, data };
}

const FPS = 5;
const CELLS = 8 * 16;
// A gameplay-shaped signature: chrome cells hold still, the play area churns.
const gameplaySig = (seed) => {
  const s = new Float32Array(CELLS);
  for (let k = 0; k < CELLS; k++) s[k] = k >= 40 && k < 100 ? 60 + ((seed * 37 + k * 13) % 40) : 30;
  return s;
};
const popupSig = () => Float32Array.from({ length: CELLS }, () => 200);

test("signature is a coarse luma grid, and its distance is in luma units", () => {
  const a = signature(frame(32, 64, () => 100));
  const b = signature(frame(32, 64, () => 140));
  assert.equal(a.length, CELLS);
  assert.equal(signatureDistance(a, a), 0);
  assert.equal(Math.round(signatureDistance(a, b)), 40);
  assert.equal(Math.round(meanSignature([a, b])[0]), 120);
});

test("quantile picks an order statistic, which is how the cell-wise measure ignores the board", () => {
  assert.equal(quantile([9, 1, 5, 3, 7], 0.5), 5);
  assert.equal(quantile([9, 1, 5, 3, 7], 0), 1);
});

test("localDeviation is near zero during gameplay and large during a popup", () => {
  const sigs = [];
  for (let i = 0; i < 100; i++) sigs.push(i >= 40 && i < 50 ? popupSig() : gameplaySig(i));
  const dev = localDeviation(sigs, { fps: FPS, rollWindowS: 10, cellQuantile: 0.4 });
  assert.ok(dev[10] < 5, `gameplay deviates from its own neighbourhood by ~0 (got ${dev[10]})`);
  assert.ok(dev[45] > 100, `the popup deviates hugely (got ${dev[45]})`);
});

test("localDeviation follows a slow THEME change instead of calling it a new screen", () => {
  // Every cell drifts by 60 luma over the clip: a per-level re-skin, not a popup.
  const sigs = [];
  for (let i = 0; i < 200; i++) {
    const s = gameplaySig(i);
    for (let k = 0; k < CELLS; k++) s[k] += (60 * i) / 200;
    sigs.push(s);
  }
  const dev = localDeviation(sigs, { fps: FPS, rollWindowS: 10, cellQuantile: 0.4 });
  assert.ok(
    Math.max(...dev) < 12,
    `a rolling reference absorbs the drift (peak ${Math.max(...dev)})`,
  );
});

test("deviationRuns bridges a one-frame dip and drops a flicker", () => {
  const dev = [0, 0, 30, 30, 0, 30, 30, 0, 0, 0, 30, 0, 0];
  const runs = deviationRuns(dev, { fps: FPS, deviationTol: 12, bridgeFrames: 2, minRunS: 0.6 });
  assert.equal(
    runs.length,
    1,
    "the dip at index 4 stays inside one run; the single frame at 10 is a flicker",
  );
  assert.deepEqual({ from: runs[0].from, to: runs[0].to }, { from: 2, to: 6 });
});

test("signatureBoundaries emits a boundary only on a step, scored 0..1 like a scene cut", () => {
  const sigs = [gameplaySig(1), gameplaySig(1), popupSig()];
  const b = signatureBoundaries(sigs, { fps: FPS, stepTol: 14 });
  assert.equal(b.length, 1);
  assert.equal(b[0].kind, "signature-step");
  assert.ok(b[0].strength > 0 && b[0].strength <= 1);
});

test("buildScreens returns ONE base screen plus the overlays layered on it", () => {
  const sigs = [];
  for (let i = 0; i < 200; i++)
    sigs.push((i >= 60 && i < 80) || (i >= 150 && i < 170) ? popupSig() : gameplaySig(i));
  const { screens, transient } = buildScreens({ sigs, fps: FPS, durationS: 40, sceneCuts: [] });
  const base = screens.find((s) => s.isBase);
  assert.ok(base, "there is a base screen");
  assert.equal(base.id, "screen-01", "the base screen is reported first");
  assert.ok(base.occurrences.length >= 3, "the base screen recurs around each overlay");
  assert.ok(base.totalS > 25, "and holds most of the clip");
  const overlays = screens.filter((s) => !s.isBase);
  assert.equal(overlays.length, 1, "the two identical popups cluster into ONE screen");
  assert.equal(overlays[0].occurrences.length, 2);
  assert.deepEqual(transient, [], "nothing was too short to report");
});

test("clusterScreens keeps visually different segments apart", () => {
  const seg = (sig, startS, endS, frames) => ({ sig, startS, endS, frames });
  const out = clusterScreens(
    [seg(popupSig(), 0, 1, [0]), seg(gameplaySig(3), 2, 3, [10]), seg(popupSig(), 5, 6, [25])],
    { clusterTol: 10 },
  );
  assert.equal(out.length, 2);
  assert.equal(out.find((s) => s.occurrences.length === 2).totalS, 2);
});

test("representativeFrame is drawn from the LONGEST occurrence, not the whole screen's mean", () => {
  const sigs = [];
  for (let i = 0; i < 100; i++) sigs.push(i < 10 ? popupSig() : gameplaySig(i));
  const screen = {
    frames: [...Array(100).keys()],
    occurrences: [
      { startS: 0, endS: 2 },
      { startS: 2, endS: 20 },
    ],
    sig: meanSignature(sigs),
  };
  const { frame: picked } = representativeFrame(screen, sigs, FPS);
  assert.ok(picked >= 10, `the still comes from the long occurrence (got frame ${picked})`);
});

test("screenRole calls the base screen gameplay and states the share it is based on", () => {
  const base = screenRole(
    { isBase: true, totalS: 140, occurrences: [{ startS: 0, endS: 140 }] },
    { durationS: 160 },
  );
  assert.equal(base.role, "gameplay");
  assert.match(base.why, /88%/);
  assert.equal(screenRole({ totalS: 9, occurrences: [{}, {}] }, { durationS: 160 }).role, "popup");
  assert.equal(screenRole({ totalS: 6, occurrences: [{}] }, { durationS: 160 }).role, "overlay");
});

test("stillArgs seeks before the input and only crops when a crop is given", () => {
  assert.deepEqual(stillArgs({ video: "a.mp4", atS: 12.5, out: "o.png" }), [
    "-y",
    "-ss",
    "12.5",
    "-i",
    "a.mp4",
    "-frames:v",
    "1",
    "-q:v",
    "2",
    "o.png",
  ]);
  assert.ok(
    stillArgs({
      video: "a.mp4",
      atS: 1,
      out: "o.png",
      crop: { x: 0, y: 60, w: 576, h: 1160 },
    }).includes("crop=576:1160:0:60"),
  );
});
