import {test} from "node:test";
import assert from "node:assert/strict";
import {region,stale} from "../server/selections.mjs";
import {png} from "../server/png.mjs";
import {screenshot} from "../server/screenshot.mjs";
import {register} from "../plugin.mjs";

test("canonical face IDs, deduplicated vertices and bind centroids",()=>{
  const topo={faces:2,primitives:[{indices:Uint16Array.of(0,1,2,2,1,3),
    positions:Float32Array.of(0,0,0,3,0,0,0,3,0,3,3,0)}]};
  const saved=region(topo,[1,0]);
  assert.equal(saved.faces[0].tris,"AAAAAAEAAAA=");
  assert.equal(saved.vertices[0].ids,"AAAAAAEAAAACAAAAAwAAAA==");
  const bytes=Buffer.from(saved.anchors,"base64");
  assert.deepEqual(Array.from({length:6},(_,i)=>bytes.readFloatLE(i*4)),[1,1,0,2,2,0]);
  for (const faces of [[],[1,1],[0,2],[-1],[0.2],["0"],[0,1,2]]) assert.throws(()=>region(topo,faces));
});

test("changed topology, source or revision makes the selection stale",()=>{
  const record={rev:"r0",sourceGlb:"a",topoHash:"b"};
  assert(!stale(record,"r0",record));
  assert(stale(record,"r1",record));
  assert(stale(record,"r0",{...record,topoHash:"c"}));
  assert(stale(record,"r0",{...record,sourceGlb:"d"}));
});

test("PNG worker round trips RGBA, rejects bad CRC, trailing bytes and excessive dimensions",async()=>{
  const image=png(Buffer.of(1,2,3,4,5,6,7,8),2,1);
  assert.deepEqual(await screenshot(image.toString("base64")),image);
  const bad=Buffer.from(image);bad[18]^=1;
  for (const b of [bad,Buffer.concat([image,Buffer.of(0)]),png(Buffer.alloc(6404),1601,1)])
    await assert.rejects(screenshot(b.toString("base64")));
});

test("selection writes gate generation and cap input before parsing",async()=>{
  let post,limit;
  register({generation:"live",paths:{characters:import.meta.dirname},auth:{checkRequest:()=>({ok:true})},
    routes:{get(){},post(name,f){if(name==="selections")post=f;}},
    readJson(req,max){limit=max;return null;}});
  const req={method:"POST",headers:{"x-pd-generation":"old"}};
  assert.equal(await post(req),null);
  assert.equal(limit,undefined);
  req.headers["x-pd-generation"]="live";
  assert.equal(await post(req),null);
  assert.equal(limit,768*1024);
});

import {setup} from "./publish-fixture.mjs";
import {fixture} from "./builders.mjs";
import {saveElements} from "../server/elements.mjs";
import {topology} from "../server/topology.mjs";
import {writeFileSync} from "node:fs";
import {join} from "node:path";

test("linked selection, proposal, page note and stale topology share a pinned history",async t=>{
  const {root,mount,req}=setup(t);
  const id="hero",rev="r0-legacy",dir=join(root,id),folder=join(dir,"revs",rev);
  function replace(x) {
    const bin=Buffer.alloc(60);
    bin.writeFloatLE(x,12);
    bin.writeFloatLE(1,28);
    for (const i of [48,52,56]) bin[i]=255;
    const model=fixture({animations:undefined,nodes:[{mesh:0,skin:0},{}],
      meshes:[{primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2}}]}],
      bufferViews:[0,36,48].map((byteOffset,i)=>({buffer:0,byteOffset,byteLength:i?12:36})),
      accessors:["VEC3","VEC4","VEC4"].map((type,bufferView)=>({
        type,bufferView,count:3,componentType:bufferView?5121:5126,normalized:bufferView===2}))
    },bin);
    const topo=topology(model);
    writeFileSync(join(folder,"model.glb"),model);
    writeFileSync(join(folder,"rev.json"),JSON.stringify({id:rev,parent:null,
      inputs:{script:"test",scriptHash:topo.sourceGlb},outputs:{glb:topo.sourceGlb}}));
    return topo;
  }
  const topo=replace(1),pins={id,rev,sha:topo.sourceGlb.slice(7)};
  const labelsSha=saveElements(dir,topo,{previous:null,elements:[{id:"top",name:"Top",label:1}],labels:Buffer.of(1)});
  const api={};
  let actor="unknown";
  register({paths:{characters:root},generation:"live",jobActor:()=>actor,canWrite:()=>true,
    mcp:{bind:(key,fn)=>api[key]=fn}});
  const args={...pins,labelsSha,topoHash:topo.topoHash,mode:"click",faces:[0],visibleOnly:true,
    view:{camera:[0,0,2],target:[0,0,0],fov:42,restPose:true,clip:"",time:0},
    png:png(Buffer.of(1,2,3,255),1,1).toString("base64")};
  await assert.rejects(api.char_select(args));
  actor=ASTRA;
  const {id:selection}=await api.char_select(args);
  const proposal={...pins,selection,type:"extend-region",note:"Missing seam"};
  await assert.rejects(api.char_request({...proposal,actor:"user"}));
  const {id:request}=await api.char_request(proposal);
  const page=mount();
  const note=await page.requests({...req,body:{op:"note",request,note:"Check cuffs"}},new URLSearchParams(pins));
  // Was ["astra","user"] (plugin names); events now carry the harness actor.
  assert.deepEqual(note.history.map(e=>[e.actor.type,e.actor.name]),[["agent","astra"],["human","studio-ui"]]);
  assert.deepEqual((await api.char_request_status({...pins,request})).history,note.history);
  // Every op the page's request panel posts has the same tool path (studio parity).
  const q=new URLSearchParams(pins), more=await api.char_request({...pins,op:"note",request,note:"And the collar"});
  assert.deepEqual((await page.requests({...req,body:{op:"status",request}},q)).history,more.history);
  assert.deepEqual(await api.char_request_status({...pins,op:"list"}),await page.requests({...req,body:{op:"list"}},q));
  assert.equal((await api.char_request_status({...pins,op:"show",selection})).record.id,selection);
  await assert.rejects(api.char_request({...pins,op:"note",request,note:"Mixed",selection}));
  await assert.rejects(api.char_request({...pins,op:"diagnose"}));
  await assert.rejects(api.char_request_status({...pins,op:"show",request}));
  const sha=replace(2).sourceGlb.slice(7);
  assert.equal((await api.char_request_status({...pins,sha,request})).state,"stale");
  await assert.rejects(api.char_request({...proposal,sha}));
});

