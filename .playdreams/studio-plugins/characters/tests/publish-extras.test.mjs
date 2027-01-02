import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { publishFixture } from "./publish-fixture.mjs";
import { planPublish, publishTint } from "../server/publish.mjs";
import { storeExtras } from "../server/publish-extras.mjs";
import { loadouts, sockets } from "../server/items.mjs";
import { faceClips } from "../server/poses.mjs";

const sha=bytes=>hash("sha256",bytes);
const lantern=readFileSync(new URL("../fixtures/lantern.glb",import.meta.url));
const approval="apr_"+"3".repeat(24);

// A reviewed tint of a rigged hero whose studio drafts hold a hand socket, a carry loadout with the
// packaged lantern and one saved face clip. No host publishExtras: the store is the only source.
async function saved(t) {
  const f=await publishFixture(t,"test","rigged");
  try { return await drafts(f); }
  catch (e) { f.ctx.localJobs.close(); throw e; }
}

// The fixture removes its temp dir in t.after; the job store must close first (Windows EPERM).
const closing=fn=>async t=>{
  const s=await saved(t);
  try { await fn(s); } finally { s.ctx.localJobs.close(); }
};

async function drafts(f) {
  const {ctx,root,model}=f, rev="r0-legacy";
  ctx.paths.items=join(root,"items-store");
  const dir=join(root,"hero","sockets");
  mkdirSync(dir);
  const seed=Buffer.from(JSON.stringify({rigHash:"sha256:"+model,parent:null,sockets:[
    {name:"hand_R",kind:"hand",bone:"Hand",pos:[0,0.1,0],quat:[0,0,0,1],scale:[1,1,1]}]}));
  writeFileSync(join(dir,sha(seed)+".json"),seed);
  const set=await sockets(root,"hero",rev,model);
  assert.ok(set,"the seeded socket set reads back");
  const row=await loadouts(ctx.paths,"hero",rev,model,{name:"Lantern walk",mode:"carry",socketSetSha:set.socketSetSha},()=>true);
  assert.ok(row?.loadoutRev,"the carry loadout saves");
  const face={paths:{characters:root},generation:"test",canWrite:()=>true,readJson:req=>req};
  const query=new URLSearchParams({id:"hero",rev,sha:model});
  const keys=[0,1].map(time=>({time,weights:{},head:{tilt:0,nod:10*time,turn:0}}));
  assert.ok(await faceClips(face,query,{previous:null,name:"Blink",dur:1,keys,visemes:[],blinks:[.5]}));
  return {...f,rev,set,row};
}

test("the plan freezes the saved sockets, loadout, item and face clip", closing(async s => {
  assert.equal(s.ctx.publishExtras,undefined);
  const plan=planPublish(s.ctx,undefined,s.input);
  assert.match(plan.extrasSha256,/^[0-9a-f]{64}$/,"the store's drafts join the plan");
  const extras=storeExtras(s.ctx,"hero",{parent:s.rev,inputs:{glb:"sha256:"+s.model}});
  assert.deepEqual(extras.sockets,{hand_R:{bone:"Hand",pos:[0,0.1,0],quat:[0,0,0,1]}});
  assert.deepEqual(extras.loadouts,{"Lantern walk":{mode:"carry",
    items:[{socket:"hand_R",item:"lantern",itemRev:s.row.items[0].itemRev}]}});
  assert.equal(extras.items.length,1);
  assert.equal(extras.items[0].id,"lantern");
  assert.ok(Buffer.from(extras.items[0].glb).equals(lantern));
  assert.deepEqual(extras.items[0].license,{id:"CC0-1.0",source:"blender/lantern.py",author:"PlayDreams"});
  assert.deepEqual(extras.faceClips.map(c=>[c.name,c.dur]),[["Blink",1]]);
  assert.equal(JSON.parse(Buffer.from(extras.faceClips[0].bytes)).keys.length,2,"the clip carries its resolved keys");
  assert.equal(extras.springs,undefined,"a tint of the legacy revision has no spring draft");
  assert.equal(extras.eyeAtlas,undefined);

  // Moving the socket supersedes the loadout drafted on the old set: the frozen plan no longer holds.
  await sockets(s.root,"hero",s.rev,s.model,{previous:s.set.socketSetSha,pos:[0,0.2,0],quat:[0,0,0,1]},()=>true);
  assert.notEqual(planPublish(s.ctx,undefined,s.input).extrasSha256,plan.extrasSha256);
  await assert.rejects(publishTint(s.ctx,plan,approval),{code:"PLAN_CHANGED"});
}));

