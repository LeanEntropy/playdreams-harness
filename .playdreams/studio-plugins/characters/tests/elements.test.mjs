import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture } from "./builders.mjs";
import { topology,tagForBlender } from "../server/topology.mjs";
import { geometry } from "../server/inspect.mjs";
import { elementVersion,initialElements,currentElements,saveElements } from "../server/elements.mjs";

function model(x=0,indices=[0,1,2]) {
  const bin=Buffer.alloc(64);
  bin.writeFloatLE(x);
  bin.writeFloatLE(-1,12);
  bin.writeFloatLE(1,28);
  for (let i=0;i<3;i++) bin[48+i*4]=255;
  bin.set(indices,60);
  return fixture({
    nodes:[{mesh:0,skin:0},{},{mesh:1},{mesh:0,skin:0}],
    scenes:[{nodes:[3,2,1,0]}],
    meshes:[{primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2},indices:3}]},{primitives:[{attributes:{POSITION:0}}]}],
    bufferViews:[0,36,48,60].map((byteOffset,i)=>({buffer:0,byteOffset,byteLength:[36,12,12,3][i]})),
    accessors:["VEC3","VEC4","VEC4","SCALAR"].map((type,bufferView)=>({
      type,bufferView,count:3,componentType:bufferView ? 5121 : 5126,normalized:bufferView===2}))
  },bin);
}

test("topo-1 pins local positions, ordered indices and primitive boundaries independently of GLB bytes",()=>{
  const topo=topology(model());
  const expected=Buffer.alloc(120);
  for (const prim of [0,1]) {
    [prim,3,3,0,1,2,0,0,0,-10000,0,0,0,10000,0].forEach((v,i)=>expected.writeInt32LE(v,60*prim+4*i));
  }
  assert.equal(topo.topoHash,"sha256:"+hash("sha256",expected));
  assert.deepEqual(topo.primitives.map(p=>[p.nodeIndex,p.firstFace,p.firstVertex]),[[0,0,0],[3,1,3]]);
  const tiny=topology(model(.00004));
  assert.equal(topo.topoHash,tiny.topoHash);
  assert.notEqual(topo.sourceGlb,tiny.sourceGlb);
  assert.notEqual(topo.topoHash,topology(model(.00006)).topoHash);
  assert.notEqual(topo.topoHash,topology(model(0,[2,1,0])).topoHash);
  assert.throws(()=>topology(fixture()),/No skinned/);
});

test("temporary IDs distinguish instanced primitives and leave the source and rigid mesh alone",()=>{
  const bytes=model(), original=Buffer.from(bytes);
  const {glb,mapping}=tagForBlender(bytes);
  const {g,data}=geometry(glb);
  const ids=i=>g.meshes[g.nodes[i].mesh].primitives[0].attributes._CS_VID;
  assert.deepEqual(Array.from(data[ids(0)]),[0,1,2]);
  assert.deepEqual(Array.from(data[ids(3)]),[3,4,5]);
  assert.equal(ids(2),undefined);
  assert.equal(mapping.topoHash,topology(glb).topoHash);
  assert.deepEqual(bytes,original);
});

const elements=[{id:"hands",name:"Hands",label:5},{id:"top",name:"Sweater",label:3}];
function setup(t) {
  const dir=makeTempDir("labels-");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,topo:topology(model()),input:{previous:null,elements,labels:Buffer.from([5,3])}};
}

test("immutable labels, compare-and-swap, undo, redo and stale source",t=>{
  const {dir,topo,input}=setup(t);
  assert.equal(currentElements(dir,topo),null);
  const first=saveElements(dir,topo,input);
  assert.equal(first,"sha256:"+hash("sha256",Buffer.concat([input.labels,Buffer.from(topo.topoHash)])));
  const second=saveElements(dir,topo,{...input,previous:first,labels:Buffer.from([3,3]),
    edits:[{tool:"brush",faces:1,from:"hands",to:"top",at:"2026-12-15"}]});
  assert.equal(currentElements(dir,topo).record.parent,first);
  assert.throws(()=>saveElements(dir,topo,{previous:first,restore:first}),/Draft changed/);
  saveElements(dir,topo,{previous:second,restore:first});
  assert.deepEqual(currentElements(dir,topo).labels,input.labels);
  saveElements(dir,topo,{previous:first,restore:second});
  assert.equal(currentElements(dir,topo).record.labelsSha,second);
  assert.throws(()=>currentElements(dir,topology(model(.00001))),/stale/);
  writeFileSync(join(dir,"elements",second.slice(7)+".labels.bin"),input.labels);
  assert.throws(()=>currentElements(dir,topo),/Invalid/);
});

test("incomplete labels, unknown codes and ambiguous palettes never create a draft",t=>{
  const {dir,topo,input}=setup(t);
  for (const bad of [{labels:Buffer.of(3)},{labels:Buffer.of(3,0)},
    {elements:[...elements,elements[0]]},{elements:[...elements,{id:"bad",name:"Bad",label:256}]}])
    assert.throws(()=>saveElements(dir,topo,{...input,...bad}),/Invalid|Unknown/);
  assert.equal(currentElements(dir,topo),null);
});

test("first saved edits preserve the exact original proposal across later saves",t=>{
  const {dir,topo,input}=setup(t);
  const initial=Buffer.of(3,5);
  const previous=saveElements(dir,topo,{...input,initial});
  assert.deepEqual(currentElements(dir,topo).labels,input.labels);
  saveElements(dir,topo,{...input,previous,labels:Buffer.of(5,5)});
  assert.deepEqual(initialElements(dir,topo).labels,initial);
  assert.throws(()=>initialElements(dir,topology(model(.00001))),/stale/);
});

test("request corrections keep the parent selected and retries reuse the immutable map",t=>{
  const {dir,topo,input}=setup(t);
  const previous=saveElements(dir,topo,input);
  const edit={previous,elements,labels:Buffer.of(3,3),detached:true};
  const corrected=saveElements(dir,topo,edit);
  assert.equal(saveElements(dir,topo,edit),corrected);
  assert.equal(currentElements(dir,topo).record.labelsSha,previous);
  assert.deepEqual(elementVersion(dir,topo,corrected).labels,edit.labels);
  assert.equal(elementVersion(dir,topo,corrected).record.parent,previous);
  saveElements(dir,topo,{previous,restore:corrected});
  assert.throws(()=>saveElements(dir,topo,edit),/Draft changed/);
});
