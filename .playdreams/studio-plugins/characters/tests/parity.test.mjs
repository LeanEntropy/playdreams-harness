// Studio parity (plan 2026-12-20 Task 8): every Characters-page write has an MCP tool that runs the
// same server writer with the same compare-and-swap. char_draft kinds read back through the page's
// own GET route; char_job actions reach the page's own job route and the Blender runner's script.
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { exportFox, fixture } from "./builders.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { register, startLocalJobs } from "../plugin.mjs";
import { defaults } from "../server/rig-map.mjs";
import { registration, setup } from "./publish-fixture.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
import rev from "../fixtures/fox/revs/r0-legacy/rev.json" with {type:"json"};

const PAGE={type:"human",name:"studio-ui",via:"studio-ui"};
// Replace a revision's model and pin it in rev.json; returns the model digest.
function install(folder,glb) {
  const model=hash("sha256",glb);
  writeFileSync(join(folder,"model.glb"),glb);
  writeFileSync(join(folder,"rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
    inputs:{script:"test",scriptHash:"sha256:"+model},outputs:{glb:"sha256:"+model}}));
  return model;
}
// A skinned two-face quad: the smallest model a split can cut into two elements.
function quad() {
  const bin=Buffer.alloc(124);
  [[0,0,0],[1,0,0],[0,1,0],[1,1,0]].forEach((v,i)=>v.forEach((x,j)=>bin.writeFloatLE(x,i*12+j*4)));
  [[0,0],[1,0],[0,1],[1,1]].forEach((v,i)=>v.forEach((x,j)=>bin.writeFloatLE(x,48+i*8+j*4)));
  [0,1,2,2,1,3].forEach((x,i)=>bin.writeUInt16LE(x,80+i*2));
  for (let i=0;i<4;i++) bin[108+i*4]=255;
  return fixture({animations:undefined,skins:[{joints:[1]}],scene:0,nodes:[{mesh:0,skin:0},{}],
    bufferViews:[[0,48],[48,32],[80,12],[92,16],[108,16]].map(([byteOffset,byteLength])=>({buffer:0,byteOffset,byteLength})),
    meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1,JOINTS_0:3,WEIGHTS_0:4},indices:2}]}],
    accessors:[{count:4,type:"VEC3",componentType:5126,bufferView:0,min:[0,0,0],max:[1,1,0]},
      {count:4,type:"VEC2",componentType:5126,bufferView:1},{count:6,type:"SCALAR",componentType:5123,bufferView:2},
      {count:4,type:"VEC4",componentType:5121,bufferView:3},
      {count:4,type:"VEC4",componentType:5121,bufferView:4,normalized:true}]},bin);
}
function fox(t,items=false) {
  const root=makeTempDir("parity-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const characters=join(root,"characters");
  mkdirSync(characters);
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(characters,"fox"),{recursive:true});
  const modelRev=structuredClone(rev), folder=join(characters,"fox","revs",modelRev.id);
  if (items) {
    const source=exportFox(readFileSync(join(folder,"model.glb")));
    modelRev.outputs.glb="sha256:"+hash("sha256",source);
    writeFileSync(join(folder,"model.glb"),source);
    writeFileSync(join(folder,"rev.json"),JSON.stringify(modelRev));
  }
  const sha=modelRev.outputs.glb.slice(7);
  const paths={characters,items:join(root,"items")};
  const tool={},get={};
  register({paths,canWrite:()=>true,mcp:{bind:(k,f)=>tool[k]=f}});
  register({paths,generation:"g",auth:{checkRequest:()=>({ok:true})},canWrite:()=>true,readJson:r=>r.body,
    routes:{get:(k,f)=>get[k]=f,post(){}}});
  const seed=JSON.stringify({rigHash:modelRev.outputs.glb,parent:null,sockets:[{kind:"hand",name:"hand_R",bone:"Body",
    pos:items?[.02,.07,-.03]:[0,0,0],quat:items?[0,.6,0,.8]:[0,0,0,1],scale:[1,1,1]}]});
  mkdirSync(join(characters,"fox","sockets"));
  writeFileSync(join(characters,"fox","sockets",hash("sha256",seed)+".json"),seed);
  const q=extra=>new URLSearchParams({id:"fox",rev:modelRev.id,sha,...extra});
  const draft=(kind,payload)=>tool.char_draft({id:"fox",kind,payload:{rev:modelRev.id,...payload}});
  return {tool,get,q,sha,draft,seed:"sha256:"+hash("sha256",seed)};
}