import { registration,publishHost } from "./publish-fixture.mjs";
import { requests } from "../server/requests.mjs";
import { saveSelection } from "../server/selections.mjs";
import { currentElements,elementVersion } from "../server/elements.mjs";
import { readFileSync } from "node:fs";
import { tint } from "../client/tint.js";
// Harness actor (Task 6), resolved by the host.
const ASTRA={type:"agent",name:"astra",via:"mcp"};

test("extend-region pins the saved outfit, corrects only the draft and resolves attempt history",async t=>{
  let jobs;
  t.after(()=>jobs?.shutdown());
  const {ctx,pins,root,source}=await registration(t,"skinned");
  const {id,rev,model:sha}=pins,dir=join(root,id),topo=topology(readFileSync(source));
  const elements=[{id:"hands",label:0,name:"Hands"},{id:"top",label:1,name:"Top"}];
  const labelsSha=saveElements(dir,topo,{previous:null,labels:Buffer.of(0),elements});
  let painted;
  await publishHost(ctx,{blenderRun:async(name,{params})=>{
    const rgba=new Uint8ClampedArray(2048*2048*4).fill(255);
    painted=tint(rgba,params.subarray(3),"#56c4d5");
    return Buffer.concat([Buffer.from(rgba.buffer),Buffer.from(painted.buffer)]);
  }});
  jobs=ctx.localJobs;
  const query={id,rev,sha};
  const {id:selection}=await saveSelection(ctx,new URLSearchParams(query),{
    labelsSha,topoHash:topo.topoHash,mode:"click",faces:[0],visibleOnly:true,
    view:{camera:[0,0,2],target:[0,0,0],fov:42,restPose:true,clip:"",time:0},
    png:png(Buffer.of(1,2,3,255),1,1).toString("base64")});
  const run=body=>requests(ctx,query,body,ctx.jobActor);
  const {id:request}=await run({op:"file",selection,type:"extend-region",note:"Missed sweater"});
  const {mask,outfitRev,selectedMissing}=await run({op:"diagnose",request});
  assert.equal(selectedMissing,1);
  await assert.rejects(run({op:"rebake",request,mask,outfitRev:"stale"}));
  const attempt=(await run({op:"rebake",request,mask,outfitRev})).history.at(-1);
  assert.equal(attempt.ev,"attempt");
  assert.deepEqual(elementVersion(dir,topo,attempt.repair.corrected).labels,Buffer.of(1));
  assert.equal(currentElements(dir,topo).record.labelsSha,labelsSha);
  let result;
  for (let i=0;i<100;i++) {
    result=(await run({op:"status",request})).history.at(-1);
    if (result.state!=="running") break;
    await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(result.state,"done");
  assert.match(result.draftRev,/^r1-/);
  assert.deepEqual([...painted.slice(0,4)],[86,196,213,255]);
  assert.deepEqual([...painted.slice(-4)],[255,255,255,255]);
});
