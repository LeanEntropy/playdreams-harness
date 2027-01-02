import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { register } from "../plugin.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import { geometry } from "../server/inspect.mjs";
import { atlasFixture, fixture, splitHeadFixture } from "./builders.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { library } from "../server/library.mjs";
import { inspectGlb } from "../server/inspect.mjs";


test("metadata rejects URI references, malformed containers and excessive counts", () => {
  for (const data of [fixture({images:[{uri:"file:///x"}]}),fixture({buffers:[{uri:"x",byteLength:36}]}),
    fixture().subarray(0,100),fixture({accessors:[{type:"VEC3",count:3000000}]})])
    assert.throws(() => inspectGlb(data));
});

test("preview rejects out-of-range buffers, cycles, sparse data and excessive image dimensions", () => {
  for (const patch of [
    {bufferViews:[{buffer:0,byteOffset:1,byteLength:36}]},
    {nodes:[{mesh:0,children:[0]},{}]},
    {extensions:{unknown:{}}},
    {accessors:[{count:3,type:"VEC3",componentType:5126,bufferView:0,sparse:{count:1}}]},
    {textures:Array(17).fill({source:0})},
  ]) assert.throws(() => inspectGlb(fixture(patch)));
  const png = fixture({images:[{mimeType:"image/png",bufferView:0}]});
  Buffer.from("89504e470d0a1a0a0000000d494844520000100100000001","hex").copy(png,png.length-36);
  assert.throws(() => inspectGlb(png));
  const nan = fixture();
  nan.writeFloatLE(NaN,nan.length-4);
  assert.throws(() => inspectGlb(nan));
});