test("char_draft sockets and loadout run the route writers and read back through the page's GET",async t=>{
  const {get,q,sha,draft,seed}=fox(t,true);
  await assert.rejects(draft("sockets",{sha,previous:"sha256:"+"0".repeat(64),pos:[.1,.2,0],quat:[1,0,0,0]}));
  await assert.rejects(draft("sockets",{sha,previous:seed,pos:[.1,.2,0],quat:[1,0,0,0],mode:"carry"}));
  const saved=await draft("sockets",{sha,previous:seed,pos:[.02,.07,-.03],quat:[0,.6,0,.8]});
  assert.equal(saved.parent,seed);
  assert.equal((await get.sockets({},q())).socketSetSha,saved.socketSetSha);
  await assert.rejects(draft("loadout",{sha,previous:seed,name:"Night",mode:"carry"}),/changed/);
  const night=await draft("loadout",{sha,previous:saved.socketSetSha,name:"Night",mode:"carry"});
  const {loadouts}=await get.loadouts({},q());
  assert.deepEqual(loadouts.map(l=>l.loadoutRev),[night.loadoutRev]);
});

test("char_draft rig-map and events keep the route's previous-digest compare and swap",async t=>{
  const {get,q,sha,draft}=fox(t);
  const report=await get.validate({},new URLSearchParams({id:"fox",rev:"r0-legacy"}));
  const map={...defaults(report),allowed:[report.unusedWarnings[0]]};
  const first=await draft("rig-map",{previous:"",map});
  assert.equal((await get.validate({},new URLSearchParams({id:"fox",rev:"r0-legacy"}))).mapSha,first.mapSha);
  await assert.rejects(draft("rig-map",{previous:"",map}));
  const {record}=await get.events({},q({clip:"0"}));
  record.events=[{name:"footL",seconds:.1}];
  const saved=await draft("events",{sha,previous:"",clip:0,record});
  const back=await get.events({},q({clip:"0"}));
  assert.deepEqual([back.previous,back.record],[saved.previous,record]);
  await assert.rejects(draft("events",{sha,previous:"",clip:0,record}));
  await assert.rejects(draft("events",{sha,previous:saved.previous,clip:0,record,map}));
});

test("char_draft elements saves the labels the page's GET elements reads back",async t=>{
  const {root,args}=setup(t,"skinned");
  const {model:sha,rev:modelRev}=args().payload;
  const tool={},get={},paths={characters:root};
  register({paths,canWrite:()=>true,mcp:{bind:(k,f)=>tool[k]=f}});
  register({paths,generation:"g",auth:{checkRequest:()=>({ok:true})},routes:{get:(k,f)=>get[k]=f}});
  const q=new URLSearchParams({id:"hero",rev:modelRev,sha});
  const view=await get.elements({},q);
  assert.equal(view?.previous,null,"the skinned hero triangle has one primitive and no labels yet");
  const labels=Array(view.faces).fill(5);
  const save=previous=>tool.char_draft({id:"hero",kind:"elements",
    payload:{rev:modelRev,sha,previous,topoHash:view.topoHash,labels,initial:labels}});
  const first=await save("");
  assert.equal((await get.elements({},q)).previous,first.labelsSha);
  await assert.rejects(save(""));
});

// A real job owner whose Blender runner records each script name and fails the job.
async function jobHost(ctx) {
  const names=[];
  Object.assign(ctx,{recoverWorkers:async()=>{},canWrite:()=>true,jobActor:()=>PAGE,trustedTint:()=>true,
    trustedRig:()=>true,trustedSplit:()=>true,blenderRun(name){ names.push(name); throw Error("stub"); }});
  ctx.localJobs=await startLocalJobs(ctx);
  const tool={};
  register({...ctx,mcp:{bind:(k,f)=>tool[k]=f}});
  const run=async(id,action,params)=>{
    const job=await tool.char_job({id,action,params});
    assert.equal(job.action,action);
    while (ctx.localJobs.dispatch(ctx,{},"job-status",{id:job.id}).state==="running") await new Promise(r=>setTimeout(r,5));
    return ctx.localJobs.dispatch(ctx,{},"job-status",{id:job.id});
  };
  return {names,tool,run,close:()=>ctx.localJobs.shutdown()};
}

