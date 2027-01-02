import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { enlargeNearest, fitBoxFilter, main, parseBox, zoom } from "./jen-zoom.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "jen-zoom.mjs");

// 128x128 RGBA, 16x16 blocks: block (bx,by) is solid (bx*16, by*16, 128, 255) — a known pattern
// whose block averages are exact, so a downscale to 64 (8px per block) must reproduce them.
function synthetic() {
  const width = 128;
  const height = 128;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x >> 4) * 16;
      data[i + 1] = (y >> 4) * 16;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  return { width, height, data };
}
const px = (f, x, y) =>
  Array.from(f.data.subarray((y * f.width + x) * 4, (y * f.width + x) * 4 + 4));

test("fitBoxFilter: 128x128 -> fit 64 is 64x64 with the pattern's block averages", () => {
  const out = fitBoxFilter(synthetic(), 64);
  assert.equal(out.width, 64);
  assert.equal(out.height, 64);
  assert.deepEqual(px(out, 0, 0), [0, 0, 128, 255]);
  assert.deepEqual(px(out, 63, 63), [112, 112, 128, 255]);
  assert.deepEqual(px(out, 8 * 3 + 2, 8 * 5 + 7), [48, 80, 128, 255]);
});

test("fitBoxFilter: a non-square frame keeps its aspect (longer side = fit) and averages fractions", () => {
  // 4x2 image, left half white, right half black -> fit 2 gives 2x1: [white, black]
  const data = new Uint8ClampedArray([
    255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255,
  ]);
  const out = fitBoxFilter({ width: 4, height: 2, data }, 2);
  assert.equal(out.width, 2);
  assert.equal(out.height, 1);
  assert.deepEqual(px(out, 0, 0), [255, 255, 255, 255]);
  assert.deepEqual(px(out, 1, 0), [0, 0, 0, 255]);
  // 3x1 -> fit 2: the middle source pixel is split between the two outputs (area-weighted).
  const d3 = new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255]);
  const o3 = fitBoxFilter({ width: 3, height: 1, data: d3 }, 2);
  assert.deepEqual(px(o3, 0, 0), [33, 33, 33, 255]); // (0*1 + 100*0.5)/1.5
  assert.deepEqual(px(o3, 1, 0), [167, 167, 167, 255]); // (100*0.5 + 200*1)/1.5
});

test("enlargeNearest: box 0,0,8,8 scale 3 is 24x24 of exact source pixels", () => {
  const out = zoom(synthetic(), { box: { x: 0, y: 0, w: 8, h: 8 }, scale: 3 });
  assert.equal(out.width, 24);
  assert.equal(out.height, 24);
  for (let y = 0; y < 24; y++)
    for (let x = 0; x < 24; x++) assert.deepEqual(px(out, x, y), [0, 0, 128, 255]);
  const e = enlargeNearest(zoom(synthetic(), { box: { x: 16, y: 32, w: 2, h: 1 } }), 2);
  assert.equal(e.width, 4);
  assert.deepEqual(px(e, 0, 0), [16, 32, 128, 255]);
  assert.deepEqual(px(e, 3, 0), [16, 32, 128, 255]);
});

test("zoom: a box outside the image throws with the image size", () => {
  assert.throws(
    () => zoom(synthetic(), { box: { x: 120, y: 0, w: 16, h: 16 }, scale: 2 }),
    /outside the 128x128 image/,
  );
  assert.throws(() => parseBox("1,2,3"), /x,y,w,h/);
  assert.deepEqual(parseBox("1,2,3,4"), { x: 1, y: 2, w: 3, h: 4 });
});

test("CLI: --fit writes <root>/.playdreams/var/jen/zoom/<in>.fit64.png and prints its absolute path last", () => {
  const dir = makeTempDir("jen-zoom-");
  const zoomDir = join(dir, ".playdreams", "var", "jen", "zoom");
  const src = join(dir, "frame.png");
  writeFileSync(src, encodePng(synthetic()));
  const res = spawnSync(process.execPath, [CLI, "--in", src, "--fit", "64", "--root", dir], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(res.status, 0, res.stderr);
  const last = res.stdout.trim().split(/\r?\n/).pop();
  assert.equal(last, join(zoomDir, "frame.fit64.png"));
  const out = decodePng(readFileSync(last));
  assert.equal(out.width, 64);

  const crop = spawnSync(
    process.execPath,
    [CLI, "--in", src, "--box", "0,0,8,8", "--scale", "3", "--out", join(dir, "z.png")],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(crop.status, 0, crop.stderr);
  assert.equal(crop.stdout.trim().split(/\r?\n/).pop(), join(dir, "z.png"));
  assert.equal(decodePng(readFileSync(join(dir, "z.png"))).width, 24);

  const bad = spawnSync(
    process.execPath,
    [CLI, "--in", src, "--box", "120,0,16,16", "--scale", "2", "--root", dir],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /128x128/);
  assert.ok(!existsSync(join(zoomDir, "frame.x120y0w16h16s2.png")), "no output on a bad box");
});

test("scale 1 is allowed: box + --scale 1 gives a same-size crop of exact pixels", () => {
  const out = zoom(synthetic(), { box: { x: 16, y: 32, w: 5, h: 3 }, scale: 1 });
  assert.equal(out.width, 5);
  assert.equal(out.height, 3);
  assert.deepEqual(px(out, 0, 0), [16, 32, 128, 255]);
  const dir = makeTempDir("jen-zoom-s1-");
  const src = join(dir, "frame.png");
  writeFileSync(src, encodePng(synthetic()));
  const outPath = join(dir, "s1.png");
  const r = main(["--in", src, "--box", "16,32,5,3", "--scale", "1", "--out", outPath]);
  assert.equal(r.verdict.status, "pass", r.verdict.reason);
  const img = decodePng(readFileSync(outPath));
  assert.equal(img.width, 5);
  assert.equal(img.height, 3);
});

test("JPEG bytes in a .png file give a clear conversion error, not a bad-signature one", () => {
  const dir = makeTempDir("jen-zoom-jpg-");
  const src = join(dir, "shot.png");
  writeFileSync(src, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
  const r = main(["--in", src, "--fit", "64", "--root", dir]);
  assert.equal(r.verdict.status, "fail");
  assert.equal(r.outPath, null);
  assert.match(r.verdict.reason, /JPEG/);
  assert.match(r.verdict.reason, /convert/i);
  assert.match(r.verdict.reason, /PNG/);
  assert.doesNotMatch(r.verdict.reason, /signature/i);
});

test("default output lands under <root>/.playdreams/var/jen/zoom, not beside the source", () => {
  const root = makeTempDir("jen-zoom-root-");
  const srcDir = makeTempDir("jen-zoom-src-");
  const zoomDir = join(root, ".playdreams", "var", "jen", "zoom");
  const src = join(srcDir, "frame.png");
  writeFileSync(src, encodePng(synthetic()));
  const r = main(["--in", src, "--fit", "64", "--root", root]);
  assert.equal(r.verdict.status, "pass", r.verdict.reason);
  assert.equal(r.outPath, join(zoomDir, "frame.fit64.png"));
  assert.ok(existsSync(r.outPath));
  assert.ok(!existsSync(join(srcDir, "frame.fit64.png")), "nothing written beside the source");
  const c = main(["--in", src, "--box", "0,0,8,8", "--scale", "2", "--root", root]);
  assert.equal(c.outPath, join(zoomDir, "frame.x0y0w8h8s2.png"));
});
