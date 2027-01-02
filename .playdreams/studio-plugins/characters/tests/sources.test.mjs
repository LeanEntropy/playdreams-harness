import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "../plugin.mjs";
import { backfill, digest } from "../server/lineage.mjs";
import fox from "../fixtures/fox/character.json" with {type:"json"};

function fixture(t) {
  const characters = makeTempDir("sources-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  const dir = join(characters,"fox");
  mkdirSync(dir);
  writeFileSync(join(dir,"character.json"),JSON.stringify(fox));
  const records = new Map();
  const ctx = {paths:{characters}, registry:{records:()=>records}};
  let read, call, image;
  register({...ctx,auth:{checkRequest:r=>({ok:r.allowed})},
    routes:{get(name,fn){ if(name==="lineage") read=fn; if(name==="source-image") image=fn; }}});
  register({...ctx,mcp:{bind(name,fn){if(name==="char_lineage") call=fn;}}});
  function add(n,inputs=[],extra={},rev,data=Buffer.from("source"+n)) {
    const sha256 = digest(data);
    const file = {sha256,store:"sources/"+sha256.slice(0,8)+"-demo.png",
      confidence:"recorded",path:"original"+n+".png",...extra};
    const step = {id:"s-fox-0"+n,char:"fox",kind:"concept",inputs,outputs:[file],tasks:[],
      at:"2026-12-14",confidence:"recorded",gaps:[],evidence:["fixture"]};
    if (rev) step.rev = rev;
    backfill(ctx,step,new Map([[sha256,data]]));
    return file;
  }
  return {dir,add,records,call,image,http:(query,allowed=true)=>read({allowed},new URLSearchParams(query))};
}

test("authenticated route and linked tool share revision and step filtering",async t=>{
  const {add,http,call,dir}=fixture(t);
  assert.throws(()=>http("id=fox",false),/denied/);
  assert.deepEqual((await call({id:"fox"})).steps,[]);
  add(1);
  add(2,[],{},"r1");
  const args = {id:"fox",rev:"r0-legacy"};
  assert.deepEqual(await http(args),await call(args));
  assert.equal((await http(args)).steps.length,1);
  assert.equal((await http("id=fox")).steps.length,2);
  for(const q of ["id=../fox","id=fox&id=fox","id=fox&rev=r1","id=fox&step=s-fox-03",
      "id=fox&rev=r0-legacy&step=s-fox-02","id=fox&path=original"]) assert.equal(await http(q),null);
  await assert.rejects(call({id:"fox",step:"../"}),/unavailable/);
  writeFileSync(join(dir,"lineage/s-fox-01.json"),"{}");
  assert.equal(await http(args),null);
});

test("stale marks follow dependencies even on single-step reads and leave siblings alone",async t=>{
  const {add,call,dir}=fixture(t);
  const first=add(1), second=add(2,[first]);
  add(3,[second]);
  add(4);
  const read=async step=>(await call({id:"fox",step})).steps[0];
  assert.equal((await read("s-fox-03")).stale,false);
  writeFileSync(join(dir,first.store),"changed");
  assert.equal((await read("s-fox-01")).outputs[0].integrity,"changed");
  assert.equal((await read("s-fox-03")).stale,true);
  assert.equal((await read("s-fox-04")).stale,false);
  unlinkSync(join(dir,first.store));
  assert.equal((await read("s-fox-01")).outputs[0].integrity,"unavailable");
});

test("explicit registry parents take precedence and only matching inferred prompts surface",async t=>{
  const {add,call,records}=fixture(t);
  const {sha256}=add(1,[],{artId:"a-delivery",candidateArtId:"a-candidate",candidateConfidence:"inferred"});
  const delivery={file:{sha256}};
  records.set("a-delivery",delivery);
  const gen={artId:"a-candidate",origin:"generated",file:{sha256},prompt:{user:"sample"},private:"hidden"};
  records.set(gen.artId,gen);
  const read=async ()=>(await call({id:"fox"})).steps[0];
  const [match]=(await read()).outputs[0].generations;
  assert.equal(match.confidence,"inferred");
  assert.equal(match.prompt,"sample");
  assert(!("private" in match));
  gen.file.sha256=digest("different");
  assert.equal((await read()).outputs[0].generations,undefined);
  assert.match((await read()).gaps[0],/candidate/);
  records.set("a-parent",{...gen,artId:"a-parent"});
  delivery.parents=["a-parent"];
  const [parent]=(await read()).outputs[0].generations;
  assert.equal(parent.artId,"a-parent");
  assert.equal(parent.confidence,"recorded");
});

test("image reads require auth, matching step and intact bounded output",async t=>{
  const {add,dir,image}=fixture(t);
  const png=Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001","hex");
  const f=add(1,[],{},undefined,png);
  const query="id=fox&step=s-fox-01&sha="+f.sha256;
  const get=q=>image({allowed:true},new URLSearchParams(q));
  assert.throws(()=>image({},new URLSearchParams(query)),/denied/);
  assert.equal((await get(query)).preview,"data:image/png;base64,"+png.toString("base64"));
  for(const q of [query+"&id=fox",query+"&path=x",query+"&rev=other",query.replace("01&","02&")])
    assert.equal(await get(q),null);
  writeFileSync(join(dir,f.store),"changed");
  assert.equal(await get(query),null);
  png.writeUInt32BE(2049,16);
  const big=add(2,[],{},undefined,png);
  assert.equal(await get("id=fox&step=s-fox-02&sha="+big.sha256),null);
});