test("char_job bake_tint and render start the page's jobs and run their Blender scripts",async t=>{
  const {pins,ctx}=await registration(t);
  const {names,tool,run,close}=await jobHost(ctx);
  const {id,outfitRev,...input}=pins;
  assert.equal((await run(id,"bake_tint",{...input,outfitRev})).state,"failed");
  assert.equal((await run(id,"render",input)).state,"failed");
  assert.deepEqual(names,["bake_tint","render"]);
  // Fields of another action, a missing pin or an unknown action never start a job.
  await assert.rejects(tool.char_job({id,action:"render",params:{...input,outfitRev}}),/unavailable/);
  await assert.rejects(tool.char_job({id,action:"render",params:{...input,uvHash:undefined}}),/unavailable/);
  await assert.rejects(tool.char_job({id,action:"script",params:input}),/unavailable/);
  await assert.rejects(tool.char_job({id,action:"spring",params:{job:"j-"+"0".repeat(32),settings:{},rev:input.rev}}),/unavailable/);
  assert.deepEqual(names,["bake_tint","render"]);
  await close();
});

test("char_job edit_rig runs the edit_rig script on the page's rig route",async t=>{
  const characters=makeTempDir("parity-rig-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(characters,"fox"),{recursive:true});
  const base=join(characters,"fox","revs","r0-legacy");
  const raw=readFileSync(join(base,"model.glb")),end=20+raw.readUInt32LE(12),doc=JSON.parse(raw.subarray(20,end));
  delete doc.skins[0].skeleton;
  const model=install(base,fixture(doc,raw.subarray(end+8)));
  const ctx={paths:{characters,jobs:join(characters,"jobs")},generation:"a",isCurrent:()=>true,sqlite:await loadSqlite()};
  const {names,tool,run,close}=await jobHost(ctx);
  const pin="a".repeat(64);
  const params={rev:"r0-legacy",model,mask:pin,uvHash:pin,edit:{op:"rename",from:"Tail1",to:"TailBase"}};
  assert.equal((await run("fox","edit_rig",params)).state,"failed");
  assert.deepEqual(names,["edit_rig"]);
  ctx.trustedRig=()=>false;
  await assert.rejects(tool.char_job({id:"fox",action:"edit_rig",params}),/unavailable/);
  await close();
});

test("char_job split_parts runs split_parts on saved element labels, only on a host that trusts splits",async t=>{
  const {root}=setup(t,"skinned");
  const model=install(join(root,"hero","revs","r0-legacy"),quad()), rev="r0-legacy";
  const ctx={paths:{characters:root,jobs:join(root,"jobs")},generation:"s",isCurrent:()=>true,sqlite:await loadSqlite()};
  const {names,tool,run,close}=await jobHost(ctx);
  const get={};
  register({paths:ctx.paths,generation:"s",auth:{checkRequest:()=>({ok:true})},routes:{get:(k,f)=>get[k]=f}});
  const view=await get.elements({},new URLSearchParams({id:"hero",rev,sha:model}));
  const labels=[5,3];
  const {labelsSha}=await tool.char_draft({id:"hero",kind:"elements",
    payload:{rev,sha:model,previous:"",topoHash:view.topoHash,labels,initial:labels}});
  const params={rev,model,labelsSha};
  assert.equal((await run("hero","split_parts",params)).state,"failed");
  assert.deepEqual(names,["split_parts"]);
  ctx.trustedSplit=undefined;
  await assert.rejects(tool.char_job({id:"hero",action:"split_parts",params}),/unavailable/);
  await close();
});

test("char_job spring calls the page's job-spring route only for the named character's job",async()=>{
  const calls=[];
  const localJobs={dispatch(_ctx,_req,route,args){ calls.push([route,args]); return route==="job-status" ? {char:"hero"} : {ok:true}; }};
  const tool={};
  register({paths:{characters:"x"},canWrite:()=>true,localJobs,mcp:{bind:(k,f)=>tool[k]=f}});
  const settings={joints:["a","b","c"],lengths:[.1,.1,.1],stiffness:800,damping:20,gravity:1};
  const job="j-"+"1".repeat(32);
  assert.deepEqual(await tool.char_job({id:"hero",action:"spring",params:{job,settings}}),{ok:true});
  assert.deepEqual(calls,[["job-status",{id:job}],["job-spring",{id:job,settings}]]);
  await assert.rejects(tool.char_job({id:"other",action:"spring",params:{job,settings}}));
  assert.equal(calls.at(-1)[0],"job-status");
});
