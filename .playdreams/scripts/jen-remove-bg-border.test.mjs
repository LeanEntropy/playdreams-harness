// Border-connected keying (--from-border, --holes, specks, the refusal) and soft-FX alpha
// (--alpha-from-luma), on synthetic fixtures checked over dark and light.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { keepAll } from "./jen-frames-matte.mjs";
import { parseCli, removeBackground } from "./jen-remove-bg.mjs";
import { BorderKeyError, borderConnected, keyFromBorder } from "./lib/border-key.mjs";
import { alphaFromLuma } from "./lib/luma-alpha.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const KEY = { r: 255, g: 0, b: 255 };
const W = 40;
const H = 40;

/** A W x H RGBA image from a painter (x, y) -> [r, g, b, a]. */
function paint(fn, w = W, h = H) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fn(x, y), (y * w + x) * 4);
  return data;
}
const alphaAt = (d, x, y, w = W) => d[(y * w + x) * 4 + 3];
const rgbAt = (d, x, y, w = W) => Array.from(d.subarray((y * w + x) * 4, (y * w + x) * 4 + 3));
const magenta = [255, 0, 255, 255];
const ring = (x, y) => x >= 10 && x < 30 && y >= 10 && y < 30; // the logo's outer square
const inner = (x, y) => x >= 16 && x < 24 && y >= 16 && y < 24; // its enclosed interior

// A logo: a dark-blue square ring on magenta, its INTERIOR also magenta (key-coloured art).
const logo = paint((x, y) => (inner(x, y) ? magenta : ring(x, y) ? [20, 40, 120, 255] : magenta));

/** Composite over a solid background: what the cutout looks like in play. */
const over = (d, bg) => (x, y) => {
  const i = (y * W + x) * 4;
  const a = d[i + 3] / 255;
  return [0, 1, 2].map((c) => Math.round(d[i + c] * a + bg[c] * (1 - a)));
};

test("--from-border keeps a key-coloured region enclosed by the art; a global key would not", () => {
  const r = keyFromBorder(logo, W, H, KEY, { speck: 0 });
  assert.equal(alphaAt(r.data, 2, 2), 0, "the border-connected background is gone");
  assert.equal(alphaAt(r.data, 20, 20), 255, "the enclosed interior survives");
  assert.equal(alphaAt(r.data, 12, 12), 255, "the art survives");
  assert.equal(r.share, 1);
  // Over dark and over light, the interior still reads magenta and the outside reads the backdrop.
  for (const bg of [
    [16, 16, 20],
    [240, 240, 240],
  ]) {
    assert.deepEqual(over(r.data, bg)(20, 20), [255, 0, 255]);
    assert.deepEqual(over(r.data, bg)(1, 1), bg);
  }
});

test("--holes also clears enclosed key regions at or above the size threshold", () => {
  const small = keyFromBorder(logo, W, H, KEY, { holes: 65, speck: 0 });
  assert.equal(alphaAt(small.data, 20, 20), 255, "a 64 px interior is under a 65 px threshold");
  const big = keyFromBorder(logo, W, H, KEY, { holes: 64, speck: 0 });
  assert.equal(alphaAt(big.data, 20, 20), 0);
  assert.equal(big.holes, 1);
});

test("art touching the edge is kept; a border that is not mostly key is refused", () => {
  // A bar running off the left edge (art touching the border), the rest magenta.
  const edge = paint((x, y) => (x < 12 && y >= 15 && y < 25 ? [200, 160, 40, 255] : magenta));
  const r = keyFromBorder(edge, W, H, KEY, { speck: 0 });
  assert.equal(alphaAt(r.data, 0, 20), 255, "the art at the edge stays");
  assert.equal(alphaAt(r.data, 30, 30), 0);
  // A photo-like frame: the border is mostly NOT the key colour.
  const scene = paint((x) => (x < 30 ? [90, 120, 60, 255] : magenta));
  assert.throws(() => keyFromBorder(scene, W, H, KEY), BorderKeyError);
  assert.throws(() => keyFromBorder(scene, W, H, KEY), /border is the key colour/);
  // The override: a caller may lower the bar.
  assert.doesNotThrow(() => keyFromBorder(scene, W, H, KEY, { minBorderShare: 0.1 }));
});

test("specks (tiny opaque islands left in the background) are dropped", () => {
  const speckled = paint((x, y) =>
    x === 3 && y === 3 ? [10, 10, 10, 255] : ring(x, y) ? [20, 40, 120, 255] : magenta,
  );
  const r = keyFromBorder(speckled, W, H, KEY, { speck: 4 });
  assert.equal(alphaAt(r.data, 3, 3), 0);
  assert.equal(r.specks, 1);
  assert.equal(alphaAt(r.data, 20, 20), 255, "the logo (now solid) stays");
});

