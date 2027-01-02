// Test support: writes a small ZIP (an APK or AAB stand-in) without a dependency.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { makeTempDir } from "./test-tmp.mjs";
import { crc32 } from "./zip-file.mjs";

/** A minimal ZIP from [{ name, body, store }]. Returns the path of a new temp file. */
export function zip(entries, fileName = "app.aab") {
  const parts = [];
  const central = [];
  let at = 0;
  for (const { name, body, store } of entries) {
    const raw = Buffer.from(body);
    const data = store ? raw : deflateRawSync(raw);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(store ? 0 : 8, 8);
    head.writeUInt32LE(crc32(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(Buffer.byteLength(name), 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(store ? 0 : 8, 10);
    dir.writeUInt32LE(crc32(raw), 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(Buffer.byteLength(name), 28);
    dir.writeUInt32LE(at, 42);
    parts.push(head, Buffer.from(name), data);
    central.push(dir, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  const file = join(makeTempDir("relzip-"), fileName);
  writeFileSync(file, Buffer.concat([...parts, cd, end]));
  return file;
}

// Minimal STORED-only ZIP writer with real local headers, so readAabEntriesBytes can extract bytes.
export function storedZip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [n, data] of Object.entries(entries)) {
    const name = Buffer.from(n);
    const bytes = Buffer.from(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt32LE(bytes.length, 20);
    ch.writeUInt32LE(bytes.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(Buffer.concat([lh, name, bytes]));
    off += locals.at(-1).length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
