import assert from "node:assert/strict";
import { test } from "node:test";
import { judgePngFile, pixelVerdict } from "./pixel-verdict.mjs";
import { encodePng } from "./png-codec.mjs";

// Flat RGBA buffer of n pixels, all set to [r,g,b,a].
function solidRgba(n, [r, g, b, a]) {
  const buf = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = a;
  }
  return buf;
}

test("fails an empty buffer (zero pixels)", () => {
  const v = pixelVerdict(new Uint8Array(0));
  assert.equal(v.ok, false);
  assert.match(v.reason, /near-empty/);
});

test("fails an all-transparent frame", () => {
  const v = pixelVerdict(solidRgba(1000, [0, 0, 0, 0]));
  assert.equal(v.ok, false);
  assert.match(v.reason, /near-empty/);
  assert.equal(v.nonTransparent, 0);
});

test("fails a uniform opaque frame (single color, no variance)", () => {
  const v = pixelVerdict(solidRgba(1000, [10, 10, 10, 255]));
  assert.equal(v.ok, false);
  assert.match(v.reason, /uniform/);
});

test("passes a varied frame", () => {
  const n = 1000;
  const buf = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    buf[i * 4] = (i * 7) % 256;
    buf[i * 4 + 1] = (i * 13) % 256;
    buf[i * 4 + 2] = (i * 29) % 256;
    buf[i * 4 + 3] = 255;
  }
  const v = pixelVerdict(buf);
  assert.equal(v.ok, true);
  assert.equal(v.reason, "ok");
  assert.ok(v.distinctBuckets > 3);
});

test("minNonTransparent threshold is a strict lower bound", () => {
  // Exactly at the threshold -> still near-empty; one above with variance -> checked further.
  const at = pixelVerdict(solidRgba(256, [200, 10, 10, 255]), { minNonTransparent: 256 });
  assert.equal(at.ok, false);
  assert.match(at.reason, /near-empty/);
});

test("a two-tone high-contrast frame passes (variance carries it past the bucket check)", () => {
  const n = 1000;
  const buf = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const bright = i % 2 === 0;
    buf[i * 4] = bright ? 250 : 5;
    buf[i * 4 + 1] = bright ? 250 : 5;
    buf[i * 4 + 2] = bright ? 250 : 5;
    buf[i * 4 + 3] = 255;
  }
  const v = pixelVerdict(buf);
  assert.equal(v.ok, true, `expected ok, got: ${v.reason}`);
});

test("options override the defaults", () => {
  // With a huge variance requirement even a varied frame fails as uniform,
  // provided the bucket count is also constrained.
  const n = 1000;
  const buf = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    buf[i * 4] = i % 2 ? 100 : 110;
    buf[i * 4 + 1] = 100;
    buf[i * 4 + 2] = 100;
    buf[i * 4 + 3] = 255;
  }
  const strict = pixelVerdict(buf, { minVariance: 10000, minBuckets: 300 });
  assert.equal(strict.ok, false);
  assert.match(strict.reason, /uniform/);
});

// --- judgePngFile: the file-level gate MUST fail closed ------------------------

test("judgePngFile passes a real varied PNG", () => {
  const width = 40;
  const height = 40;
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = (i * 7) % 256;
    data[i * 4 + 1] = (i * 13) % 256;
    data[i * 4 + 2] = (i * 29) % 256;
    data[i * 4 + 3] = 255;
  }
  const png = encodePng({ width, height, data });
  const v = judgePngFile("fake.png", { readFn: () => png });
  assert.equal(v.ok, true, v.reason);
});

test("judgePngFile fails a blank PNG (the gate actually gates)", () => {
  const width = 40;
  const height = 40;
  const data = Buffer.alloc(width * height * 4); // all transparent black
  const png = encodePng({ width, height, data });
  const v = judgePngFile("fake.png", { readFn: () => png });
  assert.equal(v.ok, false);
  assert.match(v.reason, /near-empty/);
});

test("judgePngFile FAILS CLOSED on an unreadable file (no silent pass)", () => {
  const v = judgePngFile("missing.png", {
    readFn: () => {
      throw new Error("ENOENT: no such file");
    },
  });
  assert.equal(v.ok, false);
  assert.equal(v.undecodable, true);
  assert.match(v.reason, /fail closed/);
});

test("judgePngFile FAILS CLOSED on an undecodable buffer (no silent pass)", () => {
  const v = judgePngFile("garbage.png", { readFn: () => Buffer.from("definitely not a png") });
  assert.equal(v.ok, false);
  assert.equal(v.undecodable, true);
  assert.match(v.reason, /bad signature/);
});
