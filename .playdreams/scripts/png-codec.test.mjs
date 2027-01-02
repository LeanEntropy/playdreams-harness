import assert from "node:assert/strict";
import { test } from "node:test";
import zlib from "node:zlib";
import { decodePng, encodePng, readPngHeader } from "./png-codec.mjs";
import { pngInfo } from "./store-spec.mjs";

// Build a gradient RGBA frame: every pixel distinct, alpha ramps too.
function gradient(width, height) {
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 37) & 0xff;
      data[i + 1] = (y * 53) & 0xff;
      data[i + 2] = (x + y) & 0xff;
      data[i + 3] = 255 - ((x * y) & 0x7f);
    }
  return data;
}

test("encode -> decode round-trips RGBA exactly", () => {
  const width = 13;
  const height = 7; // deliberately non-power-of-two
  const data = gradient(width, height);
  const png = encodePng({ width, height, data });
  const out = decodePng(png);
  assert.equal(out.width, width);
  assert.equal(out.height, height);
  assert.deepEqual(Buffer.from(out.data), data);
});

// Hand-build a PNG using every filter type (0..4) on successive rows, so the
// unfilter paths are each exercised. 5 rows x 4 px, RGBA.
test("decode reverses all five scanline filters", () => {
  const width = 4;
  const height = 5;
  const bpp = 4;
  const stride = width * bpp;
  const expected = gradient(width, height);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = y; // row y uses filter type y
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const cur = expected[y * stride + x];
      const left = x >= bpp ? expected[y * stride + x - bpp] : 0;
      const up = y > 0 ? expected[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? expected[(y - 1) * stride + x - bpp] : 0;
      let v = cur;
      if (filter === 1) v = cur - left;
      else if (filter === 2) v = cur - up;
      else if (filter === 3) v = cur - ((left + up) >> 1);
      else if (filter === 4) v = cur - paeth(left, up, upLeft);
      raw[y * (stride + 1) + 1 + x] = v & 0xff;
    }
  }
  // Assemble a minimal PNG by hand (reuse encodePng's container via a trick is
  // not possible — it always writes filter 0 — so splice our IDAT into its output).
  const template = encodePng({ width, height, data: expected });
  const sig = template.subarray(0, 8);
  const ihdrChunk = template.subarray(8, 8 + 12 + 13);
  const idatData = zlib.deflateSync(raw);
  const idat = Buffer.alloc(12 + idatData.length);
  idat.writeUInt32BE(idatData.length, 0);
  idat.write("IDAT", 4, "latin1");
  idatData.copy(idat, 8);
  // CRC is not verified by decodePng; leave it zero.
  const iend = template.subarray(template.length - 12);
  const png = Buffer.concat([sig, ihdrChunk, idat, iend]);
  const out = decodePng(png);
  assert.deepEqual(Buffer.from(out.data), expected);
});

test("decode expands RGB (no alpha) to opaque RGBA", () => {
  // Build an RGB (color type 2) PNG by hand: 2x2.
  const width = 2;
  const height = 2;
  const rgb = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const template = encodePng({ width, height, data: Buffer.alloc(width * height * 4) });
  const ihdr = Buffer.from(template.subarray(8, 8 + 12 + 13));
  ihdr[8 + 9] = 2; // colorType byte inside the IHDR chunk (offset 8 data start + 9)
  const idatData = zlib.deflateSync(raw);
  const idat = Buffer.alloc(12 + idatData.length);
  idat.writeUInt32BE(idatData.length, 0);
  idat.write("IDAT", 4, "latin1");
  idatData.copy(idat, 8);
  const iend = template.subarray(template.length - 12);
  const png = Buffer.concat([template.subarray(0, 8), ihdr, idat, iend]);
  const out = decodePng(png);
  assert.equal(out.data[3], 255);
  assert.deepEqual([...Buffer.from(out.data).subarray(0, 4)], [10, 20, 30, 255]);
  assert.deepEqual([...Buffer.from(out.data).subarray(12, 16)], [100, 110, 120, 255]);
});

