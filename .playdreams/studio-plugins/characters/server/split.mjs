import { join } from "node:path";
import { hash } from "./node-compat.mjs";
import { revisionBytes } from "./library.mjs";
import { isDeepStrictEqual } from "node:util";
import { inspectExport,geometry } from "./inspect.mjs";
import { tagForBlender } from "./topology.mjs";
import { currentElements } from "./elements.mjs";
import { layoutHash } from "./regions.mjs";
import { tintMask } from "./parts-atlas.mjs";
import { adjacency,elements } from "./segment.mjs";

const end=b=>20+b.readUInt32LE(12);
const document=b=>JSON.parse(b.subarray(20,end(b)));

// Undo only the open-cut index permutation. Require exact equality everywhere else.
export function mergeOpen(source,split,labels) {
  const original=document(source), doc=document(split);
  const [p]=original.meshes[0].primitives, a=original.accessors[p.indices];
  const start=original.bufferViews[a.bufferView].byteOffset??0;
  const parts=doc.meshes[0].primitives, codes=[...new Set(labels)].sort((x,y)=>x-y);
  const payload=split.subarray(end(split)+8), restored=Buffer.from(payload);
  const check=ok=>{ if (!ok) throw Error("Split verification failed"); };
  check(codes.length===parts.length && labels.length*3===a.count);
  let offset=0;
  for (const [i,part] of parts.entries()) {
    const code=codes[i], indices=i ? original.accessors.length+i-1 : p.indices;
    check(isDeepStrictEqual(part,{...p,indices,extras:{element:elements[code].id}}));
    const byteOffset=offset;
    labels.forEach((label,face)=>{
      if (label!==code) return;
      payload.copy(restored,start+6*face,start+offset,start+offset+6);
      offset+=6;
    });
    check(isDeepStrictEqual(doc.accessors[indices],{...a,byteOffset,count:(offset-byteOffset)/2}));
  }
  doc.accessors.splice(original.accessors.length,parts.length-1);
  doc.accessors[p.indices]=a;
  doc.meshes[0].primitives=[p];
  check(isDeepStrictEqual(doc,original) && restored.equals(source.subarray(end(source)+8)));
  return Buffer.concat([source.subarray(0,end(source)+8),restored]);
}

export async function computeSplit(ctx,{id,rev,model,labelsSha},signal) {
  const {bytes,sha}=await revisionBytes(ctx.paths.characters,id,rev);
  if (sha!==model) throw Error("Stale model");
  const result=await splitParts(ctx,join(ctx.paths.characters,id),bytes,{labelsSha,signal});
  const parts=elements.map(e=>e.id).filter(id=>result.masks.has(id));
  const bits=Buffer.concat(parts.map(id=>result.masks.get(id).bits));
  return {glb:result.glb,sha256:hash("sha256",result.glb),parts,bits};
}

export async function splitParts(ctx,dir,source,{labelsSha,boundaries=[],signal}) {
  if (!Array.isArray(boundaries) || boundaries.length) throw Error("Only default open cuts supported");
  layoutHash(source);
  const {weights,skinned}=inspectExport(source);
  const {g,data}=geometry(source), p=g.meshes[0].primitives[0], a=g.accessors[p.indices];
  if (skinned!==1 || g.skins.length!==1 || g.nodes.filter(n=>n.mesh!==undefined).length!==1 ||
      weights.unweighted || weights.overFour || weights.notNormalized || p.attributes.WEIGHTS_1!==undefined ||
      a.byteOffset || a.min || a.max || g.bufferViews[a.bufferView].byteLength!==a.count*2 ||
      p.extras || p.attributes._CS_VID!==undefined) throw Error("Unsupported split layout");
  const {glb,mapping}=tagForBlender(source);
  const saved=currentElements(dir,mapping);
  if (!saved || saved.record.labelsSha!==labelsSha ||
      saved.record.elements.some(e=>elements[e.label]?.id!==e.id)) throw Error("Stale split labels");
  const labels=saved.labels;
  if (new Set(labels).size<2) throw Error("Select at least two elements");
  const params=Buffer.from(JSON.stringify({mapping,labels:[...labels],names:elements.map(e=>e.id),
    accessors:g.accessors.length,length:g.buffers[0].byteLength}));
  const split=await ctx.blenderRun("split_parts",{glb,params,signal});
  const facts=inspectExport(split);
  mergeOpen(source,split,labels);
  if (currentElements(dir,mapping)?.record.labelsSha!==labelsSha) throw Error("Stale split labels");
  const mesh={positions:data[p.attributes.POSITION],indices:data[p.indices],uv:data[p.attributes.TEXCOORD_0]};
  const masks=new Map();
  for (const code of new Set(labels)) {
    signal?.throwIfAborted();
    masks.set(elements[code].id,tintMask(mesh,labels,code));
  }
  return {glb:split,facts,masks,labelsSha,cuts:boundaryReport(mesh,labels)};
}

// Report label-pair boundaries before any future extrusion or fill. UV duplicates
// share positions for adjacency only. A pair may contain multiple separate cuffs.
export function boundaryReport(mesh,labels) {
  const pairs=new Map();
  adjacency(mesh,(edge,vertices)=>{
    const codes=[...new Set(edge.map(e=>labels[e.face]))].sort((a,b)=>a-b);
    if (codes.length<2) return;
    const key=codes.map(c=>elements[c].id).join("/");
    if (!pairs.has(key)) pairs.set(key,{links:new Map(),nonManifold:0});
    const pair=pairs.get(key), [a,b]=edge;
    if (edge.length!==2 || vertices[a.i]!==vertices[b.j]) pair.nonManifold++;
    const i=vertices[a.i],j=vertices[a.j];
    for (const [u,v] of [[i,j],[j,i]]) {
      if (!pair.links.has(u)) pair.links.set(u,[]);
      pair.links.get(u).push(v);
    }
  });
  return [...pairs].map(([pair,{links,nonManifold}])=>{
    let components=0,branches=0,ends=0;
    const seen=new Set();
    for (const [start,neighbors] of links) {
      if (neighbors.length>2) branches++;
      if (neighbors.length===1) ends++;
      if (seen.has(start)) continue;
      components++;
      const stack=[start];
      while (stack.length) {
        const u=stack.pop();
        if (seen.has(u)) continue;
        seen.add(u);
        for (const v of links.get(u)) stack.push(v);
      }
    }
    return {pair,components,branches,ends,nonManifold};
  });
}
