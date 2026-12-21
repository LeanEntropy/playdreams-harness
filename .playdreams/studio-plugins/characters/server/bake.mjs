import { join } from "node:path";
import { hash } from "./node-compat.mjs";
import { topology } from "./topology.mjs";
import { elementVersion } from "./elements.mjs";
import { atlasMesh,tintMask } from "./parts-atlas.mjs";
import { png } from "./png.mjs";
import { tint } from "../client/tint.js";
import { inspectGlb } from "./inspect.mjs";
import { revisionBytes } from "./library.mjs";
import { layoutHash, regions } from "./regions.mjs";
import { draftState } from "./outfit.mjs";

const size = 2048, length = size*size*4;
const align = n => Math.ceil(n/4)*4;

// Replace only the embedded atlas. Keep all other views byte-exact, including skin and clips.
export function atlas(bytes) {
  const stats = inspectGlb(bytes);
  const end = 20+bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20,end));
  const image = doc.images[0], view = doc.bufferViews[image.bufferView];
  const base = doc.materials[0].pbrMetallicRoughness.baseColorTexture;
  if (doc.images.length!==1 || doc.textures.length!==1 || doc.materials.length!==1 ||
      doc.meshes[0].primitives[0].material!==0 || base.index!==0 || (base.texCoord ?? 0)!==0 ||
      image.mimeType!=="image/jpeg" || stats.textures[0].width!==size || stats.textures[0].height!==size ||
      doc.accessors.some(a=>a.bufferView===image.bufferView)) throw Error("Unsupported tint atlas");
  const bin = bytes.subarray(end+8), start = view.byteOffset ?? 0, tail = align(start+view.byteLength);
  if (start%4 || doc.bufferViews.some(v=>v!==view && (v.byteOffset ?? 0)<tail &&
      (v.byteOffset ?? 0)+v.byteLength>start)) throw Error("Overlapping atlas");
  return {
    jpeg:Buffer.from(bin.subarray(start,start+view.byteLength)),
    replace(data) {
      const delta = align(data.length)-(tail-start);
      for (const v of doc.bufferViews) if (v.byteOffset>=tail) v.byteOffset+=delta;
      image.mimeType="image/png";
      view.byteLength=data.length;
      doc.buffers[0].byteLength=tail===bin.length ? start+data.length : doc.buffers[0].byteLength+delta;
      const json = Buffer.from(JSON.stringify(doc));
      const header = Buffer.alloc(20+align(json.length)+8,32);
      [0x46546c67,2,header.length+bin.length+delta,align(json.length),0x4e4f534a]
        .forEach((n,i)=>header.writeUInt32LE(n,i*4));
      header.set(json,20);
      header.writeUInt32LE(bin.length+delta,header.length-8);
      header.writeUInt32LE(0x004e4942,header.length-4);
      return Buffer.concat([header,bin.subarray(0,start),data,Buffer.alloc(align(data.length)-data.length),bin.subarray(tail)]);
    }
  };
}

// Internal draft computation only. The caller must recheck pins before registering any result.
export async function bakeTint(ctx,{id,rev,model,mask,uvHash,outfitRev,repair},signal) {
  signal?.throwIfAborted();
  const root = ctx.paths.characters;
  const meta = await regions(root,id,rev,model);
  if (!meta || meta.sha256!==mask || meta.uvHash!==uvHash) throw Error("Stale atlas");
  const draft = draftState(root,id,meta);
  if (!draft.tints || draft.previous!==outfitRev) throw Error("Stale outfit");
  const {bytes,sha} = await revisionBytes(root,id,rev);
  if (sha!==model) throw Error("Stale model");
  const {jpeg,replace} = atlas(bytes);
  let bits = Buffer.from(meta.bits,"base64");
  const hex = draft.tints.jumper;
  if (repair) {
    const map=elementVersion(join(root,id),topology(bytes),repair.corrected);
    const top=map.record.elements.find(e=>e.id==="top").label;
    const mask=tintMask(atlasMesh(bytes),map.labels,top);
    if (mask.overlaps || !mask.texels || hash("sha256",mask.bits)!==repair.bits) throw Error("Invalid repair mask");
    bits=mask.bits;
  }
  signal?.throwIfAborted();
  const result = await ctx.blenderRun("bake_tint",{jpeg,params:Buffer.concat([Buffer.from(hex.slice(1),"hex"),bits]),signal});
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(result) || result.length!==2*length) throw Error("Invalid worker output");
  const source = new Uint8ClampedArray(result.buffer,result.byteOffset,length);
  const painted = result.subarray(length);
  if (!painted.equals(Buffer.from(tint(source,bits,hex).buffer))) throw Error("Tint mismatch");
  for (let i=3;i<length;i+=4) if (source[i]!==255) throw Error("Unexpected alpha");
  const glb = replace(png(painted,size,size));
  inspectGlb(glb);
  if (layoutHash(glb)!==uvHash) throw Error("Changed UVs");
  return {glb,sha256:hash("sha256",glb)};
}
