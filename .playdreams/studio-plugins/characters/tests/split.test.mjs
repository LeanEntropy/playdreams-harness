import { previewSplit } from "../client/preview-split.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./builders.mjs";
import { splitParts,mergeOpen } from "../server/split.mjs";
import { windowsRunner } from "../harness-patch/windows-runner.mjs";

test("open merge restores interleaved labels and rejects changed skin data or faces",()=>{
  const acc={bufferView:0,count:9,type:"SCALAR",componentType:5123};
  const p={attributes:{POSITION:1},indices:0};
  const build=(primitives,accessors,indices)=>fixture({bufferViews:[{buffer:0,byteLength:18}],meshes:[{primitives}],accessors},
    Buffer.from(new Uint16Array([...indices,9]).buffer));
  const source=build([p],[acc],[0,1,2,3,4,5,6,7,8]);
  const parts=["head","top"].map((element,indices)=>({...p,indices,extras:{element}}));
  const split=build(parts,[{...acc,byteOffset:0,count:3},{...acc,byteOffset:6,count:6}],[3,4,5,0,1,2,6,7,8]);
  const labels=[2,1,2];
  const bytes=source.buffer.slice(source.byteOffset,source.byteOffset+source.length);
  assert.deepEqual(mergeOpen(source,Buffer.from(previewSplit(bytes,labels)),labels),source);
  assert.throws(()=>previewSplit(bytes,[1,1,1]),/Unsupported/);
  assert.deepEqual(mergeOpen(source,split,labels),source);
  assert.throws(()=>mergeOpen(source,split,[1,2,2]),/verification/);
  for (const offset of [1,5,19]) {
    const copy=Buffer.from(split);
    copy[copy.length-offset]^=1;
    assert.throws(()=>mergeOpen(source,copy,labels),/verification/);
  }
});

test("explicit boundary edits and incomplete worker input cannot silently become open cuts",async()=>{
  for (const mode of ["overlap","cap"])
    await assert.rejects(splitParts({},null,null,{boundaries:[{mode}]}),/default open/);
  await assert.rejects(windowsRunner("relative")("split_parts",{}),/Invalid split/);
});

import { boundaryReport } from "../server/split.mjs";
test("cut report distinguishes disconnected, branching and non-manifold edges",()=>{
  const positions=Array.from({length:36},(_,i)=>i),uv=new Array(24).fill(0);
  const indices=[0,1,2,1,0,3, 0,4,5,4,0,6, 0,7,8,7,0,9, 1,0,10];
  const labels=[0,1,0,1,0,1,0];
  const [cut]=boundaryReport({positions,uv,indices},labels);
  assert.deepEqual(cut,{pair:"hair/head",components:1,branches:1,ends:3,nonManifold:1});
  indices[12]=indices[16]=11;
  assert.equal(boundaryReport({positions,uv,indices},labels)[0].components,2);
});
