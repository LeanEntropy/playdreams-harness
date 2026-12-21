// Zero-dependency PNG codec (node:zlib only). Exists so the blank-frame gate
// (pixel-verdict.mjs, via run-capture.mjs / run-web-capture.mjs) ALWAYS runs —
// the previous optional pngjs dependency made the runtime gate fail open when
// the module wasn't installed. Scope is deliberately narrow: 8-bit,
// non-interlaced gray / gray+alpha / RGB / RGBA — exactly what Godot and
// Playwright screenshots produce. Anything else throws a clear error and the
// caller fails CLOSED (a runtime gate must never silently pass).
// decodePng(buf)  -> { width, height, data }  (data = flat RGBA, stride 4 — pngjs-shaped)
// encodePng(spec) -> Buffer                    ({ width, height, data: flat RGBA })
import zlib from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }; // colorType -> samples/px (8-bit)

// The largest raw pixel stream this decoder will ever produce, and therefore the largest inflate
// it will ever run. It is a REAL ceiling, deliberately not buffer.constants.MAX_LENGTH: Node 22
// raised that to 2^53-1, so clamping to it constrained nothing and an oversized DECLARED header
// bought the whole decompression bomb back (65535x65535 ran a 1.6GB inflate to completion in
// 6411ms). 512MiB is ~134M RGBA pixels (about 11585x11585) — two orders of magnitude above any
// Godot or Playwright capture this codec exists to read, and 8x above the 4096x4096 cap the
// sprite-studio store applies. Anything larger would fail in unfilter's allocation anyway; the
// point of refusing here is to fail BEFORE paying for the inflate rather than after.
const MAX_DECODED_BYTES = 512 * 1024 * 1024;

// --- decode -------------------------------------------------------------------

function readChunks(buf) {
  const chunks = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (data.length < len) throw new Error(`png: truncated ${type} chunk`);
    chunks.push({ type, data });
    off += 12 + len; // len + type + data + crc (crc not verified — gate, not archival)
    if (type === "IEND") break;
  }
  return chunks;
}

function parseIhdr(data) {
  if (data.length < 13) throw new Error("png: short IHDR");
  const ihdr = {
    width: data.readUInt32BE(0),
    height: data.readUInt32BE(4),
    bitDepth: data[8],
    colorType: data[9],
    interlace: data[12],
  };
  if (ihdr.width <= 0 || ihdr.height <= 0) throw new Error("png: bad dimensions");
  if (ihdr.bitDepth !== 8) throw new Error(`png: unsupported bit depth ${ihdr.bitDepth}`);
  if (!(ihdr.colorType in CHANNELS))
    throw new Error(`png: unsupported color type ${ihdr.colorType}`);
  if (ihdr.interlace !== 0) throw new Error("png: interlaced images unsupported");
  return ihdr;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Reverse the per-scanline filters in place; returns the raw (filter-stripped) bytes.
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.allocUnsafe(stride * height);
  if (raw.length < (stride + 1) * height) throw new Error("png: truncated pixel data");
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const o = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[o + x - bpp] : 0;
      const up = y > 0 ? out[o + x - stride] : 0;
      const upLeft = y > 0 && x >= bpp ? out[o + x - bpp - stride] : 0;
      let v = line[x];
      if (filter === 1) v += left;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (left + up) >> 1;
      else if (filter === 4) v += paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error(`png: unknown filter ${filter} on row ${y}`);
      out[o + x] = v & 0xff;
    }
  }
  return out;
}

function toRgba(raw, width, height, colorType) {
  const ch = CHANNELS[colorType];
  const out = Buffer.allocUnsafe(width * height * 4);
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const s = i * ch;
    const d = i * 4;
    if (colorType === 6) {
      out[d] = raw[s];
      out[d + 1] = raw[s + 1];
      out[d + 2] = raw[s + 2];
      out[d + 3] = raw[s + 3];
    } else if (colorType === 2) {
      out[d] = raw[s];
      out[d + 1] = raw[s + 1];
      out[d + 2] = raw[s + 2];
      out[d + 3] = 255;
    } else if (colorType === 4) {
      out[d] = out[d + 1] = out[d + 2] = raw[s];
      out[d + 3] = raw[s + 1];
    } else {
      out[d] = out[d + 1] = out[d + 2] = raw[s];
      out[d + 3] = 255;
    }
  }
  return out;
}

