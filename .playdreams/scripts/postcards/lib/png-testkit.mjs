// Synthetic frames for fixture tests (no browser, no image library).
import zlib from "node:zlib";

const lcg = (seed) => {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
};

/** A plausible landscape: sky gradient, textured mid band, noisy ground. RGBA8, top-left origin. */
export function landscape(w, h, seed = 1) {
  const r = lcg(seed);
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let c;
      if (y < h * 0.35)
        c = [120 + y * 0.2 + r() * 14, 160 + r() * 14, 200 + r() * 14]; // sky, gentle noise
      else if (y < h * 0.55)
        c = [50 + r() * 60, 80 + r() * 60, 40 + r() * 30]; // forest band
      else c = [70 + r() * 70, 90 + r() * 60, 50 + r() * 40]; // ground
      px.set([...c, 255], i);
    }
  return px;
}

/** Paint a bright pixel-scale stipple (checker of white dots on light grey) into a box. */
export function addStipple(px, w, [x0, y0, x1, y1]) {
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      const v = (x + y) % 2 === 0 ? 250 : 205;
      px[i] = px[i + 1] = px[i + 2] = v;
    }
  return px;
}

/** Paint a smooth bright disk (a sun): bright but no pixel-scale peaks. */
export function addSun(px, w, cx, cy, rad) {
  for (let y = cy - rad; y < cy + rad; y++)
    for (let x = cx - rad; x < cx + rad; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > rad * rad) continue;
      const i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = 245;
    }
  return px;
}

/** Fill a box with one flat colour (bare ground). */
export function addFlat(px, w, [x0, y0, x1, y1], c = [128, 120, 100]) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set([...c, 255], (y * w + x) * 4);
  return px;
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

/** Minimal RGBA PNG encoder. */
export function encodePng(px, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++)
    Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decode PNGs written by encodePng (RGBA8, filter 0 only). */
export function decodeOwnPng(buf) {
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const idat = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("ascii", o + 4, o + 8);
    if (type === "IDAT") idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    if (raw[y * (w * 4 + 1)] !== 0) throw new Error("only filter 0 supported");
    px.set(raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1)), y * w * 4);
  }
  return { px, w, h };
}
