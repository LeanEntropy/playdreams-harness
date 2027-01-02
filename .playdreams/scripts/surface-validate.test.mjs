import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bakeSurface, loadCatalogEntry } from "./jen-bake-surfaces.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import {
  checkMipSafety,
  checkNormal,
  checkOrm,
  checkSeam,
  surfacesIn,
  validateSurfaceSet,
} from "./surface-validate.mjs";

const img = (size, f) => {
  const data = Buffer.alloc(size * size * 4, 255);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [r, g, b] = f(x, y);
      const o = (y * size + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
    }
  return { width: size, height: size, data };
};

// --- normal ------------------------------------------------------------------------

test("checkNormal accepts a straight-up map and rejects a flat grey one", () => {
  const up = img(16, () => [128, 128, 255]);
  const good = checkNormal(up);
  assert.ok(good.ok, JSON.stringify(good));
  assert.equal(good.negZ, 0);

  // 50% grey in every channel decodes to ~(0,0,0): length ~0. This is what a roughness map
  // mistakenly imported as a normal map looks like.
  const grey = checkNormal(img(16, () => [128, 128, 128]));
  assert.ok(!grey.ok);
  assert.equal(grey.offUnit, 16 * 16);
  assert.ok(grey.meanLen < 0.02);

  // A blue channel below 128 decodes to a normal pointing INTO the surface — impossible in
  // tangent space, and the sign of a flipped or wrongly-packed map.
  assert.equal(checkNormal(img(16, () => [128, 128, 100])).negZ, 16 * 16);
});

test("checkNormal rejects a normal map pushed through an sRGB transfer", () => {
  // A tilted unit normal, then sRGB-encoded by mistake — the classic import-flag bug. The
  // lengths stop being 1 and the check catches it.
  const srgb = (l) =>
    Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
  const n = [0.6, 0.0, 0.8];
  const bytes = n.map((c) => srgb((c + 1) / 2));
  const bad = checkNormal(img(16, () => bytes));
  assert.ok(!bad.ok, `sRGB-mangled normal should fail, got ${JSON.stringify(bad)}`);
  assert.equal(bad.offUnit, 16 * 16);
});

// --- ORM ---------------------------------------------------------------------------

test("checkOrm accepts a plausible map and flags a flat / dark / half-metal one", () => {
  const ok = checkOrm(img(16, (x) => [240, 100 + x * 6, x < 8 ? 0 : 255]));
  assert.ok(ok.ok, JSON.stringify(ok.notes));

  const flat = checkOrm(img(16, () => [240, 180, 0]));
  assert.ok(!flat.ok);
  assert.match(flat.notes.join(" "), /roughness is flat/);

  const dark = checkOrm(img(16, (x) => [20, 100 + x * 6, 0]));
  assert.match(dark.notes.join(" "), /occlusion mean/);

  const halfMetal = checkOrm(img(16, (x) => [240, 100 + x * 6, 128]));
  assert.match(halfMetal.notes.join(" "), /intermediate metallic/);
});

// --- seam --------------------------------------------------------------------------

test("checkSeam passes a genuinely tiling gradient and fails a deliberate seam", () => {
  // A triangle wave in x is exactly periodic: column 0 and column w-1 are neighbours.
  const tri = (x, n) => Math.round(255 * (1 - Math.abs((2 * x) / n - 1)));
  const seamless = checkSeam(img(64, (x) => [tri(x, 64), tri(x, 64), tri(x, 64)]));
  assert.ok(seamless.ok, JSON.stringify(seamless));

  // A saw ramp is NOT periodic: 0 meets 255 at the wrap. That is a seam.
  const seamed = checkSeam(img(64, (x) => [x * 4, x * 4, x * 4]));
  assert.ok(!seamed.ok, JSON.stringify(seamed));
  assert.ok(seamed.ratio > 10, `expected a large seam ratio, got ${seamed.ratio}`);
});

test("checkSeam does not cry seam on an anisotropic texture", () => {
  // Fast in y, flat in x — the brushed-metal case. Pooling both wraps against one interior
  // baseline reported a false seam here; per-axis + adjacent-line control does not.
  const s = checkSeam(img(64, (_x, y) => [(y * 37) % 256, (y * 37) % 256, (y * 37) % 256]));
  assert.ok(s.ok, JSON.stringify(s));
});

// --- mip safety ------------------------------------------------------------------------

test("checkMipSafety passes a smooth normal map and fails a checkerboard one", () => {
  const smooth = checkMipSafety(img(64, () => [128, 128, 255]));
  assert.ok(smooth.ok);
  assert.ok(smooth.worst > 0.99);

  // Alternating hard tilts: the 2x2 box average cancels to nearly nothing. This is exactly
  // the "normal map that averages to garbage at distance" defect.
  const checker = checkMipSafety(img(64, (x, y) => ((x + y) % 2 ? [255, 255, 128] : [0, 0, 128])));
  assert.ok(!checker.ok, JSON.stringify(checker));
  assert.ok(checker.worst < 0.6, `worst ${checker.worst}`);
});

// --- set-level ---------------------------------------------------------------------------

test("validateSurfaceSet reads a real baked triple off disk", () => {
  const dir = makeTempDir("pd-surf-");
  const here = dirname(fileURLToPath(import.meta.url));
  const entry = loadCatalogEntry(join(here, "..", "art-surfaces", "ground.json"));
  const baked = bakeSurface(entry, { size: 256 });
  for (const [k, buf] of Object.entries(baked.png))
    writeFileSync(join(dir, `ground_${k}.png`), buf);
  assert.deepEqual(surfacesIn(dir), ["ground"]);
  const r = validateSurfaceSet(dir, "ground");
  assert.ok(r.ok, JSON.stringify(r.checks, null, 2));
});

test("the bake refuses a size that puts a structural feature under a few texels", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const entry = loadCatalogEntry(join(here, "..", "art-surfaces", "masonry.json"));
  // 64px puts masonry's 12 mm mortar joint on 0.6 texels — it aliases into a normal-map
  // seam, which is exactly the defect this guard exists to make loud.
  assert.throws(() => bakeSurface(entry, { size: 64 }), /finest structural feature/);
});

test("a re-encoded PNG round-trips through decode unchanged", () => {
  const src = img(8, (x, y) => [x * 30, y * 30, 7]);
  const round = decodePng(encodePng({ width: 8, height: 8, data: src.data, colorType: 2 }));
  for (let i = 0; i < 8 * 8; i++)
    for (let c = 0; c < 3; c++) assert.equal(round.data[i * 4 + c], src.data[i * 4 + c]);
});
