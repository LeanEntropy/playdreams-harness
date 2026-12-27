// The studio's side of an engine picture (plan 2026-12-23, Task 9): what is sent to the engine, which
// published model came back, and a reason for every failure. A fake stands in for the engine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { previewAction, previewTool } from "../mcp/extension-preview.mjs";
import { drawPreview, sceneOf } from "../server/extension-preview.mjs";
import { publishTint, planPublish } from "../server/publish.mjs";
import { CLOAK, COAT, project } from "./extension-fixtures.mjs";
import { publishFixture } from "./publish-fixture.mjs";

const PNG=Buffer.from("png"), OLD="ab".repeat(32);
const ASK={id:"hero",extension:CLOAK.id};

/** "hero", published once into a Unity game with the cloak example, and an engine that writes down requests. */
async function game(t,{publish=true,extension=CLOAK}={}) {
  const f=await publishFixture(t), p=project("unity"), asked=[];
  p.add(extension);
  f.ctx.config.engine="unity";
  f.ctx.paths.exportRoots={unity:join(f.root,"export")};
  const g={...f,p,asked,answer:null,reload() {
    f.ctx.extensions={...p.host("unity"),preview:{
      draw:async request=>{ asked.push(request); return g.answer ?? {ok:true,png:PNG,model:g.model,clip:request.clip,
        seconds:request.seconds,version:"6000.3.1f1",modelPath:"Assets/secret"}; },
      save:png=>({pngPath:"shot.png",bytes:png.length})}};
  }};
  g.reload();
  if (publish) await publishTint(f.ctx,planPublish(f.ctx,undefined,f.input),"apr_"+"5".repeat(24));
  g.entry=()=>JSON.parse(readFileSync(f.manifest)).characters.hero;
  if (publish) g.model=g.entry().files.default.sha256;
  g.draw=(over={})=>drawPreview(f.ctx,{...ASK,...over});
  return g;
}
const using=(fn,options)=>async t=>{
  const g=await game(t,options);
  try { await fn(g); } finally { g.ctx.localJobs.close(); }
};

test("the engine gets the prefab, the whole set of values and the studio's camera",using(async g=>{
  const view={eye:[1,2,3],target:[0,1,0]};
  const {png,at,...r}=await g.draw({values:{wind:.8},clip:"Walk",seconds:.5,...view,width:640,height:480});
  assert.deepEqual(g.asked,[{id:"hero",label:"Cloak weather",file:"Assets/Characters/hero.prefab",extension:CLOAK.id,
    values:{wind:.8,wetness:0},clip:"Walk",seconds:.5,...view,width:640,height:480}]);
  assert.equal(png,PNG);
  assert.ok(Date.now()-Date.parse(at)<60000);
  const rev=g.entry().rev.slice(0,7);
  assert.deepEqual(r,{ok:true,engine:"unity",version:"6000.3.1f1",clip:"Walk",seconds:.5,
    model:{state:"current",newest:rev,used:rev}});
}));

test("saved values are the ones shown when none are given",using(async g=>{
  const dir=join(g.root,"hero/extensions/unity");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,CLOAK.id+".json"),JSON.stringify({schemaVersion:1,extension:CLOAK.id,engine:"unity",dataVersion:1,
    values:{wind:.25,wetness:1}}));
  await g.draw({values:{wetness:.5}});
  assert.deepEqual(g.asked[0].values,{wind:.25,wetness:.5});
}));

test("a prefab on an earlier model is named with both versions and how to update",using(async g=>{
  const newest=g.entry().rev.slice(0,7), manifest=readFileSync(g.manifest);
  g.model=OLD;
  assert.deepEqual((await g.draw()).model,{state:"unknown",newest},"nothing knows this model");
  writeFileSync(join(g.root,"export/hero/hero."+OLD+".glb"),"");
  const kept=(await g.draw()).model;
  assert.equal(kept.used,"abababab","published once, but its revision is not on record");
  assert.match(kept.warning,/^hero: your game uses model abababab, the newest is /);
  g.ctx.registry={records:()=>new Map([["a",{character:"hero",generator:{params:{revision:"r1-3fa9"+"0".repeat(60),
    outputs:{glb:"sha256:"+OLD}}}}]])};
  const {model}=await g.draw();
  assert.deepEqual(model,{state:"older",newest,used:"r1-3fa9",warning:`hero: your game uses r1-3fa9, the newest is ${newest}. `+
    "Point the prefab Assets/Characters/hero.prefab at the new model, or ask your developer agent to do it."});
  g.model="";
  assert.equal((await g.draw()).model.state,"unknown");
  assert.deepEqual(readFileSync(g.manifest),manifest);
}));

