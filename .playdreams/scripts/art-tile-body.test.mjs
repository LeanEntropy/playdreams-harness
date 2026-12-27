import assert from "node:assert/strict";
import test from "node:test";
import { CREAM, DEFAULTS, drawBody, EDGE, parseSize } from "./art-tile-body.mjs";

const W = 113,
  H = 137;
const at = (img, x, y) => {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]];
};

test("the cream face fills the cell the way the reference's does", () => {
  const img = drawBody(W, H);
  let x0 = W,
    x1 = -1,
    y0 = H,
    y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [r, g, , a] = at(img, x, y);
      if (a < 128 || r < 200 || g < 200) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  // The reference measures 111x136 of a 113x137.4 cell: 0.982 x 0.990. The shipped body was
  // 106x121 of 112x136 — 0.946 x 0.890 — which is the 15px vertical gap the director saw.
  assert.ok((x1 - x0 + 1) / W > 0.93, `cream width ${x1 - x0 + 1} of ${W}`);
  assert.ok((y1 - y0 + 1) / H > 0.93, `cream height ${y1 - y0 + 1} of ${H}`);
});

test("the top and left edges are lit: cream runs straight to them", () => {
  const img = drawBody(W, H);
  // Well inside the corner radius on each lit side.
  assert.deepEqual(at(img, 30, 0).slice(0, 3), CREAM);
  assert.deepEqual(at(img, 0, 40).slice(0, 3), CREAM);
});

test("the bottom and right carry the green side", () => {
  const img = drawBody(W, H);
  assert.deepEqual(at(img, 40, H - 1).slice(0, 3), EDGE);
  assert.deepEqual(at(img, W - 1, 40).slice(0, 3), EDGE);
});

test("the ramp sits between the face and the edge, and darkens toward it", () => {
  const img = drawBody(W, H);
  const near = at(img, 40, H - 1 - DEFAULTS.edge);
  const far = at(img, 40, H - 1 - DEFAULTS.edge - DEFAULTS.ramp + 1);
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  assert.ok(
    lum(near) < lum(far),
    `the ramp must darken toward the edge: ${lum(near)} vs ${lum(far)}`,
  );
  assert.ok(lum(far) < lum(CREAM), "and the ramp must be darker than the face");
});

test("the corners are rounded — the extreme corner pixel is not fully opaque", () => {
  const img = drawBody(W, H);
  assert.ok(at(img, 0, 0)[3] < 255, `corner alpha ${at(img, 0, 0)[3]}`);
  assert.equal(at(img, Math.floor(W / 2), Math.floor(H / 2))[3], 255, "the interior is solid");
});

test("a zero-radius body has square, fully opaque corners", () => {
  const img = drawBody(W, H, { radius: 0 });
  assert.equal(at(img, 0, 0)[3], 255);
});

test("parseSize accepts WxH and refuses the rest", () => {
  assert.deepEqual(parseSize("113x137"), [113, 137]);
  assert.throws(() => parseSize("113"), /wants WxH/);
  assert.throws(() => parseSize("113x"), /wants WxH/);
  assert.throws(() => parseSize("4x4"), /too small/);
});

test("--rgb draws the same shape in another colour, so a flat disc needs no second script", () => {
  const RED = [186, 55, 42];
  const img = drawBody(30, 30, { radius: 15, ramp: 0, edge: 0, rgb: RED });
  // Centre is the fill; the extreme corner is outside a circle of radius 15 in a 30x30 box.
  assert.deepEqual(at(img, 15, 15).slice(0, 3), RED);
  assert.equal(at(img, 0, 0)[3], 0, "a full-radius circle leaves its corners empty");
  assert.equal(at(img, 15, 0)[3], 255, "and reaches the edge at the midpoint");
});

test("the fill defaults to cream when --rgb is not given", () => {
  const img = drawBody(30, 30, { radius: 15, ramp: 0, edge: 0 });
  assert.deepEqual(at(img, 15, 15).slice(0, 3), CREAM);
});
