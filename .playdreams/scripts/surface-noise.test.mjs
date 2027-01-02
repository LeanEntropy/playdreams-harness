import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  fbm2D,
  fbmAniso2D,
  gradNoise2D,
  imod,
  mix32,
  octavesFor,
  quintic,
  rand01,
  ridged2D,
  smoothstep,
  valueNoise2D,
  valueNoiseAniso2D,
  worley2D,
} from "./surface-noise.mjs";

test("imod is the mathematical modulo, not JS %", () => {
  assert.equal(imod(-1, 8), 7);
  assert.equal(imod(8, 8), 0);
  assert.equal(imod(-9, 8), 7);
});

test("mix32 avalanches and stays a uint32", () => {
  for (const v of [0, 1, -1, 0x7fffffff, 123456789]) {
    const h = mix32(v);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, `${v} -> ${h}`);
  }
  assert.notEqual(mix32(0), mix32(1));
  assert.notEqual(mix32(1), mix32(2));
});

test("rand01 is in [0,1) and a pure function of its arguments", () => {
  for (let i = 0; i < 200; i++) {
    const v = rand01(i, i * 7, 42);
    assert.ok(v >= 0 && v < 1);
  }
  assert.equal(rand01(3, 4, 5), rand01(3, 4, 5));
  assert.notEqual(rand01(3, 4, 5), rand01(3, 4, 6));
});

test("quintic and smoothstep are exact at the endpoints", () => {
  assert.equal(quintic(0), 0);
  assert.equal(quintic(1), 1);
  assert.equal(smoothstep(0.2, 0.8, 0.1), 0);
  assert.equal(smoothstep(0.2, 0.8, 0.9), 1);
  assert.equal(smoothstep(0.5, 0.5, 0.6), 1);
});

// The property the whole bake rests on: every field is EXACTLY periodic on the unit
// square, so u=0 and u=1 are the same sample and a tile has no seam to repair.
const PERIODIC = [
  ["valueNoise2D", (u, v) => valueNoise2D(u, v, 7, 11)],
  ["gradNoise2D", (u, v) => gradNoise2D(u, v, 5, 13)],
  ["valueNoiseAniso2D", (u, v) => valueNoiseAniso2D(u, v, 3, 12, 17)],
  ["fbm2D", (u, v) => fbm2D(u, v, { period: 4, octaves: 4, seed: 19 })],
  ["fbmAniso2D", (u, v) => fbmAniso2D(u, v, { px: 2, py: 8, octaves: 3, seed: 23 })],
  ["ridged2D", (u, v) => ridged2D(u, v, { period: 6, octaves: 3, seed: 29 })],
  ["worley2D.f1", (u, v) => worley2D(u, v, 9, 31).f1],
];

for (const [name, fn] of PERIODIC) {
  test(`${name} is exactly periodic on the unit square`, () => {
    for (let i = 0; i < 32; i++) {
      const t = (i + 0.37) / 32;
      assert.equal(fn(0, t), fn(1, t), `${name} u-wrap at v=${t}`);
      assert.equal(fn(t, 0), fn(t, 1), `${name} v-wrap at u=${t}`);
      // A tile placed at any integer offset samples the same field. Not BIT-exact here:
      // (t+3)*period and t*period round differently in float64, which is a property of the
      // coordinate, not of the field. Byte-repeatability only ever asks about the same
      // coordinates, so an ulp-level tolerance is the honest assertion.
      assert.ok(
        Math.abs(fn(t, t) - fn(t + 3, t - 2)) < 1e-12,
        `${name} integer-offset invariance at t=${t}`,
      );
    }
  });
}

test("worley2D returns f1 <= f2 and a stable cell id", () => {
  for (let i = 0; i < 50; i++) {
    const w = worley2D((i + 0.1) / 50, (i * 7 + 0.3) / 50, 8, 77);
    assert.ok(w.f1 <= w.f2);
    assert.ok(Number.isInteger(w.id));
  }
});

test("octavesFor caps detail at the Nyquist-plus-headroom floor", () => {
  // 512 texels, base period 8: periods 8,16,32,64,128 are 64..4 texels wide; the 6th
  // octave would be 2 texels and is dropped.
  assert.equal(octavesFor(8, 512, 8), 5);
  assert.equal(octavesFor(8, 512, 3), 3);
  // A base period already finer than the floor still yields one octave, never zero.
  assert.equal(octavesFor(1024, 512, 4), 1);
  // Tightening the floor removes octaves.
  assert.ok(octavesFor(8, 512, 8, 16) < octavesFor(8, 512, 8, 4));
});

test("no field function uses a transcendental that could drift between engine builds", () => {
  // Guard on the SOURCE, because the failure it prevents (a last-ulp difference flipping an
  // 8-bit quantization boundary on another machine) cannot be observed from one machine.
  const src = readFileSync(new URL("./surface-noise.mjs", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.trimStart().startsWith("//"))
    .join("\n");
  for (const banned of ["Math.sin", "Math.cos", "Math.tan", "Math.pow", "Math.exp", "Math.log"])
    assert.ok(!src.includes(banned), `surface-noise.mjs must not use ${banned}`);
});

test("fbm output stays in its documented range", () => {
  for (let i = 0; i < 300; i++) {
    const u = ((i * 13) % 97) / 97;
    const v = ((i * 31) % 89) / 89;
    const f = fbm2D(u, v, { period: 4, octaves: 5, seed: 3 });
    assert.ok(f >= 0 && f <= 1, `fbm2D ${f}`);
    const r = ridged2D(u, v, { period: 4, octaves: 5, seed: 3 });
    assert.ok(r >= 0 && r <= 1, `ridged2D ${r}`);
  }
});
