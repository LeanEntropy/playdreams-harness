import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backfill, digest, validateStep } from "../server/lineage.mjs";

const data = Buffer.from("test source");
const sha256 = digest(data);
const task = "00000000-0000-4000-8000-000000000001";
const at = "2026-12-14";
const output = { path:"model.glb", store:"sources/"+sha256.slice(0,8)+"-model.glb",
  sha256, confidence:"inferred", producer:task };
const record = {
  id:"s-demo-01", char:"demo", kind:"raw-model", inputs:[], outputs:[output],
  at, confidence:"backfilled", gaps:["Missing download digest"], evidence:["ledger"],
  tasks:[{at,provider:{name:"tripo",endpoint:"image-to-model",task,request:{pbr:false}},
    cost:{ledgerRef:"ledger#1",credits:60,usdEst:0.6}}]
};

test("backfill is repeatable and never replaces source or step bytes", t => {
  const characters = makeTempDir("lineage-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  const dir = join(characters,"demo");
  mkdirSync(dir);
  const save = (step,bytes=data)=>backfill({paths:{characters}},step,new Map([[sha256,bytes]]));
  assert.throws(()=>save(record,Buffer.from("changed")),/changed source/);
  save(record);
  save(record);
  assert.throws(()=>save({...record,gaps:[]}),/conflict/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"lineage/s-demo-01.json"))),record);
  const target = join(dir,output.store);
  assert.deepEqual(readFileSync(target),data);
  writeFileSync(target,"conflict");
  assert.throws(()=>save(record),/conflict/);
  assert.equal(readFileSync(target,"utf8"),"conflict");
  const pointer = Buffer.from("version https://git-lfs.github.com/spec/v1\n");
  const hash = digest(pointer);
  const step = {...record,outputs:[{...output,sha256:hash,store:"sources/"+hash.slice(0,8)+"-model.glb"}]};
  assert.throws(()=>backfill({paths:{characters}},step,new Map([[hash,pointer]])),/changed source/);
});

test("lineage binds tasks once and restricts addresses and evidence", () => {
  for (const change of [{char:"other"},{id:"../demo"},{evidence:[]},{tasks:[]},
      {tasks:[...record.tasks,...record.tasks]}, {outputs:[]}, {confidence:"exact"}])
    assert.throws(()=>validateStep({...record,...change}));
  for (const change of [{store:"../model.glb"},{store:"sources/00000000-model.glb"},
    {producer:"unknown"},{candidateArtId:"a-demo"},{unexpected:true}])
    assert.throws(()=>validateStep({...record,outputs:[{...output,...change}]}));
});

import {register} from "../plugin.mjs";

test("list and show share closed filters, approval facts and unique task estimates",async t=>{
  const characters = makeTempDir("cards-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  const dir = join(characters,"demo");
  mkdirSync(dir);
  const entry = {schemaVersion:1,id:"demo",name:"Demo",kind:"bird",role:"npc",tags:[],
    workspaceRev:null,sourceArtIds:[]};
  const save = () => writeFileSync(join(dir,"character.json"),JSON.stringify(entry));
  save();
  const ctx = {paths:{characters}};
  const tools = {},routes = {};
  register({...ctx,mcp:{bind(name,fn){tools[name]=fn;}}});
  register({...ctx,auth:{checkRequest:r=>({ok:r.allowed})},routes:{get(name,fn){routes[name]=fn;}}});
  const args = {id:"demo"};
  const show = async ()=>(await tools.char_show(args)).character;
  assert.equal((await show()).stage,"concept");
  for (const id of ["s-demo-01","s-demo-02"])
    backfill(ctx,{...record,id},new Map([[sha256,data]]));
  backfill(ctx,{...record,id:"s-demo-03",kind:"source-image",tasks:[],outputs:[{sha256,store:output.store,path:"demo.png",confidence:"recorded"}],
    approval:{kind:"documented",ref:"review"}},new Map([[sha256,data]]));
  const card = await show();
  assert.deepEqual(card.tripo,{tasks:1,credits:60,usdEst:0.6});
  assert.equal(card.lastRecorded,at);
  assert.equal(card.stage,"source-approved");
  const filters = {role:"npc",kind:"bird",q:" DEM ",designSignedOff:"true",stage:card.stage,needsAttention:"false"};
  assert.deepEqual((await tools.char_list(filters)).characters,[card]);
  assert.deepEqual((await tools.char_list({designSignedOff:"false"})).characters,[]);
  assert.throws(()=>routes.show({},new URLSearchParams(args)),/denied/);
  assert.equal(routes.show({allowed:true},new URLSearchParams("id=demo&id=demo")),null);
  assert.deepEqual(await routes.show({allowed:true},new URLSearchParams(args)),await tools.char_show(args));
  await assert.rejects(tools.char_list({path:"."}),/unavailable/);
  await assert.rejects(tools.char_show({id:"../demo"}),/unavailable/);
  entry.tags=["retired"];
  save();
  assert.equal((await show()).stage,"retired");
  writeFileSync(join(dir,"lineage/s-demo-01.json"),"{}");
  assert.equal((await show()).needsAttention,true);
  assert.equal((await show()).tripo,null);
});

import { auditChain } from "../harness-patch/smoke.mjs";

test("project smoke checks independent source bytes and ledger identity", () => {
  const path = "demo-model.glb";
  const step = {...record,stale:false,outputs:[{...output,path,integrity:"verified"}]};
  const row = {name:"demo:model",status:"success",task_id:task,ts:at,credits_consumed:60,cost_usd:0.6};
  const audit = (ledger,sha=sha256)=>auditChain({id:"demo",steps:[step]},
    {ledger,digests:new Map([[path,sha]])});
  assert.equal(audit([row]),1);
  assert.throws(()=>audit([row],digest("changed")),/demo-model/);
  assert.throws(()=>audit([{...row,task_id:"other"}]),/Missing/);
  assert.throws(()=>audit([{...row,name:"demo:rig"}]),/demo-rig/);
  assert.throws(()=>audit([row,row]),/Duplicate/);
  assert.throws(()=>audit([row,{...row,task_id:"extra"}]),/Missing/);
  assert.throws(()=>audit([{...row,credits_consumed:0}]));
});