test("decode throws clearly on garbage, truncation, and unsupported formats", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /bad signature/);
  const good = encodePng({ width: 4, height: 4, data: gradient(4, 4) });
  assert.throws(() => decodePng(good.subarray(0, 40)), /png:/);
  const sixteenBit = Buffer.from(good);
  sixteenBit[8 + 8 + 8] = 16; // IHDR bitDepth byte
  assert.throws(() => decodePng(sixteenBit), /bit depth/);
  const interlaced = Buffer.from(good);
  interlaced[8 + 8 + 12] = 1; // IHDR interlace byte
  assert.throws(() => decodePng(interlaced), /interlaced/);
});

test("encode validates its input shape", () => {
  assert.throws(() => encodePng({ width: 2, height: 2, data: Buffer.alloc(3) }), /data length/);
  assert.throws(() => encodePng({ width: 0, height: 2, data: Buffer.alloc(0) }), /dimensions/);
});

// --- colorType 2 (opaque RGB, no alpha) — the no-alpha output Play requires ---

test("encode colorType 2 writes RGB (no alpha): pngInfo.alpha is false; RGB round-trips", () => {
  const width = 5;
  const height = 3; // non-square, non-power-of-two
  const rgba = gradient(width, height); // input alpha ramps — it must be DROPPED
  const png = encodePng({ width, height, data: rgba, colorType: 2 });
  // pngInfo is the EXACT predicate `validate` applies to a Play feature graphic/screenshot.
  const info = pngInfo(png);
  assert.equal(info.colorType, 2, "IHDR colorType byte is 2 (RGB)");
  assert.equal(info.alpha, false, "no alpha channel — Play's no-alpha slots accept it");
  assert.equal(info.width, width);
  assert.equal(info.height, height);
  // The RGB channels survive; decode forces alpha opaque (255).
  const out = decodePng(png);
  for (let i = 0; i < width * height; i++) {
    assert.equal(out.data[i * 4], rgba[i * 4], `R@${i}`);
    assert.equal(out.data[i * 4 + 1], rgba[i * 4 + 1], `G@${i}`);
    assert.equal(out.data[i * 4 + 2], rgba[i * 4 + 2], `B@${i}`);
    assert.equal(out.data[i * 4 + 3], 255, `A@${i} forced opaque on decode`);
  }
});

test("encode colorType 6 (default) still round-trips RGBA exactly; pngInfo.alpha is true", () => {
  const width = 4;
  const height = 4;
  const rgba = gradient(width, height);
  const png = encodePng({ width, height, data: rgba }); // default colorType 6, unchanged
  assert.equal(pngInfo(png).alpha, true);
  assert.deepEqual(Buffer.from(decodePng(png).data), rgba);
});

test("encode rejects any colorType other than 2 or 6", () => {
  const d = Buffer.alloc(2 * 2 * 4);
  assert.throws(() => encodePng({ width: 2, height: 2, data: d, colorType: 0 }), /color type/);
  assert.throws(() => encodePng({ width: 2, height: 2, data: d, colorType: 4 }), /color type/);
});

test("a chunk placed before IHDR is refused, never searched past", () => {
  // decodePng used to locate IHDR anywhere in the chunk list, which put it out of step with the
  // cheap fixed-offset header pre-check that guards it against decompression bombs.
  const png = encodePng({ width: 2, height: 2, data: Buffer.alloc(2 * 2 * 4, 5) });
  const decoy = Buffer.alloc(13);
  decoy.writeUInt32BE(1, 0);
  decoy.write("tEXt", 4, "latin1");
  const withDecoy = Buffer.concat([png.subarray(0, 8), decoy, png.subarray(8)]);
  assert.throws(() => decodePng(withDecoy), /IHDR must be the first chunk/);
  assert.equal(decodePng(png).width, 2, "an ordinary PNG still decodes");
});

