import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  cutBand,
  DEFAULT_EDGE,
  edgeFromPlate,
  featherEdges,
  parseArgs,
  parseRect,
  parseSize,
  run,
} from "./art-plate-cut.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

/** A plate-shaped test image: vertical gradient, darker at the edges, plus a little grain. */
function plate(w = 120, h = 140) {
  const data = new Uint8Array(w * h * 4);
  let s = 5;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const n = ((s >>> 16) % 100) / 100 - 0.5;
      const vig = 1 - 0.35 * Math.abs(x / (w - 1) - 0.5) * 2;
      const base = (70 - (30 * y) / h) * vig;
      const o = (y * w + x) * 4;
      data[o] = Math.round(base * 0.5 + n);
      data[o + 1] = Math.round(base + n);
      data[o + 2] = Math.round(base * 0.6 + n);
      data[o + 3] = 255;
    }
  return { width: w, height: h, data };
}

const lum = (p, x, y) => {
  const o = (y * p.width + x) * 4;
  return 0.299 * p.data[o] + 0.587 * p.data[o + 1] + 0.114 * p.data[o + 2];
};
const alpha = (p, x, y) => p.data[(y * p.width + x) * 4 + 3];

test("A CUT IS THE SOURCE'S OWN PIXELS — no resample, no fill", () => {
  const src = plate(60, 80);
  const band = { x: 5, y: 10, w: 20, h: 30 };
  const out = cutBand(src, band);
  assert.equal(out.width, 20);
  assert.equal(out.height, 30);
  for (let y = 0; y < 30; y += 7)
    for (let x = 0; x < 20; x += 5) {
      const s = ((band.y + y) * src.width + band.x + x) * 4,
        d = (y * 20 + x) * 4;
      assert.equal(out.data[d], src.data[s]);
      assert.equal(out.data[d + 1], src.data[s + 1]);
      assert.equal(out.data[d + 2], src.data[s + 2]);
    }
});

test("A BAND THAT DOES NOT FIT IS REFUSED rather than clamped into a wrong crop", () => {
  const src = plate(40, 40);
  assert.throws(() => cutBand(src, { x: 30, y: 0, w: 20, h: 10 }), /does not fit/);
  assert.throws(() => cutBand(src, { x: 0, y: 35, w: 10, h: 20 }), /does not fit/);
  assert.throws(() => cutBand(src, { x: -1, y: 0, w: 10, h: 10 }), /does not fit/);
});

test("parseRect AND parseSize REFUSE ANYTHING ELSE", () => {
  assert.deepEqual(parseRect("0,262,576,676"), { x: 0, y: 262, w: 576, h: 676 });
  assert.throws(() => parseRect("0,262,576"), /wants x,y,w,h/);
  assert.throws(() => parseRect("0,0,0,10"), /zero area/);
  assert.deepEqual(parseSize("84x160"), { w: 84, h: 160 });
  assert.throws(() => parseSize("84,160"), /wants WxH/);
});

test("THE EDGE BAND FEATHERS TO NOTHING ON ALL FOUR SIDES", () => {
  // The engine draws ONE texture at BOTH bottom corners, unflipped. A feather that runs one way is
  // opaque against the screen on the other side — that is the 29.7 seam this shape exists to avoid.
  const e = edgeFromPlate(plate(), DEFAULT_EDGE);
  assert.equal(e.width, DEFAULT_EDGE.w);
  assert.equal(e.height, DEFAULT_EDGE.h);
  const mid = { x: (e.width / 2) | 0, y: (e.height / 2) | 0 };
  assert.equal(alpha(e, 0, mid.y), 0, "left edge must be transparent");
  assert.equal(alpha(e, e.width - 1, mid.y), 0, "right edge must be transparent");
  assert.equal(alpha(e, mid.x, 0), 0, "top edge must be transparent");
  assert.equal(alpha(e, mid.x, e.height - 1), 0, "bottom edge must be transparent");
  assert.ok(alpha(e, mid.x, mid.y) > 200, "the middle carries the field");
});

