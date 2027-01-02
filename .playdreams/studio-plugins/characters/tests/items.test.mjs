import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { exportFox } from "./builders.mjs";
import { loadCharacter } from "../server/exporters/load-character.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { cpSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { register } from "../plugin.mjs";
import { inspectGlb } from "../server/inspect.mjs";
import { draftState } from "../server/outfit.mjs";
import { matches } from "../server/schema.mjs";
import loadoutSchema from "../schemas/loadout.json" with {type:"json"};
import itemSchema from "../schemas/item.json" with {type:"json"};
import rev from "../fixtures/fox/revs/r0-legacy/rev.json" with {type:"json"};

function routes(characters) {
  const api = {};
  register({paths:{characters},auth:{checkRequest:ok=>({ok})},routes:{get:(k,v)=>api[k]=v}});
  return api;
}

test("item preview serves the pinned rigid CC0 fixture behind auth",async()=>{
  const {items} = routes(import.meta.dirname);
  assert.throws(()=>items(false),/Access denied/);
  assert.equal(items(true,new URLSearchParams("id=other")),null);
  const {items:[item]} = await items(true,new URLSearchParams());
  assert.equal(item.licence,"CC0-1.0");
  const bytes = Buffer.from(item.glb,"base64");
  assert.equal(hash("sha256",bytes),item.sha256);
  assert.equal(inspectGlb(bytes).triangles,660);
});

