import assert from "node:assert/strict";
import test from "node:test";
import { COVERAGE_FLOOR, parseRgb, recolour } from "./art-digit-recolour.mjs";

// A 4x1 strip: transparent, dark outline, mid, full-bright fill.
function strip() {
  const data = new Uint8Array(16);
  const put = (i, r, g, b, a) => {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  };
  put(0, 0, 0, 0, 0);
  put(1, 30, 24, 10, 255);
  put(2, 130, 110, 44, 255);
  put(3, 246, 210, 84, 255);
  return { width: 4, height: 1, data };
}

const MINT = [143, 197, 138];

test("the flat fill carries one colour and puts all the variation in alpha", () => {
  const out = recolour(strip(), MINT);
  // Every pixel that survived is exactly the target colour — that is what "flat" means.
  for (let i = 0; i < out.data.length; i += 4) {
    if (out.data[i + 3] === 0) continue;
    assert.deepEqual([out.data[i], out.data[i + 1], out.data[i + 2]], MINT);
  }
  // The brightest source pixel is fully opaque; the mid one is partial; both are ink.
  assert.equal(out.data[15], 255);
  assert.ok(out.data[11] > 0 && out.data[11] < 255, `mid pixel alpha ${out.data[11]}`);
});

test("a fully transparent source pixel stays transparent", () => {
  const out = recolour(strip(), MINT);
  assert.equal(out.data[3], 0);
});

test("the dark outline becomes a soft edge, not a ring in the wrong hue", () => {
  const out = recolour(strip(), MINT);
  // Source outline luminance is ~24 against a peak of ~211: about 11% coverage.
  assert.ok(out.data[7] > 0, "the outline must not vanish entirely");
  assert.ok(out.data[7] < 60, `the outline must be a faint edge, got alpha ${out.data[7]}`);
});

test("coverage below the floor is dropped rather than left as a haze", () => {
  const img = strip();
  // A pixel at 1% of peak luminance: below the floor.
  img.data[4] = 2;
  img.data[5] = 2;
  img.data[6] = 2;
  img.data[7] = 255;
  const out = recolour(img, MINT);
  assert.equal(out.data[7], 0);
  assert.ok(COVERAGE_FLOOR > 0, "the floor must be a real threshold");
});

test("--keep-outline restates the source's own light/dark structure in the new hue", () => {
  const out = recolour(strip(), MINT, { keepOutline: true });
  // Alpha is untouched; the DARK pixel stays dark, in the target hue rather than the source's.
  assert.equal(out.data[7], 255);
  assert.ok(out.data[4] < out.data[12], "the outline must stay darker than the fill");
  assert.deepEqual([out.data[12], out.data[13], out.data[14]], MINT, "the peak fill IS the target");
});

test("parseRgb accepts three channels and refuses anything else", () => {
  assert.deepEqual(parseRgb("143,197,138"), [143, 197, 138]);
  assert.deepEqual(parseRgb(" 0 , 255 , 12 "), [0, 255, 12]);
  assert.throws(() => parseRgb("143,197"), /three 0-255 integers/);
  assert.throws(() => parseRgb("143,197,300"), /three 0-255 integers/);
  assert.throws(() => parseRgb("143,197,x"), /three 0-255 integers/);
});
