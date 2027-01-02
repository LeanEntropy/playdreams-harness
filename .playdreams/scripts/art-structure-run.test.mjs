import assert from "node:assert/strict";
import test from "node:test";
import { cropRgb } from "./art-decompose.mjs";
import {
  brightRuns,
  CAPTURE,
  descriptor,
  parseArgs,
  probeBackdrop,
  probeBoardPitch,
  probeDimState,
  WINDOWS,
} from "./art-structure-run.mjs";

// RGBA frames, because that is what decodePng hands back.
function rgba(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { width, height, channels: 4, data };
}

test("parseArgs requires --frames and rejects a flag with no value", () => {
  assert.deepEqual(parseArgs(["--frames", "f", "--out", "o.json"]), { frames: "f", out: "o.json" });
  assert.throws(() => parseArgs([]), /--frames <dir> is required/);
  assert.throws(() => parseArgs(["--frames"]), /--frames requires a value/);
  assert.throws(() => parseArgs(["--frames", "--out"]), /--frames requires a value/);
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown argument/);
});

test("the search windows stay inside the capture they are expressed in", () => {
  for (const [name, w] of Object.entries(WINDOWS)) {
    assert.ok(w.x >= 0 && w.y >= 0, `${name} starts inside the frame`);
    assert.ok(w.x + w.w <= CAPTURE.w, `${name} fits horizontally`);
    assert.ok(w.y + w.h <= CAPTURE.h, `${name} fits vertically`);
  }
});

test("brightRuns finds separated bright items and ignores a short blip", () => {
  const band = { x: 0, y: 0, w: 200, h: 40 };
  const f = rgba(200, 40, (x) => {
    if (x >= 10 && x < 60) return 220; // a real item
    if (x >= 80 && x < 130) return 220; // another
    if (x >= 150 && x < 155) return 220; // too short to be one
    return 20;
  });
  const runs = brightRuns(f, band, { minRun: 20 });
  assert.deepEqual(
    runs.map((r) => [r.x, r.w]),
    [
      [10, 50],
      [80, 50],
    ],
  );
});

test("brightRuns returns nothing on an empty band rather than a zero-width run", () => {
  const f = rgba(60, 30, () => 10);
  assert.deepEqual(brightRuns(f, { x: 0, y: 0, w: 60, h: 30 }), []);
});

test("descriptor is brightness- and contrast-invariant, so it tests SHAPE only", () => {
  const w = 16;
  const h = 16;
  const base = cropRgb(
    rgba(w, h, (x, y) => (x < w / 2 ? 60 : 200) + (y < h / 2 ? 0 : 10)),
    { x: 0, y: 0, w, h },
  );
  const meanOf = (c) => {
    let s = 0;
    for (let i = 0; i < c.length; i += 3) s += 0.299 * c[i] + 0.587 * c[i + 1] + 0.114 * c[i + 2];
    return s / (c.length / 3);
  };
  const sdOf = (c, m) => {
    let v = 0;
    for (let i = 0; i < c.length; i += 3)
      v += (0.299 * c[i] + 0.587 * c[i + 1] + 0.114 * c[i + 2] - m) ** 2;
    return Math.sqrt(v / (c.length / 3));
  };
  const dim = Float32Array.from(base, (v) => v * 0.5 + 12);
  const a = descriptor(base, w, h, meanOf(base), sdOf(base, meanOf(base)));
  const b = descriptor(dim, w, h, meanOf(dim), sdOf(dim, meanOf(dim)));
  for (let i = 0; i < a.length; i += 1) {
    assert.ok(Math.abs(a[i] - b[i]) < 1e-3, `cell ${i}: ${a[i]} vs ${b[i]}`);
  }
});

test("probeDimState calls a global darkening a tint and refuses when nothing pairs", () => {
  const w = 20;
  const h = 24;
  const make = (seed, gain) =>
    cropRgb(
      rgba(w, h, (x, y) => Math.min(255, ((x * 7 + y * 11 + seed) % 200) * gain + 20)),
      {
        x: 0,
        y: 0,
        w,
        h,
      },
    );
  const cands = [
    { crop: make(0, 1), w, h },
    { crop: make(0, 0.7), w, h },
    { crop: make(40, 1), w, h },
    { crop: make(40, 0.7), w, h },
  ];
  const r = probeDimState(cands, { minSd: 5, minDrop: 0.05, minCorrelation: 0.9 });
  assert.equal(r.decidable, true);
  assert.equal(r.mechanism, "tint");
  assert.ok(r.tintShare >= 0.7);

  const flat = [1, 2, 3].map(() => ({ crop: make(0, 1), w, h }));
  const none = probeDimState(flat, { minSd: 5 });
  assert.equal(none.decidable, false);
  assert.match(none.reason, /no content-matched/);
});

test("probeBackdrop separates a genuinely tiled surface from a smooth gradient", () => {
  const tiled = rgba(CAPTURE.w, CAPTURE.h, (x) => 128 + 60 * Math.sin((x / 48) * 2 * Math.PI));
  const t = probeBackdrop(tiled);
  assert.ok(t.horizontalRepeat.decidable);
  assert.ok(Math.abs(t.horizontalRepeat.lag - 48) <= 2, `lag ${t.horizontalRepeat.lag}`);

  const gradient = rgba(CAPTURE.w, CAPTURE.h, (_x, y) => Math.round((y / CAPTURE.h) * 200) + 20);
  const g = probeBackdrop(gradient);
  // A smooth signal has no pitch of its own: its best lag is pinned to the
  // smallest one tested, which is the tell the derivation reads.
  assert.equal(g.horizontalRepeat.decidable, false, "a flat row profile has nothing to correlate");
  assert.ok(g.gradientRange > 150);
});

test("probeBoardPitch recovers a known lattice pitch from its edge structure", () => {
  const pitchX = 91;
  const pitchY = 110;
  const f = rgba(CAPTURE.w, CAPTURE.h, (x, y) => (x % pitchX < 3 || y % pitchY < 3 ? 30 : 210));
  const p = probeBoardPitch(f, { x: 0, y: 307, w: 546, h: 660 });
  assert.ok(Math.abs(p.columnPitch.lag - pitchX) <= 2, `column lag ${p.columnPitch.lag}`);
  assert.ok(Math.abs(p.rowPitch.lag - pitchY) <= 2, `row lag ${p.rowPitch.lag}`);
});