test("socket preview binds exact model, immutable bytes, joint and local transform",async t=>{
  const root = makeTempDir("hand-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(root,"fox"),{recursive:true});
  const dir = join(root,"fox","sockets");
  mkdirSync(dir);
  const {sockets} = routes(root);
  const q = new URLSearchParams({id:"fox",rev:rev.id,sha:rev.outputs.glb.slice(7)});
  assert.throws(()=>sockets(false,q),/Access denied/);
  const socket = {kind:"hand",name:"hand_R",bone:"Body",pos:[0,.07,.03],quat:[1,0,0,0],scale:[1,1,1]};
  for (const change of [{bone:"Missing"},{quat:[0,0,0,0]},{scale:[1,2,1]},{}]) {
    const data = JSON.stringify({rigHash:rev.outputs.glb,parent:null,sockets:[{...socket,...change}]});
    const file = join(dir,hash("sha256",data)+".json");
    writeFileSync(file,data);
    if (Object.keys(change).length) assert.equal(await sockets(true,q),null);
    else {
      assert.deepEqual((await sockets(true,q)).sockets,[socket]);
      assert.equal(await sockets(true,new URLSearchParams(q+"&sha=x")),null);
      writeFileSync(file,data+" ");
      assert.equal(await sockets(true,q),null);
    }
    rmSync(file);
  }
});

test("socket drafts keep the seed and compare the current digest under the host write guard",async t=>{
  const root=makeTempDir("socket-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(root,"fox"),{recursive:true});
  const dir=join(root,"fox","sockets");
  mkdirSync(dir);
  const socket={kind:"hand",name:"hand_R",bone:"Body",pos:[0,0,0],quat:[0,0,0,1],scale:[1,1,1]};
  const data=JSON.stringify({rigHash:rev.outputs.glb,parent:null,sockets:[socket]});
  const digest=hash("sha256",data), file=join(dir,digest+".json");
  writeFileSync(file,data);
  const q=new URLSearchParams({id:"fox",rev:rev.id,sha:rev.outputs.glb.slice(7)});
  let post;
  register({paths:{characters:root},generation:"current",auth:{checkRequest:()=>({ok:true})},
    canWrite:req=>req.live,readJson:req=>req.body,routes:{get(){},post(k,v){if(k==="sockets") post=v;}}});
  const body={previous:"sha256:"+digest,pos:[.1,.2,0],quat:[1,0,0,0]};
  const save=(edit={},live=true,generation="current")=>post({method:"POST",live,
    headers:{"x-pd-generation":generation},body:{...body,...edit}},q);
  assert.equal(await save({},false),null);
  assert.equal(await save({},true,"old"),null);
  for (const edit of [{pos:[1,1,1]},{quat:[0,0,0,0]},{bone:"Other"}]) assert.equal(await save(edit),null);
  const results=await Promise.all([save(),save()]);
  assert.equal(results.filter(Boolean).length,1);
  const first=results.find(Boolean);
  assert.equal(first.parent,body.previous);
  assert.deepEqual(first.sockets,[{...socket,pos:body.pos,quat:body.quat}]);
  const second=await save({previous:first.socketSetSha,pos:socket.pos});
  assert.equal(second.parent,first.socketSetSha);
  assert.equal((await routes(root).sockets(true,q)).socketSetSha,second.socketSetSha);
  assert.equal(readFileSync(file,"utf8"),data);
  assert.equal(hash("sha256",readFileSync(join(dir,first.socketSetSha.slice(7)+".json"))),first.socketSetSha.slice(7));
});

test("loadouts register a verified lantern, reserve both hands and pin socket revisions",async t=>{
  const root=makeTempDir("loadouts-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(root,"fox"),{recursive:true});
  const modelRev=structuredClone(rev);
  const folder=join(root,"fox","revs",modelRev.id);
  const source=exportFox(readFileSync(join(folder,"model.glb")));
  modelRev.outputs.glb="sha256:"+hash("sha256",source);
  writeFileSync(join(folder,"model.glb"),source);
  writeFileSync(join(folder,"rev.json"),JSON.stringify(modelRev));
  const dir=join(root,"fox","sockets"), items=join(root,"items");
  mkdirSync(dir);
  const socket={kind:"hand",name:"hand_R",bone:"Body",pos:[0,0,0],quat:[0,0,0,1],scale:[1,1,1]};
  socket.pos=[.02,.07,-.03];
  socket.quat=[0,.6,0,.8];
  const seed=JSON.stringify({rigHash:modelRev.outputs.glb,parent:null,sockets:[socket]});
  const digest=hash("sha256",seed);
  writeFileSync(join(dir,digest+".json"),seed);
  const q=new URLSearchParams({id:"fox",rev:modelRev.id,sha:modelRev.outputs.glb.slice(7)});
  const get={},post={};
  register({paths:{characters:root,items},generation:"1",canWrite:r=>r.live,
    auth:{checkRequest:r=>({ok:r.allowed})},readJson:r=>r.body,
    routes:{get:(k,v)=>get[k]=v,post:(k,v)=>post[k]=v}});
  const req={method:"POST",allowed:true,live:true,headers:{"x-pd-generation":"1"}};
  const body={socketSetSha:"sha256:"+digest,name:"Night",mode:"carry"};
  const save=(changes={},request={})=>post.loadouts({...req,...request,body:{...body,...changes}},q);
  const list=()=>get.loadouts(req,q);
  await assert.rejects(save({},{allowed:false}),/Access denied/);
  for (const r of [{live:false},{headers:{}}]) assert.equal(await save({},r),null);
  for (const edit of [{name:"../bad"},{mode:"rowing",items:["lantern"]},{mode:"oar"},{socketSetSha:"old"}])
    assert.equal(await save(edit),null);
  const night=await save();
  assert.deepEqual(await save(),night);
  const metadata=join(items,"lantern","item.json");
  const original=readFileSync(metadata);
  assert.equal(night.items[0].itemRev,"sha256:"+hash("sha256",original));
  assert.equal(night.items[0].socket,"hand_R");
  assert.equal(JSON.parse(original).licence,"CC0-1.0");
  assert.equal(await save({mode:"rowing",name:"NightRow"}),null);
  const rowing=await save({mode:"reserved",name:"NightRow"});
  assert.equal(rowing.mode,"reserved");
  assert.deepEqual(rowing.items,[]);
  assert.notEqual(rowing.loadoutRev,night.loadoutRev);
  assert.equal((await list()).loadouts.length,2);

  const paths={characters:root,items,exportRoots:{"web-three":root,godot4:root,unity:root}};
  const pins={id:"fox",rev:modelRev.id,sha256:modelRev.outputs.glb.slice(7),socketSetSha:body.socketSetSha,
    loadoutRevs:[night.loadoutRev,rowing.loadoutRev],itemBudget:{triangles:660,draws:3,bytes:32612}};
  const build=(profile,changes={})=>selectExporter({paths},undefined,profile).adapter.buildHands(paths,{...pins,...changes});

  for (const profile of Object.keys(paths.exportRoots)) {
    const files=await build(profile);
    const manifest=JSON.parse(files.get("manifest.json"));
    assert.equal(manifest.draft,true);
    const entry=manifest.characters.fox;
    const bytes=ref=>{
      const data=files.get(ref.path);
      assert.equal(hash("sha256",data),ref.sha256);
      return data;
    };
    const glb=bytes(entry.files.default);
    const end=b=>20+b.readUInt32LE(12);
    assert.deepEqual(glb.subarray(end(glb)),source.subarray(end(source)));
    const {nodes}=JSON.parse(glb.subarray(20,end(glb)));
    const hand=entry.sockets.hand_R;
    assert.equal(hand.bone,socket.bone);
    assert.equal(hand.node,"socket_hand_R");
    assert.ok(nodes.find(n=>n.name===hand.bone).children.includes(nodes.length-1));
    assert.deepEqual(nodes.at(-1),{name:hand.node,translation:socket.pos,rotation:socket.quat,scale:socket.scale});
    const load=entry.loadouts.Night;
    assert.equal(load.rev,night.loadoutRev);
    assert.equal(JSON.parse(bytes(load)).items[0].itemRev,manifest.items.lantern.rev);
    assert.deepEqual(JSON.parse(bytes(entry.loadouts.NightRow)).items,[]);
    assert.equal(inspectGlb(bytes(manifest.items.lantern.files.default)).triangles,660);
    assert.match(files.get("credits.txt").toString(),/CC0-1.0.*lantern.py/);
    if (profile==="web-three") {
      const anchor={parent:{name:socket.bone},add(child){child.parent=this;}};
      const lantern={position:{fromArray:a=>assert.deepEqual(a,[0,0,0])},
        quaternion:{fromArray:a=>assert.deepEqual(a,[0,0,0,1])},removeFromParent(){this.parent=null;}};
      const loader={loadAsync:url=>({scene:url.includes("/items/")?lantern:{
        getObjectByName:name=>name===hand.node?anchor:null}})};
      const open=()=>loadCharacter("fox","default",loader,"https://example.test/manifest.json",
        url=>new Response(files.get(new URL(url).pathname.slice(1))));
      const actor=await open();
      actor.equip("hand_R","lantern");
      assert.equal(lantern.parent,anchor);
      actor.unequip("hand_R");
      assert.equal(lantern.parent,null);
      actor.setLoadout("NightRow");
      assert.throws(()=>actor.equip("hand_R","lantern"),/unavailable/);
      actor.setLoadout("Night");
      assert.throws(()=>actor.setLoadout("unknown"),/Unknown/);
      assert.equal(lantern.parent,anchor);
      actor.setLoadout("NightRow");
      assert.equal(lantern.parent,null);
      files.set(load.path,Buffer.from("{}"));
      await assert.rejects(open(),/Changed loadout/);
    }
  }
  for (const key of Object.keys(pins.itemBudget))
    await assert.rejects(build("unity",{itemBudget:{...pins.itemBudget,[key]:pins.itemBudget[key]-1}}),/budget/);
  await assert.rejects(build("godot4",{loadoutRevs:["old"]}),/loadout/);
  writeFileSync(metadata,"{}");
  await assert.rejects(build("web-three"),/Unverified/);
  assert.equal(await list(),null);
  assert.equal(await save(),null);
  assert.equal(readFileSync(metadata,"utf8"),"{}");
  writeFileSync(metadata,original);
  await post.sockets({...req,body:{previous:body.socketSetSha,pos:[0,.01,0],quat:socket.quat}},q);
  assert.equal(await save(),null);
  assert.deepEqual((await list()).loadouts,[]);
  await assert.rejects(build("web-three"),/Stale socket/);
  const stored=readFileSync(join(root,"fox","loadouts",night.loadoutRev.slice(7)+".json"));
  assert.equal(hash("sha256",stored),night.loadoutRev.slice(7));
});

function compatProject(t) {
  const root=makeTempDir("compat-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(root,"fox"),{recursive:true});
  // The compat rows were written against the exported fox, as a real publish needs.
  const folder=join(root,"fox","revs",rev.id), source=exportFox(readFileSync(join(folder,"model.glb")));
  writeFileSync(join(folder,"model.glb"),source);
  writeFileSync(join(folder,"rev.json"),JSON.stringify({...rev,outputs:{...rev.outputs,glb:"sha256:"+hash("sha256",source)}}));
  const fixture=name=>readFileSync(join(import.meta.dirname,"../fixtures/compat",name));
  const put=(dir,bytes)=>{ mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,hash("sha256",bytes)+".json"),bytes); };
  put(join(root,"fox","sockets"),fixture("sockets-v1.json"));
  for (const name of ["loadout-carry-v1.json","loadout-rowing-v1.json"]) put(join(root,"fox","loadouts"),fixture(name));
  const items=join(root,"items"), lantern=JSON.parse(readFileSync(join(import.meta.dirname,"../fixtures/lantern.json")));
  mkdirSync(join(items,"lantern"),{recursive:true});
  writeFileSync(join(items,"lantern","item.json"),JSON.stringify(lantern));
  writeFileSync(join(items,"lantern","model.glb"),readFileSync(join(import.meta.dirname,"../fixtures/lantern.glb")));
  const get={},post={};
  register({paths:{characters:root,items},generation:"1",canWrite:()=>true,auth:{checkRequest:()=>({ok:true})},
    readJson:r=>r.body,routes:{get:(k,v)=>get[k]=v,post:(k,v)=>post[k]=v}});
  const sha=hash("sha256",source);
  const q=new URLSearchParams({id:"fox",rev:rev.id,sha});
  const req={method:"POST",headers:{"x-pd-generation":"1"}};
  return {root,items,get,post,q,req,fixture,sha};
}

test("v1 compat loadouts: a stored rowing row reads as reserved and stays byte-pinned",async t=>{
  const {get,q,req,fixture}=compatProject(t);
  const {loadouts}=await get.loadouts(req,q);
  const byName=Object.fromEntries(loadouts.map(row=>[row.name,row]));
  assert.equal(byName.Oars.mode,"reserved");
  assert.equal(byName.Oars.loadoutRev,"sha256:"+hash("sha256",fixture("loadout-rowing-v1.json")));
  assert.equal(byName.Evening.mode,"carry");
  assert.equal(byName.Evening.items[0].item,"lantern");
  assert.ok(!JSON.stringify(loadouts).includes("rowing"));
});

test("v1 compat loadouts publish and the runtime treats the legacy row as reserved",async t=>{
  const {root,items,get,q,req,sha}=compatProject(t);
  const {loadouts}=await get.loadouts(req,q);
  const paths={characters:root,items,exportRoots:{"web-three":root}};
  const files=await selectExporter({paths},undefined,"web-three").adapter.buildHands(paths,{id:"fox",rev:rev.id,
    sha256:sha,socketSetSha:loadouts[0].socketSetSha,loadoutRevs:loadouts.map(r=>r.loadoutRev),
    itemBudget:{triangles:660,draws:3,bytes:32612}});
  const manifest=JSON.parse(files.get("manifest.json"));
  assert.ok(manifest.items.lantern);
  const anchor={parent:{name:"Body"},add(child){child.parent=this;}};
  const prop={position:{fromArray(){}},quaternion:{fromArray(){}},removeFromParent(){this.parent=null;}};
  const loader={loadAsync:url=>({scene:url.includes("/items/")?prop:{getObjectByName:n=>n==="socket_hand_R"?anchor:null}})};
  const actor=await loadCharacter("fox","default",loader,"https://example.test/manifest.json",
    url=>new Response(files.get(new URL(url).pathname.slice(1))));
  actor.setLoadout("Oars");
  assert.throws(()=>actor.equip("hand_R","lantern"),/unavailable/);
  actor.setLoadout("Evening");
  assert.equal(prop.parent,anchor);
});

test("v1 compat outfit still validates and reads back its tint",async t=>{
  const {root,fixture}=compatProject(t);
  const bytes=fixture("outfit-v1.json"), value=JSON.parse(bytes), outfitRev=hash("sha256",bytes);
  const dir=join(root,"fox","outfits");
  mkdirSync(dir);
  writeFileSync(join(dir,outfitRev+".json"),bytes);
  writeFileSync(join(dir,"draft.json"),JSON.stringify({outfitRev})+"\n");
  const meta={model:value.model,uvHash:value.uvHash,sha256:value.mask};
  assert.deepEqual(draftState(root,"fox",meta),{previous:outfitRev,tints:value.tints});
  assert.doesNotMatch(bytes.toString(),/hope|cozyraft|harbour/i);
});

test("loadout items and sockets are patterns, not the lantern and two hands",()=>{
  const row={name:"A",rev:"r",rigHash:"sha256:"+"a".repeat(64),socketSetSha:"sha256:"+"b".repeat(64),mode:"carry",
    items:[{socket:"back_mount",item:"fishing-rod",itemRev:"sha256:"+"c".repeat(64),grip:{pos:[0,0,0],quat:[0,0,0,1]}}]};
  assert.ok(matches(loadoutSchema,row));
  assert.ok(matches(loadoutSchema,{...row,mode:"reserved",items:[]}));
  assert.ok(!matches(loadoutSchema,{...row,mode:"rowing",items:[]}));
  for (const bad of [{socket:"Back Mount"},{item:"Rod!"}])
    assert.ok(!matches(loadoutSchema,{...row,items:[{...row.items[0],...bad}]}));
  const item={id:"fishing-rod",name:"Fishing rod",kind:"rigid",licence:"CC0-1.0",source:"blender/rod.py",
    sha256:"d".repeat(64),grip:[0,0,0]};
  assert.ok(matches(itemSchema,item));
});
