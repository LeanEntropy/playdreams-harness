// png-text-chunk — write and read PNG tEXt chunks, so a rendered file carries the exact input that
// produced it. tEXt is Latin-1 by spec, so values are JSON with sorted keys and every character
// above U+007F escaped (\uXXXX): the same value always yields the same bytes, and any Unicode text
// survives. The chunk goes right after IHDR, where every PNG reader tolerates it.
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let table = null;
function crc32(buf) {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function asPng(png) {
  const b = Buffer.isBuffer(png) ? png : Buffer.from(png);
  if (b.length < 8 || !b.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  return b;
}

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === "object") {
    const keys = Object.keys(v).sort();
    return Object.fromEntries(keys.map((k) => [k, sortDeep(v[k])]));
  }
  return v;
}

export function stableJson(value) {
  return JSON.stringify(sortDeep(value)).replace(
    /[\u0080-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function embedTextChunk(png, keyword, value) {
  const b = asPng(png);
  if (!/^[\x20-\x7e]{1,79}$/.test(keyword))
    throw new Error("tEXt keyword must be 1-79 printable ASCII chars");
  const type = Buffer.from("tEXt", "latin1");
  const body = Buffer.concat([
    Buffer.from(keyword, "latin1"),
    Buffer.from([0]),
    Buffer.from(stableJson(value), "latin1"),
  ]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, body])));
  const ihdrEnd = 8 + 12 + b.readUInt32BE(8);
  return Buffer.concat([b.subarray(0, ihdrEnd), len, type, body, crc, b.subarray(ihdrEnd)]);
}

export function readTextChunks(png) {
  const b = asPng(png);
  const out = [];
  let off = 8;
  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString("latin1", off + 4, off + 8);
    if (type === "tEXt") {
      const body = b.subarray(off + 8, off + 8 + len);
      const nul = body.indexOf(0);
      if (nul > 0)
        out.push({
          keyword: body.toString("latin1", 0, nul),
          text: body.toString("latin1", nul + 1),
        });
    }
    if (type === "IEND") break;
    off += 12 + len;
  }
  return out;
}
