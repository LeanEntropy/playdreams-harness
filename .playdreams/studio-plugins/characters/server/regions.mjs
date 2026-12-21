import { join } from "node:path";
import { hash, readJson } from "./node-compat.mjs";
import { inflateSync, crc32 } from "node:zlib";
import { checked, revisionBytes } from "./library.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/regions.json");

// Restricted v1 atlas profile. Hash exact packed UV and triangle bytes in draw order.
export function layoutHash(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20,end));
  const [mesh] = doc.meshes, [primitive] = mesh.primitives;
  if (doc.meshes.length !== 1 || mesh.primitives.length !== 1 || (primitive.mode ?? 4) !== 4)
    throw Error("Expected one triangle primitive");
  function packed(index,type,componentType,size) {
    const a = doc.accessors[index], v = doc.bufferViews[a.bufferView];
    const start = end+8+(v.byteOffset ?? 0)+(a.byteOffset ?? 0);
    const data = bytes.subarray(start,start+a.count*size);
    if (a.type !== type || a.componentType !== componentType || a.sparse || v.byteStride ||
        v.buffer !== 0 || data.length !== a.count*size) throw Error("Unsupported atlas layout");
    return data;
  }
  return hash("sha256",Buffer.concat([packed(primitive.attributes.TEXCOORD_0,"VEC2",5126,8),
    packed(primitive.indices,"SCALAR",5123,2)]));
}

// Only a single IDAT, grayscale 8-bit, no row filters or interlacing. No project PNG reaches a browser decoder.
export function coverage(png,size,expected) {
  let pos = 8;
  function chunk(name) {
    const end = pos+8+png.readUInt32BE(pos);
    if (png.toString("latin1",pos+4,pos+8) !== name ||
        crc32(png.subarray(pos+4,end)) !== png.readUInt32BE(end)) throw Error("Invalid mask chunk");
    const data = png.subarray(pos+8,end);
    pos = end+4;
    return data;
  }
  const h = chunk("IHDR");
  if (png.toString("hex",0,8) !== "89504e470d0a1a0a" || h.readUInt32BE() !== size ||
      h.readUInt32BE(4) !== size || h.toString("hex",8) !== "0800000000") throw Error("Invalid mask header");
  const length = size*(size+1);
  const rows = inflateSync(chunk("IDAT"),{maxOutputLength:length});
  if (chunk("IEND").length || pos !== png.length || rows.length !== length) throw Error("Invalid mask length");
  const bits = Buffer.alloc(Math.ceil(size*size/8));
  let count = 0;
  for (let i=0,k=0;i<length;i++) {
    if (i%(size+1) === 0) {
      if (rows[i]) throw Error("Unexpected filter");
      continue;
    }
    if (rows[i] === 255) { bits[k>>3] |= 1<<(k&7); count++; }
    else if (rows[i]) throw Error("Nonbinary mask");
    k++;
  }
  if (count !== expected || !count || count === size*size) throw Error("Invalid coverage");
  return bits;
}

export async function regions(root,id,rev,digest) {
  const {bytes,sha} = await revisionBytes(root,id,rev);
  if (digest !== sha) return null;
  const uvHash = layoutHash(bytes);
  const base = join(root,id,"masks"), dir = join(base,uvHash);
  await checked(base);
  await checked(dir);
  // Only an absent selector permits the original pair. Never fall back on corruption.
  let active;
  try { active = await checked(join(dir,"active.json"),2048); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const meta = JSON.parse(active ?? await checked(join(dir,"regions.json"),2048));
  if (!matches(schema,meta) || meta.model !== sha || meta.uvHash !== uvHash) return null;
  const png = await checked(join(dir,active ? meta.sha256+".png" : "regions.png"),1024*1024);
  if (hash("sha256",png) !== meta.sha256) return null;
  const bits = coverage(png,2048,meta.texels);
  return {ok:true,...meta,bits:bits.toString("base64")};
}