test("Godot gets the scene, and an older model names the scene to change",using(async g=>{
  const p=project("godot");
  p.add(COAT);
  g.ctx.config.engine="godot";
  g.ctx.paths.exportRoots={godot4:join(g.root,"export")};
  g.ctx.extensions={...p.host("godot"),preview:{draw:async request=>{ g.asked.push(request);
    return {ok:true,png:PNG,model:OLD,version:"4.8.0",project:"4.6",note:"n"}; }}};
  writeFileSync(join(g.root,"export/hero/hero."+OLD+".glb"),"");
  const r=await drawPreview(g.ctx,{id:"hero",extension:COAT.id});
  assert.equal(g.asked[0].file,"res://characters/hero.tscn");
  assert.deepEqual([r.engine,r.version,r.project,r.note,r.model.state],["godot","4.8.0","4.6","n","older"]);
  assert.match(r.model.warning,/Point characters\/hero\.tscn at the new model, or ask your developer agent/);
  assert.deepEqual(sceneOf(g.ctx,"hero"),{id:"hero",file:"res://characters/hero.tscn"});
  for (const id of ["nobody","../x",undefined]) assert.equal(sceneOf(g.ctx,id),null);
  g.ctx.paths.exportRoots={};
  assert.equal(sceneOf(g.ctx,"hero"),null,"never published: Godot is not started for it");
}));

test("the technical detail of a refusal stays apart from its message",using(async g=>{
  g.answer={ok:false,code:"OLD_PACKAGE",error:"Ask Claude to update it.",detail:"node install"};
  const r=await g.draw();
  assert.deepEqual([r.ok,r.error,r.detail],[false,"Ask Claude to update it.","node install"]);
}));

test("a character that was never published is not sent",using(async g=>{
  const r=await g.draw();
  assert.deepEqual([r.code,r.error,g.asked.length],["NOT_PUBLISHED","Publish this character first.",0]);
  g.ctx.paths.exportRoots={};
  assert.equal((await g.draw()).error,"Publish this character first.","no publish folder is set yet");
  g.ctx.paths.exportRoots={unity:join(g.root,"export")};
  writeFileSync(g.manifest,"{");
  assert.match((await g.draw()).error,/manifest cannot be read/);
},{publish:false}));

test("wrong requests, values and extensions are refused before the engine is asked",using(async g=>{
  for (const [over,code] of [[{id:"../x"},"BAD_REQUEST"],[{prefab:"Assets/x.prefab"},"BAD_REQUEST"],[{seconds:-1},"BAD_REQUEST"],
    [{eye:[0,0,0]},"BAD_REQUEST"],[{eye:[0,0,NaN],target:[0,0,0]},"BAD_REQUEST"],[{width:9000},"BAD_REQUEST"],[{values:[1]},"BAD_REQUEST"],
    [{values:{wind:2}},"BAD_VALUES"],[{values:{storm:1}},"BAD_VALUES"],[{id:"nobody"},"NO_CHARACTER"],[{extension:"local-none"},"NO_EXTENSION"]])
    assert.equal((await g.draw(over)).code,code,JSON.stringify(over));
  g.p.add({...CLOAK,preview:undefined});
  g.reload();
  assert.equal((await g.draw()).code,"NO_PREVIEW");
  g.ctx.extensions.preview=null;
  assert.equal((await g.draw()).code,"NO_PREVIEW");
  assert.equal(g.asked.length,0);
}));

test("the engine's reason reaches the user, with what was changed",using(async g=>{
  g.answer={ok:false,code:"EDITOR_CLOSED",error:"Unity editor is not open."};
  assert.deepEqual(await g.draw(),{ok:false,status:409,code:"EDITOR_CLOSED",error:"Unity editor is not open."});
  g.answer={ok:false,code:"CHANGED",error:"Shared.",changed:["coat (Assets/coat.mat)"]};
  assert.equal((await g.draw()).error,"Shared. Changed: coat (Assets/coat.mat). No picture is shown, and nothing was put back.");
}));

test("the tool gives a file and not the bytes, and has no word for importing",using(async g=>{
  g.ctx.canWrite=()=>false;
  await assert.rejects(previewTool(g.ctx,ASK),/own link/);
  g.ctx.canWrite=()=>true;
  const r=await previewTool(g.ctx,ASK);
  assert.deepEqual([r.ok,r.pngPath,r.png,r.model.state],[true,"shot.png",undefined,"current"]);
  g.answer={ok:false,code:"X",error:"x"};
  assert.equal((await previewTool(g.ctx,ASK)).code,"X");
  assert.deepEqual([previewAction.scope,previewAction.target],["write","checkout"]);
  assert.equal(Object.hasOwn(previewAction.schema.properties,"import"),false);
}));
