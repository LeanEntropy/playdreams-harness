import assert from "node:assert/strict";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { readFileSync,rmSync } from "node:fs";
import { join } from "node:path";
import { windowsRunner,recoverWorkers } from "../harness-patch/windows-runner.mjs";
import { suggestAtlas,tintMask } from "../server/parts-atlas.mjs";
import { topology } from "../server/topology.mjs";
import { saveElements,currentElements } from "../server/elements.mjs";

const [exe,path]=process.argv.slice(2),bytes=readFileSync(path),topo=topology(bytes);
const root=makeTempDir("suggest-");
try {
  await recoverWorkers(root);
  const result=await suggestAtlas({blenderRun:windowsRunner(exe,root)},bytes);
  const {mesh,labels,summary,graph,elements}=result;
  assert.equal(labels.length,topo.faces);
  assert(summary.every(s=>s.count>0));
  saveElements(root,topo,{previous:null,...result});
  assert.deepEqual(currentElements(root,topo).labels,Buffer.from(labels));
  const {texels,overlaps}=tintMask(mesh,labels,elements.find(e=>e.id==="top").label);
  assert(texels>0 && texels<2048**2);
  console.log({summary,seams:graph.reduce((n,row)=>n+row.filter(e=>e.seam).length,0)/2,texels,overlaps});
} finally { rmSync(root,{recursive:true,force:true}); }