// Decode a PNG buffer to { width, height, data } with data = flat 8-bit RGBA
// (stride 4), the shape pixel-verdict.mjs consumes. Throws on anything that is
// not a valid 8-bit non-interlaced gray/RGB(A) PNG.
// `maxDecodedBytes` lowers the decode ceiling for one caller (a thumbnail upload's is ~256 KiB).
export function decodePng(buf, { maxDecodedBytes = MAX_DECODED_BYTES } = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG_SIGNATURE))
    throw new Error("png: bad signature (not a PNG)");
  const chunks = readChunks(b);
  // The PNG spec REQUIRES IHDR to be the first chunk. This used to search for IHDR anywhere
  // (`chunks.find`), which put the decoder out of step with the cheap fixed-offset header
  // pre-check that guards it (peekClaimedDimensions in sprite-studio-store.mjs): a 13-byte decoy
  // chunk placed BEFORE IHDR made that pre-check see no claim and fall through to a full decode
  // of the very image it existed to refuse — measured, a 51ms refusal became 3883ms and 488MB.
  // Requiring IHDR first is what removes the divergence permanently; a second chunk-walker in the
  // pre-check would only re-create it. A file that violates this is malformed, so nothing
  // legitimate is lost.
  if (chunks[0]?.type !== "IHDR") throw new Error("png: IHDR must be the first chunk");
  const ihdr = parseIhdr(chunks[0].data);
  const idat = Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data));
  if (idat.length === 0) throw new Error("png: no IDAT data");
  const bpp = CHANNELS[ihdr.colorType];
  // Bound the inflate to exactly the raw byte count this IHDR can legitimately produce: one
  // filter byte plus one scanline per row. IDAT is independent of IHDR, so without this an
  // attacker declares a 1x1 image — which passes every dimension and pixel cap — behind an IDAT
  // that inflates to gigabytes; zlib's default cap is buffer.kMaxLength, so it was decoded in
  // full and the upload ACCEPTED (measured: 1.6MB on the wire, 1.6GB allocated, 3314ms blocked).
  // Anything past this size is by definition not the image the header claims to be.
  const expectedRaw = ihdr.height * (ihdr.width * bpp + 1);
  const ceiling = Math.min(maxDecodedBytes, MAX_DECODED_BYTES);
  if (expectedRaw > ceiling)
    throw new Error(
      `png: declared ${ihdr.width}x${ihdr.height} needs ${expectedRaw} bytes, over the ${ceiling}-byte decode ceiling`,
    );
  let raw;
  try {
    raw = zlib.inflateSync(idat, { maxOutputLength: expectedRaw });
  } catch (e) {
    throw new Error(
      `png: pixel data does not match the declared ${ihdr.width}x${ihdr.height} image (${e.code ?? e.message})`,
    );
  }
  const unfiltered = unfilter(raw, ihdr.width, ihdr.height, bpp);
  return {
    width: ihdr.width,
    height: ihdr.height,
    data: toRgba(unfiltered, ihdr.width, ihdr.height, ihdr.colorType),
  };
}

// --- encode -------------------------------------------------------------------

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// Encode flat RGBA (stride 4) to an 8-bit PNG (filter 0 on every row). colorType 6
// (RGBA, the default) keeps the alpha channel; colorType 2 writes 8-bit RGB (stride
// width*3), dropping the alpha byte from each input pixel — the no-alpha output Play's
// feature graphic + phone screenshots require (store-spec.mjs alpha:false). The input
// shape is ALWAYS flat RGBA regardless of the output colorType — one input contract,
// two output formats. Used by tests, the motion-verdict contact sheet, and the
// store-image production tool. Any colorType other than 2 or 6 throws.
export function encodePng({ width, height, data, colorType = 6 }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
    throw new Error("png: bad dimensions");
  if (colorType !== 6 && colorType !== 2)
    throw new Error(`png: unsupported encode color type ${colorType} (expected 2 or 6)`);
  if (data.length !== width * height * 4)
    throw new Error(`png: data length ${data.length} != ${width * height * 4} (w*h*4)`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType; // 6 = RGBA, 2 = RGB (no alpha)
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const src = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 0; // filter: none
    if (colorType === 6) {
      src.copy(raw, o + 1, y * width * 4, (y + 1) * width * 4);
    } else {
      // Drop the alpha byte: RGBA input -> RGB output, pixel by pixel.
      let d = o + 1;
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 4;
        raw[d++] = src[s];
        raw[d++] = src[s + 1];
        raw[d++] = src[s + 2];
      }
    }
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * The IHDR facts of a PNG, read from its fixed-offset header WITHOUT inflating anything, so a
 * size limit can refuse an oversized file before paying for the decode. Throws on a bad signature
 * or when IHDR is not the first chunk (the spec requires it first).
 */
export function readPngHeader(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 33 || !b.subarray(0, 8).equals(PNG_SIGNATURE))
    throw new Error("png: bad signature (not a PNG)");
  if (b.toString("latin1", 12, 16) !== "IHDR") throw new Error("png: IHDR is not the first chunk");
  return {
    width: b.readUInt32BE(16),
    height: b.readUInt32BE(20),
    bitDepth: b[24],
    colorType: b[25],
    interlace: b[28],
  };
}

// 16-bit greyscale (colorType 0, bit depth 16, big-endian samples): the depth export.
export function encodePng16Gray({ width, height, data }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
    throw new Error("png: bad dimensions");
  if (data.length !== width * height)
    throw new Error(`png: data length ${data.length} != ${width * height} (w*h)`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 16;
  ihdr[9] = 0;
  const stride = width * 2;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      raw.writeUInt16BE(data[y * width + x], y * (stride + 1) + 1 + x * 2);
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