test("keepAll is unchanged by the shared component module (same pixels as the old inline flood)", () => {
  // Near-black letterbox on the left, a subject with an enclosed black outline in the middle.
  const img = paint((x, y) => {
    if (x < 5) return [0, 0, 0, 255];
    if (ring(x, y) && !inner(x, y)) return [200, 100, 50, 255];
    if (inner(x, y)) return [0, 0, 0, 255];
    return [255, 0, 255, 0];
  });
  const out = keepAll(img, W, H);
  // Reference: the pre-refactor algorithm, inline.
  const mask = new Uint8Array(W * H);
  for (let p = 0; p < mask.length; p++)
    mask[p] = img[p * 4] + img[p * 4 + 1] + img[p * 4 + 2] < 46 ? 1 : 0;
  const bar = borderConnected(mask, W, H);
  const dil = new Uint8Array(bar);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (
        !bar[p] &&
        ((x > 0 && bar[p - 1]) ||
          (x < W - 1 && bar[p + 1]) ||
          (y > 0 && bar[p - W]) ||
          (y < H - 1 && bar[p + W]))
      )
        dil[p] = 1;
    }
  for (let p = 0; p < dil.length; p++) assert.equal(out[p * 4 + 3], dil[p] ? 0 : img[p * 4 + 3]);
  assert.equal(alphaAt(out, 20, 20), 255, "the enclosed black outline survives");
  assert.equal(alphaAt(out, 2, 20), 0, "the letterbox is gone");
});

test("--alpha-from-luma: a soft white glow on black becomes straight alpha that reproduces it over black", () => {
  const glow = paint((x, y) => {
    const v = Math.max(0, 255 - Math.round(Math.hypot(x - 20, y - 20) * 14));
    return [v, v, v, 255];
  });
  const out = alphaFromLuma(glow, W, H);
  assert.equal(alphaAt(out, 20, 20), 255, "the core is opaque");
  assert.equal(alphaAt(out, 0, 0), 0, "pure black is transparent");
  const mid = alphaAt(out, 25, 20);
  assert.ok(mid > 0 && mid < 255, `the falloff is soft (${mid})`);
  assert.deepEqual(rgbAt(out, 25, 20), [255, 255, 255], "colour is unpremultiplied to white");
  // Over black it matches the source; over light it stays a soft white, no black halo.
  for (const [x, y] of [
    [20, 20],
    [25, 20],
    [30, 20],
  ])
    assert.deepEqual(over(out, [0, 0, 0])(x, y), rgbAt(glow, x, y));
  const onLight = over(out, [200, 200, 200])(25, 20);
  assert.ok(onLight[0] >= 200, `no dark fringe over a light backdrop (${onLight[0]})`);
  // A tinted effect never clips: rgb / max(rgb) stays in range.
  const tint = alphaFromLuma(
    paint(() => [200, 100, 50, 255], 1, 1),
    1,
    1,
  );
  assert.deepEqual(rgbAt(tint, 0, 0, 1), [255, 128, 64]);
});

test("removeBackground: the file path with fromBorder, holes and alphaFromLuma", async () => {
  const dir = makeTempDir("remove-bg-border-");
  const src = join(dir, "logo.png");
  writeFileSync(src, encodePng({ width: W, height: H, data: logo }));
  const out = join(dir, "out.png");
  await removeBackground(src, out, { keyColor: "#ff00ff", fromBorder: true, crop: false });
  assert.equal(alphaAt(decodePng(readFileSync(out)).data, 20, 20), 255);
  await removeBackground(src, out, {
    keyColor: "#ff00ff",
    fromBorder: true,
    holes: 10,
    crop: false,
  });
  assert.equal(alphaAt(decodePng(readFileSync(out)).data, 20, 20), 0);
  // The global key (no --from-border) is unchanged: it eats the enclosed interior.
  await removeBackground(src, out, { keyColor: "#ff00ff", crop: false });
  assert.equal(alphaAt(decodePng(readFileSync(out)).data, 20, 20), 0);
  const fx = join(dir, "fx.png");
  writeFileSync(
    fx,
    encodePng({ width: 2, height: 1, data: Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]) }),
  );
  await removeBackground(fx, out, { alphaFromLuma: true, crop: false });
  assert.deepEqual(Array.from(decodePng(readFileSync(out)).data), [0, 0, 0, 0, 255, 255, 255, 255]);
});

test("--from-border on an image whose border is already transparent says so, clearly", () => {
  const cut = paint((x, y) => (ring(x, y) ? [20, 40, 120, 255] : [0, 0, 0, 0]));
  assert.throws(
    () => keyFromBorder(cut, W, H, KEY),
    (e) => e instanceof BorderKeyError && /already transparent/.test(e.message),
  );
  const clear = paint(() => [0, 0, 0, 0]);
  assert.throws(
    () => keyFromBorder(clear, W, H, KEY),
    (e) => e instanceof BorderKeyError && /fully transparent/.test(e.message),
  );
});

test("--speck is an explicit flag, and the run says how many specks it dropped", async () => {
  assert.equal(parseCli(["a.png", "b.png", "--speck", "9"]).flags["--speck"], 9);
  assert.match(parseCli(["a.png", "b.png", "--speck", "x"]).bad, /--speck/);
  const dir = makeTempDir("remove-bg-speck-");
  const src = join(dir, "s.png");
  const speckled = paint((x, y) =>
    x === 3 && y === 3 ? [10, 10, 10, 255] : ring(x, y) ? [20, 40, 120, 255] : magenta,
  );
  writeFileSync(src, encodePng({ width: W, height: H, data: speckled }));
  const seen = [];
  await removeBackground(src, join(dir, "o.png"), {
    keyColor: "#ff00ff",
    fromBorder: true,
    crop: false,
    speck: 4,
    onKeyed: (s) => seen.push(s),
  });
  assert.equal(seen[0].specks, 1);
  assert.equal(seen[0].speck, 4);
});
