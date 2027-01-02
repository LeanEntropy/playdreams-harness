import { execFileSync } from "node:child_process";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { previewSplit } from "../client/preview-split.js";
import { hash } from "node:crypto";
import { tintSnapshot } from "../server/manifest.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import assert from "node:assert/strict";
import { openJobs } from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
import { readFileSync,writeFileSync,mkdirSync,rmSync } from "node:fs";
import { join } from "node:path";
import { windowsRunner } from "../harness-patch/windows-runner.mjs";
import { suggestAtlas } from "../server/parts-atlas.mjs";
import { topology } from "../server/topology.mjs";
import { saveElements } from "../server/elements.mjs";
import { splitParts,mergeOpen } from "../server/split.mjs";

const [exe,path]=process.argv.slice(2),source=readFileSync(path);
const dir=makeTempDir("split-");
try {
  const id="hope",rev="r0-legacy",model=hash("sha256",source);
  const character=join(dir,id),base=join(character,"revs",rev);
  mkdirSync(base,{recursive:true});
  writeFileSync(join(character,"character.json"),JSON.stringify({schemaVersion:1,id,name:"Hope",
    role:"player",kind:"biped",sourceArtIds:[],workspaceRev:rev,tags:[]}));
  writeFileSync(join(base,"model.glb"),source);
  writeFileSync(join(base,"rev.json"),JSON.stringify({id:rev,parent:null,
    inputs:{script:"test",scriptHash:"sha256:"+model},outputs:{glb:"sha256:"+model}}));
  const ctx={blenderRun:windowsRunner(exe,dir),paths:{characters:dir,jobs:join(dir,"jobs")},
    generation:"test",isCurrent:g=>g==="test",sqlite:await loadSqlite()};
  const result=await suggestAtlas(ctx,source);
  const labelsSha=saveElements(character,topology(source),{previous:null,...result,initial:result.labels});
  await assert.rejects(splitParts(ctx,character,source,{labelsSha:"stale"}),/Stale/);
  const {glb,facts,masks,cuts}=await splitParts(ctx,character,source,{labelsSha});
  const merged=mergeOpen(source,glb,result.labels);
  assert.deepEqual(merged,source);
  if (process.argv.includes("--poses")) {
    const dest=join(dir,"merged.glb");
    writeFileSync(dest,merged);
    const log=execFileSync(exe,["--background","--factory-startup","--python-exit-code","1",
      "--python",join(import.meta.dirname,"parts-parity.py"),"--",join(base,"model.glb"),dest,dir],{encoding:"utf8"});
    assert.match(log,/PASS: semantic split merged/);
    console.log("Five merged poses identical");
  }
  const preview=Buffer.from(previewSplit(source.buffer.slice(source.byteOffset,source.byteOffset+source.length),result.labels));
  assert.deepEqual(mergeOpen(source,preview,result.labels),source);
  const bin=b=>b.subarray(28+b.readUInt32LE(12));
  assert.deepEqual(bin(preview),bin(glb));
  assert.equal(facts.skinned,1);
  assert.equal(facts.draws,7);
  assert.equal(facts.clips.length,7);
  assert.equal(masks.size,7);
  assert(!glb.includes("_CS_VID"));
  const jobs=openJobs(ctx);
  let record;
  try {
    const work=jobs.startSplit({id,rev,model,labelsSha});
    assert.throws(()=>jobs.start({}),/busy/);
    const completed=await work.completion;
    record=completed.record;
    assert.equal(record.state,"done",JSON.stringify(record));
    assert.deepEqual(completed.glb,glb);
  } finally { jobs.close(); }
  const target=join(character,"revs",".drafts",record.revision);
  const metadata=JSON.parse(readFileSync(join(target,"rev.json")));
  assert.equal(metadata.inputs.labelsSha,labelsSha);
  assert.deepEqual(readFileSync(join(target,"model.glb")),glb);
  const packed=readFileSync(join(target,"masks.bin"));
  assert.deepEqual(packed,Buffer.concat(metadata.parts.map(id=>masks.get(id).bits)));
  const intent=()=>writeFileSync(join(ctx.paths.jobs,record.id+".json"),JSON.stringify({...record,state:"registering"}));
  intent();
  const reopened=openJobs(ctx);
  try { assert.equal(reopened.status(record.id).state,"done"); } finally { reopened.close(); }
  packed[0]^=1;
  writeFileSync(join(target,"masks.bin"),packed);
  intent();
  assert.throws(()=>openJobs(ctx),/Changed revision/);
  console.log("Verified split registration, recovery and mask integrity",record.revision);
  // Synthetic manifest for adapter checks only. No grant or publication.
  const sha=hash("sha256",glb);
  const snapshot=tintSnapshot({glb,decision:"apr_"+"a".repeat(24),args:{
    character:"hope",revision:"r1-"+sha,outfitRev:sha,format:"uncompressed-v1",
    output:"sha256:"+sha,expectedManifest:null}});
  for (const [engine,profile] of [["web","web-three"],["godot","godot4"],["unity","unity"]]) {
    const {adapter}=selectExporter({config:{engine},paths:{exportRoots:{[profile]:join(dir,profile)}}});
    const files=await adapter.build(snapshot);
    const entry=JSON.parse(files.get("manifest.json")).characters.hope;
    assert.deepEqual(files.get(entry.files.default.path),glb);
    assert.deepEqual(entry.clips,facts.clips);
    console.log(profile,sha);
  }
  console.table(cuts);
  console.log(facts.triangles,facts.clips,[...masks].map(([id,m])=>[id,m.texels,m.overlaps]));
} finally { rmSync(dir,{recursive:true,force:true}); }
