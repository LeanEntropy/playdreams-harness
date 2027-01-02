import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { CLASSES, components, main, mask, parseArgs, profiles } from "./clip2-measure.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function frame(w, h, paint) {
  const px = Buffer.alloc(w * h * 3, 20);
  paint((x, y, r, g, b) => {
    const p = (y * w + x) * 3;
    px[p] = r;
    px[p + 1] = g;
    px[p + 2] = b;
  });
  return px;
}

test("parseArgs validates flags and class names", () => {
  assert.throws(() => parseArgs([]), /--raw is required/);
  assert.throws(() => parseArgs(["--raw", "a", "--class", "nope"]), /unknown class/);
  assert.throws(() => parseArgs(["--raw", "a", "--zzz", "b"]), /unknown flag/);
  assert.throws(() => parseArgs(["--raw", "a", "--w"]), /needs a value/);
  const a = parseArgs(["--raw", "f.rgb", "--class", "badgeRed", "--minArea", "9"]);
  assert.equal(a.class, "badgeRed");
  assert.equal(a.minArea, 9);
});

test("colour classes separate white tiles, orange discs and red badges", () => {
  assert.ok(CLASSES.tileWhite(245, 243, 232));
  assert.ok(!CLASSES.tileWhite(200, 243, 232));
  assert.ok(CLASSES.discOrange(200, 120, 60));
  assert.ok(!CLASSES.discOrange(200, 200, 200));
  assert.ok(CLASSES.badgeRed(210, 50, 45));
  assert.ok(!CLASSES.badgeRed(210, 190, 45));
  assert.ok(CLASSES.buttonMint(90, 220, 140));
  assert.ok(!CLASSES.nonBackdrop(20, 45, 30));
});

test("mask marks only matching pixels", () => {
  const px = frame(2, 1, (set) => set(0, 0, 255, 255, 255));
  const m = mask(px, 2, 1, CLASSES.tileWhite);
  assert.deepEqual(Array.from(m), [1, 0]);
});

test("components finds separate blobs and honours minArea", () => {
  const w = 10;
  const h = 5;
  const px = frame(w, h, (set) => {
    for (let y = 0; y < 2; y += 1) for (let x = 0; x < 2; x += 1) set(x, y, 255, 255, 255);
    set(8, 4, 255, 255, 255); // single pixel, should be dropped
  });
  const m = mask(px, w, h, CLASSES.tileWhite);
  const boxes = components(m, w, h, 4);
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes[0], { x: 0, y: 0, w: 2, h: 2, area: 4 });
  assert.equal(components(m, w, h, 1).length, 2);
});

test("profiles counts mask pixels per row and column", () => {
  const w = 4;
  const h = 3;
  const px = frame(w, h, (set) => {
    set(1, 1, 255, 255, 255);
    set(2, 1, 255, 255, 255);
  });
  const m = mask(px, w, h, CLASSES.tileWhite);
  const p = profiles(m, w, h);
  assert.deepEqual(p.rows, [0, 2, 0]);
  assert.deepEqual(p.cols, [0, 1, 1, 0]);
});

test("main reads a raw frame and rejects a size mismatch", () => {
  const dir = makeTempDir("clip2measure-");
  const raw = join(dir, "f.rgb");
  writeFileSync(
    raw,
    frame(4, 4, (set) => {
      for (let y = 0; y < 3; y += 1) for (let x = 0; x < 3; x += 1) set(x, y, 250, 250, 240);
    }),
  );
  const r = main(["--raw", raw, "--w", "4", "--h", "4", "--minArea", "4"]);
  assert.equal(r.boxCount, 1);
  assert.deepEqual(r.boxes[0], { x: 0, y: 0, w: 3, h: 3, area: 9 });
  assert.throws(() => main(["--raw", raw, "--w", "8", "--h", "4"]), /expected/);
});
