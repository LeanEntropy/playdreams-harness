import { test } from "node:test";
import assert from "node:assert/strict";
import { adjacency,flood,suggest,agreement } from "../server/segment.mjs";
import { diagnose,tintMask } from "../server/parts-atlas.mjs";

function pair() {
  return {
    positions:[0,0,0, 1,0,0, 0,1,0, 0,1,0, 1,0,0, 1,1,0],
    indices:Uint16Array.of(0,1,2,3,4,5),
    uv:[0,0,.5,0,0,1, .5,1,1,0,1,1],
    bones:["Head","L_Hand"],
    skin:[{joints:new Uint8Array(24),weights:Uint8Array.from({length:24},(_,i)=>i%4?0:255),scale:255}]
  };
}
test("UV seams join exact positions only and flood respects cluster and connectivity",()=>{
  const mesh=pair(), graph=adjacency(mesh);
  assert.deepEqual(graph,[[{face:1,seam:true}],[{face:0,seam:true}]]);
  assert.deepEqual(flood(graph,[2,2],0),[0,1]);
  assert.deepEqual(flood(graph,[2,1],0),[0]);
  mesh.positions[11]=.000001;
  assert.deepEqual(adjacency(mesh),[[],[]]);
  mesh.positions[11]=0;
  mesh.indices=Uint16Array.of(...mesh.indices,0,1,2);
  assert.deepEqual(adjacency(mesh),[[],[],[]]);
});

test("Lab colour separates hair and skin, weights separate a hand of the same colour",()=>{
  const mesh=pair(), skin=[220,143,98,255], hair=[111,47,17,255];
  const pixels=Uint8Array.of(...hair,...skin,...hair,...skin);
  const result=suggest(mesh,pixels,2);
  assert.deepEqual([...result.labels],[0,1]);
  assert.equal(result.suggestedBy.colorClusters,2);
  assert(result.confidence.every(x=>x>=0 && x<=1));
  assert.deepEqual(suggest(mesh,pixels,2),result);
  mesh.skin[0].joints.fill(1,12);
  assert.deepEqual([...suggest(mesh,Uint8Array.of(...skin),1).labels],[1,3]);
});

test("agreement follows IDs and measures cut displacement in face rings",()=>{
  const graph=Array.from({length:6},(_,i)=>[i-1,i+1].filter(j=>j>=0&&j<6).map(face=>({face})));
  const proposal={graph,labels:[0,0,0,1,1,1],elements:[{id:"top"},{id:"hands"}]};
  const accepted={labels:[4,4,3,3,3,3],elements:[{id:"top",label:4},{id:"hands",label:3}]};
  const report=agreement(proposal,accepted);
  assert.equal(report.accuracy,5/6);
  assert.deepEqual(report.perElement.map(row=>row.accuracy),[1,.75]);
  assert.deepEqual(report.boundary,{accepted:2,predicted:2,exact:1,unreachable:0,meanRings:.5});
  accepted.labels.fill(4);
  assert.equal(agreement(proposal,accepted).boundary.unreachable,2);
  assert.throws(()=>agreement(proposal,{...accepted,labels:[]}),/count/);
});

test("tint bits follow edits, exclude conflicts and pad only into empty gutters",()=>{
  const mesh={indices:[0,1,2,2,1,3],uv:[0,0,1,0,0,1,1,1]};
  const a=tintMask(mesh,[1,2],1,4), b=tintMask(mesh,[2,1],1,4);
  assert.equal(a.overlaps,0);
  assert.equal(a.texels+b.texels,16);
  assert.equal(a.bits.readUInt16LE()^b.bits.readUInt16LE(),65535);
  mesh.indices=[0,1,2,2,1,0];
  const conflict=tintMask(mesh,[1,2],1,4);
  assert.equal(conflict.overlaps,a.texels);
  assert.equal(conflict.texels,0);
  assert(tintMask(mesh,[1,1],1,4,1).texels>a.texels);
});

test("request diagnosis separates shared indices, extra finger weights, overlap and mask gaps",()=>{
  const mesh=pair(), labels=[2,3];
  mesh.bones.push("R_Mid2");
  const joints=new Uint8Array(24),weights=new Uint8Array(24);
  joints[1]=2;
  weights[1]=51;
  mesh.skin.push({joints,weights,scale:255});
  const bits=tintMask(mesh,labels,3,8,0).bits;
  const d=diagnose(mesh,labels,2,3,[0,1],bits,8);
  assert.equal(d.weighted,1);
  assert.equal(d.peak,.2);
  assert.equal(d.shared,0);
  assert.equal(d.overlap,0);
  assert.equal(d.selectedMissing,1);
  assert.equal(d.selectedMissed,1);
  assert(d.uncovered===d.total && d.total>0 && d.spill>0);
  mesh.indices.set([0,1,2],3);
  const stacked=diagnose(mesh,labels,2,3,[1],bits,8);
  assert.equal(stacked.shared,3);
  assert.equal(stacked.overlap,d.total);
  assert.equal(stacked.total,0);
  assert.equal(stacked.selectedMissed,0);
});