test("an approved publish installs the item GLB and writes the v2 extras into the manifest", closing(async s => {
  const plan=planPublish(s.ctx,undefined,s.input);
  const out=await publishTint(s.ctx,plan,approval);
  assert.equal(out.status,"published");
  const manifest=JSON.parse(readFileSync(s.manifest));
  assert.equal(manifest.schemaVersion,2);
  const entry=manifest.characters.hero;
  assert.deepEqual(entry.sockets,{hand_R:{bone:"Hand",pos:[0,0.1,0],quat:[0,0,0,1]}});
  assert.deepEqual(Object.keys(entry.loadouts),["Lantern walk"]);
  const item=manifest.items.lantern;
  assert.equal(item.rev,s.row.items[0].itemRev);
  assert.ok(readFileSync(join(s.root,"export",item.path)).equals(lantern),"the item GLB is installed");
  const [clip]=entry.faceClips;
  assert.equal(clip.name,"Blink");
  assert.equal(sha(readFileSync(join(s.root,"export",clip.path))),clip.sha256);
}));

// Sol review 2026-12-20 S5: a store item is schema-valid with matching bytes, but is not the packaged
// sample its id names (plugin.json pins fixtures/<id>.glb). Every reference is rewritten to agree.
function tamperItem(s) {
  const dir=join(s.ctx.paths.items,"lantern");
  const item=JSON.parse(readFileSync(join(dir,"item.json")));
  const glb=Buffer.concat([lantern,Buffer.alloc(4)]);
  const metadata=Buffer.from(JSON.stringify({...item,sha256:sha(glb)}));
  writeFileSync(join(dir,"model.glb"),glb);
  writeFileSync(join(dir,"item.json"),metadata);
  const loadoutDir=join(s.root,"hero","loadouts");
  for (const file of readdirSync(loadoutDir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))) {
    const row=JSON.parse(readFileSync(join(loadoutDir,file)));
    row.items=row.items.map(i=>({...i,itemRev:"sha256:"+sha(metadata)}));
    const bytes=Buffer.from(JSON.stringify(row));
    rmSync(join(loadoutDir,file));
    writeFileSync(join(loadoutDir,sha(bytes)+".json"),bytes);
  }
}

test("an item that is not its packaged sample pin is refused at freeze", closing(async s => {
  tamperItem(s);
  assert.throws(()=>planPublish(s.ctx,undefined,s.input),/Character publish unavailable/);
}));

test("an item that drifts from its packaged pin after the plan is refused PLAN_CHANGED at commit", closing(async s => {
  const plan=planPublish(s.ctx,undefined,s.input);
  tamperItem(s);
  await assert.rejects(publishTint(s.ctx,plan,approval),{code:"PLAN_CHANGED",status:409});
  assert.equal(existsSync(s.manifest),false,"nothing is published");
}));

test("a character with no saved drafts publishes without extras", async t => {
  const f=await publishFixture(t);
  try { assert.equal(planPublish(f.ctx,undefined,f.input).extrasSha256,null); }
  finally { f.ctx.localJobs.close(); }
});

test("springs come from the rig revision's saved spring draft", t => {
  const root=join(process.env.TEMP ?? "/tmp","pd-extras-"+process.pid+"-"+Date.now());
  t.after(()=>import("node:fs").then(fs=>fs.rmSync(root,{recursive:true,force:true})));
  const parent="r1-"+"a".repeat(64), glb="sha256:"+"b".repeat(64), drafts=join(root,"hero","revs",".drafts");
  mkdirSync(drafts,{recursive:true});
  const settings={joints:["Tail1","Tail2","Tail3"],lengths:[.1,.1,.1],stiffness:900,damping:32,gravity:2,
    strandRadius:.01,colliders:[{bone:"Hips",offset:[0,.1,0],radius:.05}]};
  const body={parent,glb,createdAt:"2026-12-20T00:00:00.000Z",settings};
  const id="r2-"+sha(JSON.stringify(body));
  writeFileSync(join(drafts,id+".json"),JSON.stringify({id,...body}));
  writeFileSync(join(drafts,parent+".spring"),id);
  const ctx={paths:{characters:root}};
  assert.deepEqual(storeExtras(ctx,"hero",{parent,inputs:{glb}}),{springs:[{chain:["Tail1","Tail2","Tail3"],
    stiffness:900,damping:32,gravity:[0,-2,0],radius:.01,colliders:[{bone:"Hips",radius:.05,offset:[0,.1,0]}]}]});
  assert.equal(storeExtras(ctx,"hero",{parent,inputs:{glb:"sha256:"+"c".repeat(64)}}),null,"a spring for another model is not this one's");
  writeFileSync(join(drafts,id+".json"),JSON.stringify({id,...body,createdAt:"changed"}));
  assert.throws(()=>storeExtras(ctx,"hero",{parent,inputs:{glb}}),"a tampered spring draft refuses the publish");
});