test("server-owned ids, digest checks, invalid records and junctions", async t => {
  const root = makeTempDir("cs-");
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = join(root,"hero"), rev = join(dir,"revs","r0-legacy");
  mkdirSync(rev,{recursive:true});
  const data = fixture();
  const digest = "sha256:"+hash("sha256",data);
  const record = {schemaVersion:1,id:"hero",name:"Hero",role:"player",kind:"biped",
    tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"};
  const save = obj => writeFileSync(join(dir,"character.json"),JSON.stringify(obj));
  save(record);
  writeFileSync(join(rev,"rev.json"),JSON.stringify({id:record.workspaceRev,parent:null,
    inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
  writeFileSync(join(rev,"model.glb"),data);
  symlinkSync(dir,join(root,"alias"),"junction");
  const { characters,skipped } = await library(root);
  assert.equal(skipped,1);
  assert.deepEqual(characters[0].stats,{meshes:1,skinned:0,draws:1,materials:1,maxInfluences:0,textures:[],joints:0,vertices:3,triangles:1,clips:["Walk"],bytes:data.length});
  const handlers = {};
  let grant;
  const bind = (name,fn) => { handlers[name] = fn; };
  register({paths:{characters:root},routes:{get:bind,post:bind},
    auth:{checkRequest:req => ({ok:req.allowed})},tickets:{
      mint(pathId,sha,scope) { grant = {pathId,sha,...scope}; return "valid"; },
      read(value) { return value === "valid" ? grant : null; }
    }});
  const req = {allowed:true,headers:{"x-project-ticket":"valid"}};
  const query = new URLSearchParams({id:"hero",rev:record.workspaceRev,sha:digest.slice(7)});
  const preview=handlers["export-preview"];
  assert.throws(()=>preview({},query),/Access denied/);
  assert.equal(await preview(req,new URLSearchParams({...Object.fromEntries(query),sha:"wrong"})),null);
  assert.deepEqual((await preview(req,query)).profiles.map(p=>p.name),["Web","Godot 4","Unity"]);
  await assert.rejects(handlers.ticket({},query),/Access denied/);
  assert.equal(await handlers.model(req,query),null);
  assert.equal((await handlers.ticket(req,query)).ticket,"valid");
  assert.deepEqual(await handlers.model(req,query),data);
  assert.equal(await handlers.model({...req,headers:{}},query),null);
  assert.equal(await handlers.ticket(req,new URLSearchParams("id=../hero&rev=r0-legacy")),null);
  writeFileSync(join(rev,"model.glb"),fixture({animations:[]}));
  assert.equal(await handlers.model(req,query),null);
  assert.match((await library(root)).characters[0].issue,/changed/);
  for (const bad of [{id:"other"},{workspaceRev:"../other"},{stage:"in-game"}]) {
    save({...record,...bad});
    assert.deepEqual((await library(root)).characters,[]);
  }
  await assert.rejects(library(join(root,"alias")));
});

import {facePoses,faceClips} from "../server/poses.mjs";
import {readFileSync} from "node:fs";
test("face library pins immutable poses, checks model, edit permission and pointer version",async t=>{
  const root=makeTempDir("poses-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,"hero"),rev=join(dir,"revs","r0-legacy");
  mkdirSync(rev,{recursive:true});
  const data=fixture(),sha=hash("sha256",data),digest="sha256:"+sha;
  writeFileSync(join(dir,"character.json"),JSON.stringify({schemaVersion:1,id:"hero",name:"Hero",
    role:"player",kind:"biped",tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"}));
  writeFileSync(join(rev,"rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
    inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
  writeFileSync(join(rev,"model.glb"),data);
  const ctx={paths:{characters:root},generation:"test",canWrite:()=>true,readJson:req=>req};
  const query=new URLSearchParams({id:"hero",rev:"r0-legacy",sha});
  const pose={name:"Wry",from:"manual",weights:{mouthSmileLeft:.7},head:{tilt:5,nod:0,turn:0},tags:["cozy"]};
  const edit={pose,image:"data:image/jpeg;base64,/9j/AA==",replace:null,previous:null};
  assert.equal(await facePoses({...ctx,canWrite:()=>false},query,edit),null);
  assert.equal(await facePoses(ctx,query,{...edit,pose:{...pose,weights:{wrong:1}}}),null);
  const saved=await facePoses(ctx,query,edit);
  assert.deepEqual(await facePoses(ctx,query),saved);
  assert.equal(await facePoses(ctx,query,edit),null);
  const replace=saved.poses[0].key;
  const next=await facePoses(ctx,query,{...edit,previous:saved.previous,replace,pose:{...pose,name:"Smirk"}});
  assert.equal(next.poses.length,1);
  assert.notEqual(next.poses[0].key,replace);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"face","poses",replace+".json"))),pose);
  query.set("sha","0".repeat(64));
  assert.equal(await facePoses(ctx,query),null);
});

test("face clips pin snapshots, validate cue timing and restore eased layers",async t=>{
  const root=makeTempDir("poses-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,"hero"),rev=join(dir,"revs","r0-legacy");
  mkdirSync(rev,{recursive:true});
  const data=splitHeadFixture(g=>{
    const mesh=g.meshes[1];
    mesh.extras.targetNames=["eyeBlinkLeft","jawOpen"];
    mesh.primitives[0].targets.push({...mesh.primitives[0].targets[0]});
    g.animations=g.animations.filter(a=>!a.channels.some(c=>c.target.path==="weights"));
  },true),sha=hash("sha256",data),digest="sha256:"+sha;
  writeFileSync(join(dir,"character.json"),JSON.stringify({schemaVersion:1,id:"hero",name:"Hero",
    role:"player",kind:"biped",tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"}));
  writeFileSync(join(rev,"rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
    inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
  writeFileSync(join(rev,"model.glb"),data);
  const ctx={paths:{characters:root},generation:"test",canWrite:()=>true,readJson:req=>req};
  const query=new URLSearchParams({id:"hero",rev:"r0-legacy",sha});
  const pose={name:"Wry",from:"manual",weights:{mouthSmileLeft:.7},head:{tilt:5,nod:0,turn:0},tags:["cozy"]};

  const {layerPose,samplePose}=await import("../client/face.js");
  const keys=[0,2].map(time=>({time,head:pose.head,weights:{jawOpen:time/4,eyeBlinkLeft:0}}));
  const edit={previous:null,name:"Hello",keys,visemes:[[1,"aa"]],blinks:[.5,2]};
  assert.equal(await faceClips({...ctx,canWrite:()=>false},query,edit),null);
  for (const change of [{keys:[...keys].reverse()},{blinks:[1,1]},{visemes:[[1,"unknown"]]},{blinks:[4.01]}])
    assert.equal(await faceClips(ctx,query,{...edit,...change}),null);
  const saved=await faceClips(ctx,query,edit);
  assert.deepEqual(await faceClips(ctx,query),saved);
  assert.equal(await faceClips(ctx,query,{...edit,name:"Stale"}),null);
  const capture={device:"webcam",channels:["eyeBlinkLeft","eyeBlinkRight"],
    samples:Array.from({length:301},(_,i)=>[Math.round(i*1000/30),i===240?1:0,0])};
  const long={...edit,name:"Wink",dur:10,previous:saved.previous,capture};
  for (const patch of [{samples:[[0,1,0],[0,0,0]]},{samples:[[10001,0,1]]},{samples:[[0,2,0]]},
      {channels:["tongueOut","jawOpen"]},{channels:["jawOpen","jawOpen"]},{image:"forbidden"}])
    assert.equal(await faceClips(ctx,query,{...long,capture:{...capture,...patch}}),null);
  assert.equal(await faceClips(ctx,query,{...long,dur:9}),null);
  const library=await faceClips(ctx,query,long);
  query.set("clip",library.clips[1].key);
  const wink=await faceClips(ctx,query);
  assert.deepEqual(wink.clip.capture,capture);
  const sample=t=>layerPose({weights:{eyeBlinkLeft:0,eyeBlinkRight:0}},
    {capture:wink.clip.capture,visemes:[],blinks:[]},t).weights;
  assert.deepEqual(sample(8),{eyeBlinkLeft:1,eyeBlinkRight:0});
  assert.ok(Math.abs(sample(8.01).eyeBlinkLeft-23/33)<1e-9);
  assert.equal(sample(10).eyeBlinkLeft,0);
  const before=geometry(data).g;
  const omissions={blinks:["eyeBlinkRight"],visemes:["mouthLowerDownLeft","mouthLowerDownRight"],
    capture:["eyeBlinkRight"]};
  const bin=bytes=>bytes.subarray(28+bytes.readUInt32LE(12));
  let first;
  for (const profile of ["web-three","godot4","unity"]) {
    const {adapter}=selectExporter({paths:{exportRoots:{[profile]:root}}},undefined,profile);
    const result=await adapter.buildFace(ctx,query);
    const {glb}=result,{g,data:streams}=geometry(glb);
    assert.equal(result.headOffsetOmitted,false);
    assert.equal(g.extras.headOffset.node,3);
    assert.equal(g.extras.headOffset.frames.length,1001);
    assert.equal(result.model,sha);
    assert.deepEqual(result.omittedChannels,omissions);
    assert.equal(result.clip,library.clips[1].key);
    assert.equal(result.sha256,hash("sha256",glb));
    first??=glb;
    assert.deepEqual(glb,first);
    assert.deepEqual(bin(glb).subarray(0,bin(data).length),bin(data));
    assert.deepEqual(g.nodes,before.nodes);
    assert.deepEqual(g.skins,before.skins);
    assert.deepEqual(g.animations.slice(0,-1),before.animations);
    assert.deepEqual(g.accessors.slice(0,-2),before.accessors);
    assert.deepEqual(g.bufferViews.slice(0,-2),before.bufferViews);
    const animation=g.animations.at(-1);
    assert.equal(animation.name,"Wink");
    assert.deepEqual(animation.channels,[{sampler:0,target:{node:2,path:"weights"}}]);
    const {input,output}=animation.samplers[0];
    assert.equal(streams[input].length,1001);
    assert.equal(streams[input][1000],10);
    assert.equal(streams[output].length,2002);
    assert.equal(streams[output][1600],1);
    assert.equal(streams[output][1601],.5);
    assert.equal(streams[output][100],1);
    assert.equal(streams[output][101],.078125);
    assert.equal(streams[output][201],1);
  }
  await t.test("MCP shares both libraries and stages an immutable face draft",async()=>{
    const api={};
    let allowed=false;
    register({...ctx,canWrite:()=>allowed,mcp:{bind:(name,fn)=>api[name]=fn}});
    const model={id:"hero",rev:"r0-legacy"},pins={...model,sha};
    const info=await api.char_face_info(model);
    assert.equal(info.sha,sha);
    assert.deepEqual(info.supported.sort(),["eyeBlinkLeft","jawOpen"]);
    const poses=args=>api.char_face_pose({...pins,...args});
    const clips=args=>api.char_face_clip({...pins,...args});
    const a={...pose,weights:keys[0].weights},b={...pose,name:"Jaw",weights:keys[1].weights};
    const save={op:"save",pose:a,image:"data:image/jpeg;base64,/9j/AA==",previous:""};
    await assert.rejects(poses(save));
    await assert.rejects(clips({op:"export",key:library.clips[1].key}));
    allowed=true;
    const one=await poses(save);
    await assert.rejects(poses({...save,pose:b}));
    const two=await poses({...save,pose:b,previous:one.previous});
    assert.deepEqual(await poses({op:"list"}),two);
    const [{key},{key:second}]=two.poses;
    assert.deepEqual(await poses({op:"load",key}),a);
    assert.equal((await poses({op:"mix",key,second,amount:.5})).weights.jawOpen,.25);
    const list=await clips({op:"list"});
    assert.deepEqual(list.clips,library.clips);
    const create={op:"save",previous:list.previous,clip:{keys,dur:4,name:"Talk",visemes:[{time:1,name:"aa"}],blinks:edit.blinks}};
    const added=await clips(create);
    assert.deepEqual((await faceClips(ctx,new URLSearchParams(pins))).clips,added.clips);
    await assert.rejects(clips({...create,previous:added.previous,clip:{...create.clip,name:"Bad",blinks:[5]}}));
    const request={op:"export",key:list.clips[1].key};
    await assert.rejects(clips({...request,sha:"0".repeat(64)}));
    const result=await clips(request);
    assert.deepEqual(await clips(request),result);
    assert.deepEqual(result.omittedChannels,omissions);
    const manual=await clips({op:"export",key:added.clips.at(-1).key});
    assert.deepEqual(manual.omittedChannels,{...omissions,capture:[]});
    assert.equal(result.headOffsetOmitted,false);
    assert.equal(result.path,"face/exports/"+hash("sha256",first)+".glb");
    assert.deepEqual(readFileSync(join(dir,result.path)),first);
    assert.deepEqual(readFileSync(join(rev,"model.glb")),data);
  });
  query.set("clip",saved.clips[0].key);
  const take=await faceClips(ctx,query);
  assert.deepEqual(take.keys,keys);
  const cues={visemes:take.clip.visemes.map(([time,name])=>({time,name})),blinks:take.clip.blinks.map(time=>({time}))};
  const at=t=>layerPose(samplePose(take.keys,t),cues,t);
  assert.equal(at(.5).weights.eyeBlinkLeft,1);
  assert.equal(at(.5).weights.jawOpen,.078125);
  assert.equal(at(1).weights.jawOpen,1);
  writeFileSync(join(dir,"face","poses",take.clip.poses[0][1]+".json"),JSON.stringify(pose));
  await assert.rejects(faceClips(ctx,query),/Invalid clip pose/);
});

import { bakeFace } from "../server/exporters/face.mjs";
import { eyeAtlasPlayback } from "../client/eye-atlas.js";
import { eyeAtlasDriver } from "../client/face.js";
test("Low drafts carry independent lids and timed blinks on the bound node across profiles",async t=>{
  const root=makeTempDir("atlas-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,"hero"),rev=join(dir,"revs","r0-legacy");
  mkdirSync(rev,{recursive:true});
  const data=atlasFixture(),sha=hash("sha256",data),digest="sha256:"+sha;
  writeFileSync(join(dir,"character.json"),JSON.stringify({schemaVersion:1,id:"hero",name:"Hero",
    role:"player",kind:"biped",tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"}));
  writeFileSync(join(rev,"rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
    inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
  writeFileSync(join(rev,"model.glb"),data);
  const ctx={paths:{characters:root},generation:"test",canWrite:()=>true,readJson:req=>req};
  const query=new URLSearchParams({id:"hero",rev:"r0-legacy",sha});
  const keys=[{time:0,weights:{},head:{nod:10,turn:0,tilt:0}}];
  const capture={device:"webcam",channels:["eyeBlinkLeft","eyeBlinkRight","jawOpen"],
    samples:[[0,0,0,0],[200,1,0,0],[400,0,0,0],[600,0,1,0],[800,0,0,0]]};
  const edit={previous:null,name:"Winks",keys,capture,dur:2,visemes:[],blinks:[1]};
  const saved=await faceClips(ctx,query,edit);
  query.set("clip",saved.clips[0].key);
  const before=geometry(data).g;
  let first;
  for (const profile of ["web-three","godot4","unity"]) {
    const {adapter}=selectExporter({paths:{exportRoots:{[profile]:root}}},undefined,profile);
    const result=await adapter.buildFace(ctx,query);
    assert.equal(result.playback,"eye-atlas");
    assert.equal(result.headOffsetOmitted,true); // Hips only
    assert.deepEqual(result.omittedChannels,{blinks:[],capture:["jawOpen"],visemes:[]});
    const {glb}=result,g=geometry(glb).g;
    first??=glb;
    assert.deepEqual(glb,first);
    const {playback}=g.nodes[2].extras.eyeAtlas;
    assert.equal(playback.frames.length,201);
    const baked=eyeAtlasPlayback(playback,()=>{});
    const preview=eyeAtlasDriver(.5,()=>{});
    const cues={capture,visemes:[],blinks:[{time:1}]};
    for (let i=200;i>=0;i--) {
      const expected=preview.seek(keys[0],cues,i/100);
      assert.equal(baked.seek(i/100),expected);
      if (i<200) assert.equal(baked.seek((i+.99)/100),expected);
    }
    assert.deepEqual([0,20,40,60,80,92,93,100,107,108,200].map(i=>playback.frames[i]),[0,1,0,2,0,0,3,3,3,0,0]);
    delete g.nodes[2].extras.eyeAtlas.playback;
    assert.deepEqual(g,before);
    assert.deepEqual(glb.subarray(28+glb.readUInt32LE(12)),data.subarray(28+data.readUInt32LE(12)));
  }
  const take=await faceClips(ctx,query);
  assert.throws(()=>bakeFace(atlasFixture(g=>g.nodes[2].extras.eyeAtlas.left[0][0]=4),take),/Invalid atlas/);
  assert.throws(()=>bakeFace(atlasFixture(g=>g.nodes[1].extras=g.nodes[2].extras),take),/one atlas head/);
});

import { applyHeadOffset,headOffsetDriver,bakedHeadMotion } from "../client/head-offset.js";

test("baked head playback binds the matching take and original glTF joint",()=>{
  const take={name:"Greeting",dur:1,fps:100,frames:[0,1]};
  const offset={...take,version:1,node:3,frames:[[0,0,0,1],[.6,0,0,.8]]};
  const joint={},links=new Map([[joint,{nodes:3}]]);
  assert.ok(bakedHeadMotion(offset,take,joint,links));
  for (const mismatch of [{node:2},{name:"Talk"},{frames:offset.frames.slice(1)}])
    assert.equal(bakedHeadMotion({...offset,...mismatch},take,joint,links),undefined);
});

test("head driver restores untracked, held and animated local poses before each update",()=>{
  const local=[0,0,0,1],next=[0,.6,0,.8];
  const track={fps:100,frames:[[.6,0,0,.8],[0,0,0,1]]};
  const write=q=>local.splice(0,4,...q);
  const driver=headOffsetDriver(track,()=>local,write);
  driver.seek(0);
  driver.seek(0);
  assert.deepEqual(local,track.frames[0]);
  driver.seek(.005,()=>{
    assert.deepEqual(local,[0,0,0,1]);
    write(next);
  });
  assert.deepEqual(local,applyHeadOffset(track,.005,next));
  driver.seek(0,()=>assert.deepEqual(local,next));
  assert.deepEqual(local,applyHeadOffset(track,0,next));
  driver.reset();
  driver.reset();
  assert.deepEqual(local,next);
});

test("face offsets compose after Turn on reverse seeks and skip uncertain joints",()=>{
  const take={clip:{name:"Greeting",dur:1,fps:100,visemes:[],blinks:[]},
    keys:[0,1].map(time=>({time,weights:{jawOpen:time},head:{nod:40*time,turn:0,tilt:0}}))};
  const bake=src=>geometry(bakeFace(src,take)).g;
  const source=splitHeadFixture(undefined,true),g=bake(source);
  assert.deepEqual(g.animations.slice(0,-1),geometry(source).g.animations);
  const track=g.extras.headOffset;
  assert.equal(track.node,3);
  const turn=g.animations.find(a=>a.name==="Turn");
  const channel=turn.channels.find(c=>c.target.node===track.node);
  const body=geometry(source).data[turn.samplers[channel.sampler].output].slice(4,8);
  const y=Math.PI/12;
  for (const t of [1,.5,0,.505,.5]) {
    const ease=t=>t*t*(3-2*t);
    const x=(t===.505?(ease(.5)+ease(.51))/2:ease(t))*Math.PI/9;
    const expected=[Math.cos(y)*Math.sin(x),Math.sin(y)*Math.cos(x),
      -Math.sin(y)*Math.sin(x),Math.cos(y)*Math.cos(x)];
    const pose=applyHeadOffset(track,t,body);
    assert.ok(expected.every((v,i)=>Math.abs(v-pose[i])<1e-6));
  }
  for (const src of [splitHeadFixture(),splitHeadFixture(g=>g.nodes[0].name="Other_Head",true)]) {
    const skipped=bake(src);
    assert.equal(skipped.extras?.headOffset,undefined);
    assert.equal(skipped.animations.at(-1).name,"Greeting");
  }
});
