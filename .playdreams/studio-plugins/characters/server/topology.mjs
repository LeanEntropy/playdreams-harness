import { createHash } from "node:crypto";
import { hash } from "./node-compat.mjs";
import { geometry } from "./inspect.mjs";

// Local bind space. Primitive IDs count only skinned draws in node array order.
export function topology(bytes) {
  const {g,data}=geometry(bytes);
  const digest=createHash("sha256"), primitives=[];
  let faces=0, vertices=0;
  for (const [nodeIndex,node] of g.nodes.entries()) {
    if (node.skin===undefined || node.mesh===undefined) continue;
    for (const [slot,p] of g.meshes[node.mesh].primitives.entries()) {
      const positions=data[p.attributes.POSITION], count=positions.length/3;
      if (!(positions instanceof Float32Array)) throw Error("Expected float positions");
      const indices=data[p.indices] ?? Uint32Array.from({length:count},(_,i)=>i);
      const words=Buffer.alloc(4*(3+indices.length+positions.length));
      words.writeUInt32LE(primitives.length);
      words.writeUInt32LE(count,4);
      words.writeUInt32LE(indices.length,8);
      let offset=12;
      for (const i of indices) offset=words.writeUInt32LE(i,offset);
      for (const x of positions) offset=words.writeInt32LE(Math.round(x*10000),offset);
      digest.update(words);
      primitives.push({nodeIndex,slot,positions,indices,firstFace:faces,firstVertex:vertices});
      faces+=indices.length/3;
      vertices+=count;
    }
  }
  if (!faces) throw Error("No skinned faces");
  return {topoVersion:"topo-1",topoHash:"sha256:"+digest.digest("hex"),
    sourceGlb:"sha256:"+hash("sha256",bytes),primitives,faces,vertices};
}

// Temporary worker input only. Each primitive owns a disjoint range of exact IDs.
// The inspector limits the whole scene to 1M vertices, below float32's 2^24 limit.
export function tagForBlender(bytes) {
  const {primitives,vertices,...pins}=topology(bytes);
  const end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.toString("utf8",20,end));
  const bin=bytes.subarray(end+8), ids=Buffer.alloc(vertices*4);
  for (let i=0;i<vertices;i++) ids.writeFloatLE(i,i*4);
  const ranges=[];
  for (const {nodeIndex,slot,positions,indices,firstVertex} of primitives) {
    const node=doc.nodes[nodeIndex];
    if (slot===0) {
      const mesh=structuredClone(doc.meshes[node.mesh]);
      node.mesh=doc.meshes.push(mesh)-1;
    }
    const attrs=doc.meshes[node.mesh].primitives[slot].attributes;
    const count=positions.length/3;
    const bufferView=doc.bufferViews.push({buffer:0,byteOffset:bin.length+4*firstVertex,byteLength:4*count})-1;
    attrs._CS_VID=doc.accessors.push({bufferView,componentType:5126,type:"SCALAR",count})-1;
    ranges.push({firstVertex,count,indices:Array.from(indices)});
  }
  doc.buffers[0].byteLength=bin.length+ids.length;
  const json=Buffer.from(JSON.stringify(doc));
  const size=Math.ceil(json.length/4)*4;
  const header=Buffer.alloc(28+size,32);
  bytes.copy(header,0,0,20);
  header.writeUInt32LE(header.length+bin.length+ids.length,8);
  header.writeUInt32LE(size,12);
  json.copy(header,20);
  header.writeUInt32LE(bin.length+ids.length,20+size);
  header.write("BIN\0",24+size);
  return {glb:Buffer.concat([header,bin,ids]),mapping:{...pins,ranges}};
}
