import assert from "node:assert/strict";
import { test } from "node:test";
import { castFraction, defringe, edgeBand, keySpill, MAGENTA } from "./defringe.mjs";

function image(width, height, px = [0, 0, 0, 0]) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) data.set(px, p * 4);
  return { data, width, height };
}
const set = (img, x, y, px) => img.data.set(px, (y * img.width + x) * 4);
const at = (data, w, x, y) => [...data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

test("keySpill measures the key's excess over its guard channels", () => {
  assert.equal(keySpill(230, 70, 210, MAGENTA), 140, "pink: min(R,B) - G");
  assert.ok(keySpill(40, 90, 200, MAGENTA) <= 0, "blue art carries no magenta spill");
  assert.equal(keySpill(80, 200, 60, { r: 0, g: 255, b: 0 }), 120, "green key: G - max(R,B)");
});

test("edgeBand pads at the canvas border: a pixel touching the edge is in the band", () => {
  const img = image(8, 8, [40, 90, 200, 255]); // fully opaque, no transparent pixel at all
  const band = edgeBand(img.data, 8, 8, 2);
  assert.equal(band[0], 1, "corner is within 2 px of the canvas border");
  assert.equal(band[1 * 8 + 1], 1);
  assert.equal(band[3 * 8 + 3], 0, "the centre is not");
});

test("a pink edge at the CANVAS BORDER is despilled (no transparent neighbour needed)", () => {
  // A subject cropped by the canvas: its left two columns are a magenta-cast fringe the keyer's
  // tolerance let through, and nothing transparent touches them — only the canvas border does.
  const img = image(12, 12, [40, 90, 200, 255]);
  for (let y = 0; y < 12; y++) for (let x = 0; x < 2; x++) set(img, x, y, [230, 70, 210, 255]);
  const out = defringe(img.data, 12, 12, { key: MAGENTA });
  for (let y = 0; y < 12; y++)
    for (let x = 0; x < 2; x++) {
      const [r, g, b, a] = at(out, 12, x, y);
      assert.ok(keySpill(r, g, b, MAGENTA) <= 0, `(${x},${y}) still pink: ${[r, g, b]}`);
      assert.equal(a, 255, "despill never touches alpha");
    }
  assert.deepEqual(at(out, 12, 6, 6), [40, 90, 200, 255], "the interior is untouched");
});

test("a black semi-transparent rim is recoloured from the art; an opaque black outline survives", () => {
  // Green disc-ish block on transparency, wrapped in a 1 px black rim at alpha 128 (the residue a
  // learned matte or a black-premultiplied export leaves). A separate opaque black outline block is art.
  const img = image(20, 12);
  for (let y = 2; y < 10; y++) for (let x = 2; x < 10; x++) set(img, x, y, [60, 180, 60, 255]);
  for (let x = 1; x < 11; x++) {
    set(img, x, 1, [10, 10, 10, 128]);
    set(img, x, 10, [10, 10, 10, 128]);
  }
  for (let y = 1; y < 11; y++) {
    set(img, 1, y, [10, 10, 10, 128]);
    set(img, 10, y, [10, 10, 10, 128]);
  }
  for (let y = 2; y < 10; y++) for (let x = 13; x < 18; x++) set(img, x, y, [8, 8, 8, 255]);
  for (let y = 2; y < 10; y++) set(img, 18, y, [8, 8, 8, 128]); // that outline's own AA edge
  const out = defringe(img.data, 20, 12, { key: MAGENTA });
  for (const [x, y] of [
    [1, 1],
    [5, 1],
    [10, 6],
    [1, 10],
  ]) {
    const px = at(out, 20, x, y);
    assert.equal(px[3], 128, `(${x},${y}) keeps its soft alpha`);
    assert.ok(luma(px) > 80, `(${x},${y}) is no longer a black rim: ${px}`);
    assert.ok(px[1] > px[0] && px[1] > px[2], `(${x},${y}) took the art's green hue: ${px}`);
  }
  assert.deepEqual(at(out, 20, 15, 5), [8, 8, 8, 255], "an opaque black outline is art");
  assert.deepEqual(at(out, 20, 18, 5), [8, 8, 8, 128], "the outline's own AA edge is art too");
});

test("a translucent lotus keeps its hue: in-range art colours are exempt", () => {
  // A pink lotus: an opaque core and wide translucent petals in the SAME pink. Pink sits close to
  // the magenta key, so a blind despill would grey every petal; the art-colour exemption keeps it.
  const pink = [240, 150, 200];
  const img = image(24, 24);
  for (let y = 2; y < 22; y++)
    for (let x = 2; x < 22; x++) {
      const core = x >= 8 && x < 16 && y >= 8 && y < 16;
      set(img, x, y, [...pink, core ? 255 : 110]);
    }
  set(img, 4, 4, [236, 154, 196, 110]); // a slight variation inside the petal still reads as art
  const out = defringe(img.data, 24, 24, { key: MAGENTA });
  assert.deepEqual(at(out, 24, 3, 12), [...pink, 110], "a translucent petal edge keeps its pink");
  assert.deepEqual(at(out, 24, 2, 2), [...pink, 110], "the petal tip at the band keeps its pink");
  assert.deepEqual(at(out, 24, 4, 4), [236, 154, 196, 110], "an in-range variation keeps its hue");
});

test("isolated translucent pink art (no opaque art it could be the fringe of) keeps its hue", () => {
  // A magenta-ish translucent shape on its own — no opaque same-colour core to exempt it, and no
  // opaque non-key art beside it, so nothing corroborates that it is a key fringe. A blind despill
  // turned [250,10,240,128] into [20,10,10,128].
  const img = image(30, 12);
  for (let y = 3; y < 9; y++) for (let x = 3; x < 9; x++) set(img, x, y, [250, 10, 240, 128]);
  // Elsewhere on the canvas: real art with a genuine key-cast rim, which must still be despilled.
  for (let y = 3; y < 9; y++) for (let x = 18; x < 24; x++) set(img, x, y, [40, 90, 200, 255]);
  for (let y = 3; y < 9; y++) set(img, 24, y, [230, 70, 210, 140]);
  const out = defringe(img.data, 30, 12, { key: MAGENTA });
  assert.deepEqual(
    at(out, 30, 3, 3),
    [250, 10, 240, 128],
    "the isolated shape's edge keeps its hue",
  );
  assert.deepEqual(at(out, 30, 5, 5), [250, 10, 240, 128], "and its interior");
  const [r, g, b, a] = at(out, 30, 24, 5);
  assert.ok(keySpill(r, g, b, MAGENTA) <= 0, `the real rim is still despilled: ${[r, g, b]}`);
  assert.equal(a, 140);
});

test("a soft glow outside the band is despilled; its opaque core is left alone", () => {
  // Opaque white core; a translucent glow ring around it carries magenta matte contamination.
  const img = image(30, 30);
  for (let y = 0; y < 30; y++)
    for (let x = 0; x < 30; x++) {
      const d = Math.hypot(x - 15, y - 15);
      if (d <= 6) set(img, x, y, [250, 250, 240, 255]);
      else if (d <= 13) {
        const t = (d - 6) / 7; // further out = more key in the colour, less alpha
        set(img, x, y, [255, Math.round(240 - 150 * t), 255, Math.round(220 - 180 * t)]);
      }
    }
  const out = defringe(img.data, 30, 30, { key: MAGENTA });
  const [r, g, b, a] = at(out, 30, 15 + 9, 15); // d = 9: inside the glow, far outside the 2 px band
  assert.ok(keySpill(r, g, b, MAGENTA) <= 0, `the glow is despilled: ${[r, g, b]}`);
  assert.equal(a, img.data[(15 * 30 + 24) * 4 + 3], "alpha is untouched");
  assert.deepEqual(at(out, 30, 15, 15), [250, 250, 240, 255], "the opaque core is untouched");
});

test("defringe is a byte-for-byte no-op on a clean cut", () => {
  const img = image(10, 10);
  for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) set(img, x, y, [40, 160, 60, 255]);
  assert.deepEqual(defringe(img.data, 10, 10, { key: MAGENTA }), img.data);
});

test("castFraction counts the outline pixels that still carry key spill", () => {
  const img = image(10, 10);
  for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) set(img, x, y, [40, 90, 200, 255]);
  assert.equal(castFraction(img.data, 10, 10, { key: MAGENTA }).fraction, 0);
  for (let x = 3; x < 7; x++) set(img, x, 3, [200, 40, 220, 255]);
  const c = castFraction(img.data, 10, 10, { key: MAGENTA });
  assert.equal(c.outline, 12);
  assert.equal(c.cast, 4);
});
