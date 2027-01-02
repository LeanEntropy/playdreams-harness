import assert from "node:assert/strict";
import test from "node:test";
import { decodePng } from "./png-codec.mjs";
import {
  albedoRgba,
  cavityAo,
  evaluateSurface,
  heightToNormal,
  linearByte,
  linearToSrgbByte,
  normalRgba,
  ormRgba,
  pixelHash,
  SRGB_DECODE,
  toPng,
} from "./surface-maps.mjs";

// --- colour space ---------------------------------------------------------------

test("the frozen sRGB table still agrees with the IEC 61966-2-1 curve", () => {
  // The table exists so the bake never calls Math.pow. This test is the tripwire: if a
  // future engine, a typo or an edit moves the table off the standard curve, it goes red
  // here rather than silently producing different bytes on someone else's machine.
  for (let b = 0; b < 256; b++) {
    const c = b / 255;
    const want = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    assert.ok(Math.abs(SRGB_DECODE[b] - want) < 1e-11, `byte ${b}: ${SRGB_DECODE[b]} vs ${want}`);
  }
  assert.equal(SRGB_DECODE[0], 0);
  assert.equal(SRGB_DECODE[255], 1);
});

test("linearToSrgbByte round-trips every byte exactly", () => {
  for (let b = 0; b < 256; b++) assert.equal(linearToSrgbByte(SRGB_DECODE[b]), b, `byte ${b}`);
  assert.equal(linearToSrgbByte(-5), 0);
  assert.equal(linearToSrgbByte(9), 255);
});

test("albedo carries the transfer curve and normal/ORM do NOT", () => {
  // 0.5 linear is mid-GREY in sRGB (~188), not 128. If ORM were ever encoded through the
  // sRGB path, roughness 0.5 would ship as 0.74 and every material would read wrong.
  assert.equal(linearToSrgbByte(0.5), 188);
  assert.equal(linearByte(0.5), 128);
  assert.equal(linearByte(0), 0);
  assert.equal(linearByte(1), 255);
});

// --- normal derivation ------------------------------------------------------------

const grid = (size, f) => {
  const h = new Float64Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = f(x, y);
  return h;
};

test("a flat height field yields a straight-up normal", () => {
  const n = heightToNormal(
    grid(16, () => 0.5),
    16,
    { reliefM: 0.1, worldSizeM: 1 },
  );
  // `+ 0` normalizes the -0 a negated zero gradient produces; -0 and 0 encode to the
  // same byte, so the distinction is noise here.
  for (let i = 0; i < 16 * 16; i++) {
    assert.equal(n[i * 3] + 0, 0);
    assert.equal(n[i * 3 + 1] + 0, 0);
    assert.equal(n[i * 3 + 2], 1);
  }
});

