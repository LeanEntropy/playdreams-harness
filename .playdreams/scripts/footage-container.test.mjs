import assert from "node:assert/strict";
import test from "node:test";
import {
  capacityReadings,
  columnEdgeEnergy,
  containerExtent,
  temporalMedian,
} from "./footage-container.mjs";
import { formatReport, parseArgs } from "./footage-rules-run.mjs";

// A band at rest: backdrop, a container with visible left/right borders, and
// decorative artwork at the frame edges that also differs from the backdrop.
function restFrame(width, height, { left = 40, right = 220, decor = true } = {}) {
  const data = new Uint8Array(width * height * 4);
  const set = (x, y, rgb) => {
    const i = (y * width + x) * 4;
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, [30, 60, 35]);
  for (let y = 4; y < height - 4; y++) {
    for (let x = left; x < left + 6; x++) set(x, y, [110, 200, 120]);
    for (let x = right; x < right + 6; x++) set(x, y, [110, 200, 120]);
  }
  if (decor)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < 8; x++) {
        set(x, y, [90, 150, 95]);
        set(width - 1 - x, y, [90, 150, 95]);
      }
  return { width, height, data };
}

test("temporalMedian ignores a bright frame that slipped into the sample", () => {
  const frames = [restFrame(280, 40), restFrame(280, 40), restFrame(280, 40)];
  const blown = restFrame(280, 40);
  blown.data.fill(255);
  const med = temporalMedian([...frames, blown, blown], { y0: 4, y1: 36 });
  const i = ((10 - 4) * 280 + 120) * 3;
  assert.equal(med.data[i], 30, "the backdrop must survive two blown-out frames of five");
});

test("containerExtent finds the borders and ignores edge artwork", () => {
  const frames = Array.from({ length: 3 }, () => restFrame(280, 40));
  const med = temporalMedian(frames, { y0: 4, y1: 36 });
  const e = containerExtent(columnEdgeEnergy(med), { x0: 50, rightmostItemX: 210, threshold: 20 });
  assert.ok(e.ok, e.reason);
  assert.ok(e.innerLeft >= 42 && e.innerLeft <= 48, `innerLeft ${e.innerLeft}`);
  assert.ok(e.innerRight >= 216 && e.innerRight <= 222, `innerRight ${e.innerRight}`);
});

// A flat backdrop and a flat container interior have no local contrast, so only the
// borders and the artwork light up — and the artwork is excluded by anchoring on
// where items were actually seen.
test("containerExtent refuses when there is no border beside the items", () => {
  const frames = Array.from({ length: 3 }, () => restFrame(280, 40, { decor: false }));
  const med = temporalMedian(frames, { y0: 4, y1: 36 });
  const e = containerExtent(columnEdgeEnergy(med), { x0: 50, rightmostItemX: 275, threshold: 20 });
  assert.equal(e.ok, false);
  assert.match(e.reason, /no border run found right/);
});

test("capacityReadings corroborate when both readings agree", () => {
  const r = capacityReadings({
    observedMax: 4,
    extent: { ok: true, innerLeft: 46, innerRight: 305 },
    geometry: { itemWidth: 56, pitch: 66 },
    x0: 50,
  });
  assert.equal(r.byWidth, 4);
  assert.equal(r.capacity, 4);
  assert.equal(r.agreement, "corroborated");
});

test("capacityReadings claim nothing when the readings disagree", () => {
  const r = capacityReadings({
    observedMax: 2,
    extent: { ok: true, innerLeft: 46, innerRight: 505 },
    geometry: { itemWidth: 56, pitch: 66 },
    x0: 50,
  });
  assert.equal(r.capacity, null);
  assert.equal(r.agreement, "disagreement");
  assert.match(r.evidence, /DISAGREE/);
});

test("capacityReadings pass the container failure through instead of guessing", () => {
  const r = capacityReadings({
    observedMax: 4,
    extent: { ok: false, reason: "no border run found left of the item positions" },
    geometry: { itemWidth: 56, pitch: 66 },
    x0: 50,
  });
  assert.equal(r.ok, false);
  assert.equal(r.byWidth, null);
  assert.match(r.reason, /no border run/);
});

test("parseArgs reads flags and rejects a flag with no value", () => {
  const a = parseArgs(["--video", "clip.mp4", "--retrace"]);
  assert.equal(a.video, "clip.mp4");
  assert.equal(a.retrace, true);
  assert.throws(() => parseArgs(["--video"]), /needs a value/);
  assert.throws(() => parseArgs(["stray"]), /unexpected argument/);
});

test("formatReport prints the verdict and the refusal reason for every rule", () => {
  const text = formatReport({
    calibration: {
      settledStates: 10,
      transitions: 9,
      episodes: 1,
      likenessThreshold: 20,
      likenessSeparation: 0.7,
    },
    rules: [
      {
        id: "a",
        statement: "items leave in pairs",
        verdict: "supported",
        confirm: 30,
        contradict: 0,
        confidence: 0.9,
      },
      {
        id: "b",
        statement: "overflow ends the round",
        verdict: "undecidable",
        confirm: 0,
        contradict: 0,
        reason: "never observed",
      },
    ],
    cadence: [{ id: "c", verdict: "no steady beat" }],
  });
  assert.match(text, /\[SUPPORTED\] items leave in pairs/);
  assert.match(text, /\[UNDECIDABLE\] overflow ends the round/);
  assert.match(text, /reason: never observed/);
  assert.match(text, /time-driven elements: none found/);
});
