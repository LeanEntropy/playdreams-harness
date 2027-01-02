import assert from "node:assert/strict";
import test from "node:test";
import {
  chromaKeyColor,
  chromaKeyMagenta,
  dilate1,
  fitTo,
  keepAll,
  keepLargestComponent,
  labelComponents,
  letterboxCropBox,
  MAX_RGB_DIST,
  premultBoxDownscale,
} from "./jen-frames-matte.mjs";

// Build an RGBA frame from a row-major array of [r,g,b,a] tuples.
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

test("chroma key removes magenta AND its anti-aliased fringe, keeps skin tones", () => {
  const f = frame(4, 1);
  setPx(f, 0, 0, [255, 0, 255, 255]); // pure magenta
  setPx(f, 1, 0, [200, 60, 190, 255]); // fringe: still high R/B, low G
  setPx(f, 2, 0, [222, 170, 140, 255]); // skin — high G, must survive
  setPx(f, 3, 0, [255, 255, 255, 255]); // white highlight — must survive
  const out = chromaKeyMagenta(f.data);
  assert.equal(alphaAt(out, 4, 0, 0), 0);
  assert.equal(alphaAt(out, 4, 1, 0), 0);
  assert.equal(alphaAt(out, 4, 2, 0), 255);
  assert.equal(alphaAt(out, 4, 3, 0), 255);
});

test("chromaKeyColor clears a chosen solid background within tolerance and keeps the subject", () => {
  const f = frame(3, 1);
  setPx(f, 0, 0, [12, 34, 200, 255]); // exact background colour
  setPx(f, 1, 0, [16, 30, 205, 255]); // an anti-aliased fringe of the same background
  setPx(f, 2, 0, [40, 160, 90, 255]); // the subject — far from the key colour
  const out = chromaKeyColor(f.data, { r: 12, g: 34, b: 200, tolerance: 5 });
  assert.equal(alphaAt(out, 3, 0, 0), 0, "the exact background colour is cleared");
  assert.equal(alphaAt(out, 3, 1, 0), 0, "a near fringe within tolerance is cleared");
  assert.equal(alphaAt(out, 3, 2, 0), 255, "the subject survives");
});

test("chromaKeyColor's tolerance is a percentage of the Euclidean RGB distance", () => {
  const f = frame(2, 1);
  setPx(f, 0, 0, [100, 100, 100, 255]);
  setPx(f, 1, 0, [130, 100, 100, 255]); // exactly 30 units away on one channel
  // A tolerance whose threshold is just under 30 leaves BOTH; one just over clears the far pixel.
  const under = (29 / MAX_RGB_DIST) * 100;
  const over = (31 / MAX_RGB_DIST) * 100;
  const lo = chromaKeyColor(f.data, { r: 100, g: 100, b: 100, tolerance: under });
  assert.equal(alphaAt(lo, 2, 1, 0), 255, "31-away pixel survives a sub-30 threshold");
  const hi = chromaKeyColor(f.data, { r: 100, g: 100, b: 100, tolerance: over });
  assert.equal(alphaAt(hi, 2, 0, 0), 0, "the target colour is always cleared");
  assert.equal(alphaAt(hi, 2, 1, 0), 0, "a 30-away pixel clears once the threshold passes it");
});

test("labelComponents is 4-connected — a diagonal touch is TWO blobs", () => {
  const mask = new Uint8Array([1, 0, 0, 1]); // 2x2, opposite corners
  const { count, sizes } = labelComponents(mask, 2, 2);
  assert.equal(count, 2);
  assert.deepEqual(sizes, [1, 1]);
});

test("labelComponents survives a full-frame blob without stack overflow", () => {
  const w = 300;
  const h = 300;
  const { count, sizes } = labelComponents(new Uint8Array(w * h).fill(1), w, h);
  assert.equal(count, 1);
  assert.equal(sizes[0], w * h);
});