test("THE EDGE BAND TAKES ITS LEVEL FROM THE PLATE'S BOTTOM-CENTRE, not its corner", () => {
  // A plate narrower than the viewport has its own left/right edges cropped by KEEP_ASPECT_COVERED,
  // so what renders along the bottom of the screen is the plate's MIDDLE. Sampling the corner put
  // the band 9.7 luma off its surround on screen.
  const p = plate();
  const e = edgeFromPlate(p, DEFAULT_EDGE);
  const centreBottom = lum(p, (p.width / 2) | 0, p.height - 3);
  const cornerBottom = lum(p, 1, p.height - 3);
  const bandMid = lum(e, (e.width / 2) | 0, (e.height / 2) | 0);
  assert.ok(
    Math.abs(bandMid - centreBottom) < Math.abs(bandMid - cornerBottom),
    `band ${bandMid.toFixed(1)} should track the plate's centre ${centreBottom.toFixed(1)}, not its corner ${cornerBottom.toFixed(1)}`,
  );
});

test("THE EDGE BAND IS NOT FLAT — the wired gate refuses a single-colour texture", () => {
  const e = edgeFromPlate(plate(), DEFAULT_EDGE);
  const seen = new Set();
  for (let i = 0; i < e.width * e.height; i++)
    seen.add(`${e.data[i * 4]},${e.data[i * 4 + 1]},${e.data[i * 4 + 2]},${e.data[i * 4 + 3]}`);
  assert.ok(seen.size > 8, `only ${seen.size} distinct colours; the placeholder gate's limit is 8`);
});

test("A PLATE TOO SMALL TO SAMPLE IS REFUSED", () => {
  assert.throws(
    () => edgeFromPlate({ width: 4, height: 4, data: new Uint8Array(64) }),
    /too small/,
  );
});

test("THE CLI DOES ONE THING PER RUN and writes what it says", () => {
  const dir = makeTempDir("plate-cut-");
  const src = join(dir, "src.png"),
    out = join(dir, "out.png");
  writeFileSync(src, encodePng(plate(200, 300)));
  const r = run(["--frame", src, "--band", "10,20,100,120", "--out", out], () => {});
  assert.deepEqual([r.width, r.height], [100, 120]);
  assert.deepEqual(
    [decodePng(readFileSync(out)).width, decodePng(readFileSync(out)).height],
    [100, 120],
  );

  const edge = join(dir, "edge.png");
  const e = run(["--edge-from", out, "--size", "84x160", "--out", edge], () => {});
  assert.deepEqual([e.width, e.height], [84, 160]);

  assert.throws(() => parseArgs(["--out", "x"]), /either --frame with --band, or --edge-from/);
  assert.throws(() => parseArgs(["--frame", "f", "--out", "x"]), /--frame and --band go together/);
  assert.throws(
    () => parseArgs(["--frame", "f", "--band", "0,0,1,1", "--edge-from", "p", "--out", "x"]),
    /either --frame/,
  );
  assert.throws(() => parseArgs(["--frame", "f", "--band", "0,0,1,1"]), /--out is required/);
});

test("FEATHERING RAMPS THE OUTER MARGIN TO NOTHING, so a glowing element has no cut edge", () => {
  const w = 40,
    h = 40,
    data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([80, 120, 90, 255], i * 4);
  const img = featherEdges({ width: w, height: h, data }, 8);
  assert.equal(alpha(img, 0, 20), 0, "the outermost column is transparent");
  assert.equal(alpha(img, 20, 0), 0, "and the outermost row");
  assert.ok(alpha(img, 4, 20) > 0 && alpha(img, 4, 20) < 255, "the ramp is gradual, not a step");
  assert.equal(alpha(img, 20, 20), 255, "the interior is untouched");
  assert.equal(alpha(img, 8, 20), 255, "and the ramp ends exactly at the stated width");
});

test("FEATHERING ZERO IS A NO-OP rather than an error", () => {
  const data = new Uint8Array(16 * 4).fill(255);
  const img = featherEdges({ width: 4, height: 4, data }, 0);
  assert.equal(alpha(img, 0, 0), 255);
});
