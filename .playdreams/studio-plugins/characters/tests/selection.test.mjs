import { test } from "node:test";
import assert from "node:assert/strict";
import { brush,ring,lasso,inside } from "../client/selection.js";

const graph=[[1],[0,2],[1,3],[2],[]].map(row=>row.map(face=>({face})));
test("grow and shrink traverse just one ring",()=>{
  const selected=new Set([1,2]);
  assert.deepEqual(ring(graph,selected,true),new Set([0,1,2,3]));
  assert.deepEqual(ring(graph,selected,false),new Set());
  assert.equal(selected.size,2);
});
test("brush respects surface distance, hidden faces and disconnected layers",()=>{
  const centres=[0,1,2,1,0].map(x=>({x,distanceTo:p=>Math.abs(x-p.x)}));
  const paint=(radius,visible)=>[...brush(graph,centres,0,radius,new Set(visible))];
  assert.deepEqual(paint(2,[0,1,2,3,4]),[0,1,2]);
  assert.deepEqual(paint(5,[0,1,3,4]),[0,1]);
});
test("visible lasso scans the same concave polygon as through selection",()=>{
  const poly=[[-1,-1],[3,-1],[3,1],[1,1],[1,3],[-1,3]];
  const faces=lasso(poly,4,4,(x,y)=>x+4*y);
  assert.deepEqual([...faces],[0,1,2,4,8]);
  for (let i=0;i<16;i++) assert.equal(inside(poly,i%4+.5,Math.floor(i/4)+.5),faces.has(i));
});