test("keepLargestComponent keeps the body and drops specks — and DROPS a detached prop", () => {
  const f = frame(9, 3, [0, 0, 0, 0]);
  for (let x = 0; x < 4; x++) for (let y = 0; y < 3; y++) setPx(f, x, y, [10, 10, 10, 255]); // body
  setPx(f, 8, 0, [10, 10, 10, 255]); // a detached prop (or a speck) — keys apart
  const out = keepLargestComponent(f.data, 9, 3);
  assert.equal(alphaAt(out, 9, 0, 0), 255, "body survives");
  assert.equal(alphaAt(out, 9, 8, 0), 0, "detached piece is dropped — the documented trap");
});

test("keepAll keeps a detached prop and still removes the border-connected black bar", () => {
  const f = frame(9, 3, [90, 90, 90, 255]); // mid-grey subject field
  for (let y = 0; y < 3; y++) setPx(f, 0, y, [0, 0, 0, 255]); // letterbox column on the frame edge
  setPx(f, 4, 1, [0, 0, 0, 255]); // the subject's OWN enclosed outline pixel
  setPx(f, 8, 0, [90, 90, 90, 255]); // detached prop
  const out = keepAll(f.data, 9, 3);
  assert.equal(alphaAt(out, 9, 0, 1), 0, "border-connected black bar removed");
  assert.equal(alphaAt(out, 9, 4, 1), 255, "enclosed black outline survives");
  assert.equal(
    alphaAt(out, 9, 8, 0),
    255,
    "detached prop survives — that is the point of keep-all",
  );
});

test("dilate1 grows a single pixel to its 4-neighbourhood", () => {
  const m = new Uint8Array(9);
  m[4] = 1;
  const d = dilate1(m, 3, 3);
  assert.deepEqual([...d], [0, 1, 0, 1, 1, 1, 0, 1, 0]);
});

test("premultiplied downscale does NOT bleed the transparent pixel's colour into the edge", () => {
  // 2x1 -> 1x1. Left: opaque red. Right: fully transparent but carrying magenta
  // RGB (exactly what a chroma-keyed frame looks like). A naive RGB average
  // would give (255,0,127) — a pink fringe. Premultiplied must give pure red.
  const f = frame(2, 1);
  setPx(f, 0, 0, [255, 0, 0, 255]);
  setPx(f, 1, 0, [255, 0, 255, 0]);
  const out = premultBoxDownscale(f.data, 2, 1, 1, 1);
  assert.deepEqual([out[0], out[1], out[2]], [255, 0, 0]);
  assert.equal(out[3], 128, "alpha is the area average of 255 and 0");
});

test("box downscale area-averages opaque colour", () => {
  const f = frame(2, 2);
  setPx(f, 0, 0, [0, 0, 0, 255]);
  setPx(f, 1, 0, [255, 255, 255, 255]);
  setPx(f, 0, 1, [0, 0, 0, 255]);
  setPx(f, 1, 1, [255, 255, 255, 255]);
  const out = premultBoxDownscale(f.data, 2, 2, 1, 1);
  assert.deepEqual([out[0], out[3]], [128, 255]);
});

test("fitTo preserves aspect and never upscales", () => {
  assert.deepEqual(fitTo(1024, 512, 260), { width: 260, height: 130 });
  assert.deepEqual(fitTo(100, 50, 260), { width: 100, height: 50 });
});

test("letterboxCropBox is the UNION across every frame, so all frames crop identically", () => {
  const a = frame(5, 5, [0, 0, 0, 255]);
  const b = frame(5, 5, [0, 0, 0, 255]);
  setPx(a, 1, 1, [200, 200, 200, 255]);
  setPx(b, 3, 3, [200, 200, 200, 255]);
  assert.deepEqual(letterboxCropBox([a, b]), { minX: 1, minY: 1, maxX: 3, maxY: 3 });
  assert.equal(letterboxCropBox([frame(4, 4, [0, 0, 0, 255])]), null, "all-black clip has no box");
});