test("normals are unit length everywhere on a real field", () => {
  const h = grid(32, (x, y) => (((x * 7 + y * 13) % 11) / 11) * 0.8);
  const n = heightToNormal(h, 32, { reliefM: 0.05, worldSizeM: 1 });
  for (let i = 0; i < 32 * 32; i++) {
    const len = Math.hypot(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
    assert.ok(Math.abs(len - 1) < 1e-12, `len ${len}`);
    assert.ok(n[i * 3 + 2] > 0, "tangent-space Z must point out of the surface");
  }
});

test("the normal follows the OpenGL green-up convention on a ramp", () => {
  const size = 16;
  // Height rises with IMAGE Y (downwards). The surface therefore faces UP-image, so the
  // tangent Y component must be POSITIVE — that is the +Y-up / green-up convention Godot,
  // three.js and Unity all sample. A DirectX-style (green-down) map would be negative here.
  const n = heightToNormal(
    grid(size, (_x, y) => y / (size - 1)),
    size,
    { reliefM: 0.5, worldSizeM: 1 },
  );
  const at = (x, y) => [n[(y * size + x) * 3], n[(y * size + x) * 3 + 1]];
  const [nx, ny] = at(8, 8);
  assert.equal(nx + 0, 0, "a pure V ramp has no X tilt");
  assert.ok(ny > 0.1, `expected green-up (+Y), got ${ny}`);

  // And a ramp rising with X must tilt -X.
  const nx2 = heightToNormal(
    grid(size, (x) => x / (size - 1)),
    size,
    { reliefM: 0.5, worldSizeM: 1 },
  )[(8 * size + 8) * 3];
  assert.ok(nx2 < -0.1, `expected -X tilt, got ${nx2}`);
});

test("the Sobel sampler wraps, so the normal map is as seamless as the height", () => {
  const size = 16;
  // A field periodic in x: the column-0 and column-15 normals must be ordinary neighbours.
  const h = grid(size, (x) => 0.5 + (0.2 * (x % 4)) / 4);
  const n = heightToNormal(h, size, { reliefM: 0.1, worldSizeM: 1 });
  // x=0 and x=4 are the same phase of the period-4 field, so their normals must match.
  for (let c = 0; c < 3; c++)
    assert.ok(Math.abs(n[(0 + 0) * 3 + c] - n[4 * 3 + c]) < 1e-12, "wrap-sampled Sobel");
});

// --- cavity AO ---------------------------------------------------------------------

test("cavity AO is 1 on a flat field and darkens a pit", () => {
  const size = 32;
  const flat = cavityAo(
    grid(size, () => 0.5),
    size,
  );
  for (const v of flat) assert.ok(Math.abs(v - 1) < 1e-12);
  const pit = grid(size, (x, y) => (Math.abs(x - 16) < 3 && Math.abs(y - 16) < 3 ? 0 : 1));
  const ao = cavityAo(pit, size);
  assert.ok(ao[16 * size + 16] < 0.8, `pit centre ao ${ao[16 * size + 16]}`);
  assert.ok(ao[2 * size + 2] > 0.95, "far from the pit stays open");
});

// --- end-to-end pixel contract --------------------------------------------------------

test("evaluateSurface + encoders produce decodable, in-range maps", () => {
  const size = 32;
  const { albedo, height, rough, metal, aoBase } = evaluateSurface({
    program: "masonry",
    params: {},
    size,
    seed: 7,
  });
  const nrm = heightToNormal(height, size, { reliefM: 0.02, worldSizeM: 1 });
  const cav = cavityAo(height, size);
  const ao = cav.map((v, i) => v * aoBase[i]);

  const a = decodePng(toPng(albedoRgba(albedo, size), size));
  const n = decodePng(toPng(normalRgba(nrm, size), size));
  const o = decodePng(toPng(ormRgba(ao, rough, metal, size), size));
  for (const p of [a, n, o]) {
    assert.equal(p.width, size);
    assert.equal(p.height, size);
    assert.equal(p.data.length, size * size * 4);
  }
  // Encoded as colorType 2 (no alpha): every alpha byte comes back opaque.
  for (let i = 0; i < size * size; i++) assert.equal(a.data[i * 4 + 3], 255);
  // ORM's blue channel is metallic; masonry is a dielectric, so it must be exactly 0.
  for (let i = 0; i < size * size; i++) assert.equal(o.data[i * 4 + 2], 0);
});

test("evaluateSurface rejects an unknown program and unknown params", () => {
  assert.throws(() => evaluateSurface({ program: "nope", size: 4, seed: 1 }), /unknown surface/);
  assert.throws(
    () => evaluateSurface({ program: "ground", params: { pebbleRadus: 1 }, size: 4, seed: 1 }),
    /unknown params.*pebbleRadus/,
  );
});

test("pixelHash is stable and seed-sensitive", () => {
  const bake = (seed) => {
    const { albedo } = evaluateSurface({ program: "ground", params: {}, size: 16, seed });
    return pixelHash(albedoRgba(albedo, 16));
  };
  assert.equal(bake(3), bake(3));
  assert.notEqual(bake(3), bake(4));
});
