// zip-file — pack a folder into a .zip and unpack it again, streaming, with no dependency.
//
// The same folder always gives the same bytes (sorted names, a fixed time stamp), so a build's hash
// names its content and an owner's approval of a hash still holds when the build is repeated.
// Plain ZIP only: at 4 GB or 65,535 files it REFUSES, and says so, instead of writing a broken file.
import {
  closeSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LIMIT = 0xffffffff;
const DATE = 0x0021; // 1980-01-01, the earliest a ZIP can hold
const UTF8 = 0x0800;

let table;
function crcTable() {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  return table;
}
// zlib.crc32 came with Node 22.2; the harness runs on 18.
export function crc32(buf, prev = 0) {
  if (zlib.crc32) return zlib.crc32(buf, prev);
  const t = crcTable();
  let c = ~prev >>> 0;
  for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Every file under `dir`, as sorted paths with forward slashes. */
export function listTree(dir, rel = "") {
  return readdirSync(path.join(dir, rel), { withFileTypes: true })
    .flatMap((e) => {
      const r = rel ? `${rel}/${e.name}` : e.name;
      return e.isDirectory() ? listTree(dir, r) : [r];
    })
    .sort();
}

const tooBig = (what) =>
  new Error(
    `${what}: over the 4 GB a plain .zip can hold. Pack the build folder with another tool`,
  );

function header(sig, e, extra) {
  const central = sig === CENTRAL;
  const b = Buffer.alloc(central ? 46 : 30);
  b.writeUInt32LE(sig, 0);
  let o = 4;
  if (central) o = b.writeUInt16LE(20, o); // made by
  o = b.writeUInt16LE(20, o); // needed to extract
  o = b.writeUInt16LE(UTF8, o);
  o = b.writeUInt16LE(8, o); // deflate
  o = b.writeUInt16LE(0, o);
  o = b.writeUInt16LE(DATE, o);
  o = b.writeUInt32LE(e.crc, o);
  o = b.writeUInt32LE(e.packed, o);
  o = b.writeUInt32LE(e.size, o);
  b.writeUInt16LE(e.name.length, o);
  if (central) b.writeUInt32LE(extra, 42);
  return b;
}

/** Pack everything under `dir` into `zipPath`. Returns { files, bytes }. */
export async function zipFolder(dir, zipPath) {
  const names = listTree(dir);
  if (!names.length) throw new Error(`nothing to pack in ${dir}`);
  if (names.length >= 0xffff) throw tooBig(`${names.length} files`);
  const fd = openSync(zipPath, "w");
  let pos = 0;
  const put = (buf) => {
    if (pos + buf.length >= LIMIT) throw tooBig(path.basename(zipPath));
    writeSync(fd, buf, 0, buf.length, pos);
    pos += buf.length;
  };
  try {
    const central = [];
    for (const rel of names) {
      const file = path.join(dir, rel);
      if (statSync(file).size >= LIMIT) throw tooBig(rel);
      const e = { name: Buffer.from(rel, "utf8"), crc: 0, size: 0, packed: 0 };
      const at = pos;
      put(Buffer.concat([header(LOCAL, e), e.name]));
      const start = pos;
      await pipeline(
        createReadStream(file, { highWaterMark: 1 << 20 }),
        async function* (src) {
          for await (const chunk of src) {
            e.crc = crc32(chunk, e.crc);
            e.size += chunk.length;
            yield chunk;
          }
        },
        zlib.createDeflateRaw(),
        async (src) => {
          for await (const chunk of src) put(chunk);
        },
      );
      e.packed = pos - start;
      const local = header(LOCAL, e); // now with the real sizes and checksum
      writeSync(fd, local, 0, local.length, at);
      central.push(header(CENTRAL, e, at), e.name);
    }
    const dirAt = pos;
    put(Buffer.concat(central));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(names.length, 8);
    end.writeUInt16LE(names.length, 10);
    end.writeUInt32LE(pos - dirAt, 12);
    end.writeUInt32LE(dirAt, 16);
    put(end);
  } finally {
    closeSync(fd);
  }
  return { files: names, bytes: pos };
}

/** Unpack a deflated .zip (zipFolder's, Godot's templates) into `dir`, checking every checksum.
 * Throws on any damage. */
export async function unzipTo(zipPath, dir) {
  const size = statSync(zipPath).size;
  const fd = openSync(zipPath, "r");
  const read = (pos, len) => {
    const b = Buffer.alloc(len);
    if (pos < 0 || readSync(fd, b, 0, len, pos) !== len)
      throw new Error(`${zipPath} is cut short or not a .zip`);
    return b;
  };
  try {
    const end = read(size - 22, 22);
    if (end.readUInt32LE(0) !== END) throw new Error(`${zipPath} is cut short or not a .zip`);
    const total = end.readUInt16LE(10);
    const dirBuf = read(end.readUInt32LE(16), end.readUInt32LE(12));
    const out = [];
    for (let i = 0, o = 0; i < total; i++) {
      if (dirBuf.readUInt32LE(o) !== CENTRAL) throw new Error(`${zipPath}: damaged file list`);
      const crc = dirBuf.readUInt32LE(o + 16);
      const packed = dirBuf.readUInt32LE(o + 20);
      const nameLen = dirBuf.readUInt16LE(o + 28);
      const at = dirBuf.readUInt32LE(o + 42);
      const method = dirBuf.readUInt16LE(o + 10);
      const rel = dirBuf.toString("utf8", o + 46, o + 46 + nameLen);
      o += 46 + nameLen + dirBuf.readUInt16LE(o + 30) + dirBuf.readUInt16LE(o + 32);
      const target = path.resolve(dir, rel);
      if (!target.startsWith(path.resolve(dir) + path.sep))
        throw new Error(`${zipPath}: "${rel}" points outside the folder`);
      if (rel.endsWith("/")) {
        mkdirSync(target, { recursive: true });
        continue;
      }
      if (method !== 8) throw new Error(`${zipPath}: "${rel}" is packed in a way this cannot read`);
      mkdirSync(path.dirname(target), { recursive: true });
      const local = read(at, 30);
      const start = at + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      let got = 0;
      await pipeline(
        createReadStream(zipPath, { start, end: start + packed - 1 }),
        zlib.createInflateRaw(),
        async function* (src) {
          for await (const chunk of src) {
            got = crc32(chunk, got);
            yield chunk;
          }
        },
        createWriteStream(target),
      );
      if (got !== crc) throw new Error(`${zipPath}: "${rel}" is damaged (checksum)`);
      out.push(rel);
    }
    return out;
  } finally {
    closeSync(fd);
  }
}