test("an IDAT that inflates past its declared image is refused without allocating it", () => {
  // IDAT is independent of IHDR: a 1x1 header passes every dimension cap a caller can apply, so
  // only a bound on the inflate itself can stop the bomb behind it.
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const raw = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const bombIdat = zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024, 0), { level: 9 });
  const bomb = Buffer.concat([
    sig,
    raw("IHDR", ihdr),
    raw("IDAT", bombIdat),
    raw("IEND", Buffer.alloc(0)),
  ]);
  assert.ok(bomb.length < 1024 * 1024, "small on the wire, enormous decoded");
  assert.throws(() => decodePng(bomb), /does not match the declared 1x1 image/);
  // The exact-size case must still work: the bound is the declared image, not a magic number.
  const ok = Buffer.concat([
    sig,
    raw("IHDR", ihdr),
    raw("IDAT", zlib.deflateSync(Buffer.alloc(5, 0))),
    raw("IEND", Buffer.alloc(0)),
  ]);
  assert.equal(decodePng(ok).width, 1);
});

test("an oversized DECLARED header is refused before the inflate is ever run", () => {
  // The bound on the inflate is derived from the declared dimensions, so an enormous declaration
  // buys the bomb back unless the declaration itself has a ceiling. Clamping to
  // buffer.constants.MAX_LENGTH did NOT provide one: Node 22 raised it to 2^53-1, so the clamp
  // was inert and 65535x65535 ran a 1.6GB inflate to completion in 6411ms.
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const raw = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    return out;
  };
  const header = (w, h) => {
    const d = Buffer.alloc(13);
    d.writeUInt32BE(w, 0);
    d.writeUInt32BE(h, 4);
    d[8] = 8;
    d[9] = 6;
    return raw("IHDR", d);
  };
  // 64MB of zeros deflates small; a real bomb is 1.6GB, but the assertion is that the inflate is
  // never reached, so the payload only has to be big enough that running it would be visible.
  const idat = raw("IDAT", zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024, 0), { level: 9 }));
  const end = raw("IEND", Buffer.alloc(0));
  for (const [w, h] of [
    [65535, 65535],
    [4294967295, 4294967295],
    [20000, 20000],
  ]) {
    const t0 = process.hrtime.bigint();
    assert.throws(
      () => decodePng(Buffer.concat([sig, header(w, h), idat, end])),
      /over the \d+-byte decode ceiling/,
      `${w}x${h} must be refused on its declared size`,
    );
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 500, `${w}x${h} took ${ms.toFixed(0)}ms — the inflate was run`);
  }
});

test("a large-but-legitimate image still decodes under the ceiling", () => {
  // 4096x4096 RGBA is the sprite-studio store's own maximum and ~67MB of raw stream: comfortably
  // under the ceiling, and it must not be collateral damage from refusing the bomb.
  const big = encodePng({ width: 4096, height: 4096, data: Buffer.alloc(4096 * 4096 * 4, 120) });
  const out = decodePng(big);
  assert.equal(out.width, 4096);
  assert.equal(out.height, 4096);
  assert.equal(out.data.length, 4096 * 4096 * 4);
});

test("readPngHeader reads IHDR without inflating; refuses a non-PNG or IHDR not first", () => {
  const png = encodePng({ width: 5, height: 3, data: Buffer.alloc(60) });
  // a truncated body still yields its header: nothing past IHDR is read
  assert.deepEqual(readPngHeader(png.subarray(0, 33)), {
    width: 5,
    height: 3,
    bitDepth: 8,
    colorType: 6,
    interlace: 0,
  });
  const interlaced = Buffer.from(png);
  interlaced[28] = 1;
  assert.equal(readPngHeader(interlaced).interlace, 1, "reported, for the caller to refuse");
  assert.throws(
    () => readPngHeader(Buffer.from("not a png, at least 33 bytes long....")),
    /signature/,
  );
  const decoy = Buffer.from(png);
  decoy.write("tEXt", 12, "latin1");
  assert.throws(() => readPngHeader(decoy), /IHDR is not the first chunk/);
});
