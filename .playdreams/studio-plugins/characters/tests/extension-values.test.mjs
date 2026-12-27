// Saved extension values (plan 2026-12-23, 3.7 and Task 3): one file per character, engine and
// extension, one resolving rule, the page's route and the MCP tools on the same writer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { resolveValues } from "../server/extension-values.mjs";
import { register } from "../plugin.mjs";
import { CLOAK, WET_COAT, project } from "./extension-fixtures.mjs";

const RECORD=(id="local-wet-coat",engine="web")=>`art/characters/fox/extensions/${engine}/${id}.json`;
/** The fox with the example extension, its page routes and its MCP tools, for the project's engine now. */
function studio({engine="web",extension=WET_COAT,p=project(engine),live=()=>true}={}) {
  p.fox();
  if (extension) p.add(extension);
  const get={}, post={}, tool={};
  const ctx=()=>({paths:{characters:join(p.root,"art/characters")},extensions:p.host(engine),generation:"g",canWrite:live});
  register({...ctx(),auth:{checkRequest:()=>({ok:true})},readJson:req=>req.body,
    routes:{get:(k,f)=>get[k]=f,post:(k,f)=>post[k]=f}});
  register({...ctx(),mcp:{bind:(k,f)=>tool[k]=f}});
  const read=()=>get["extension-values"]({},new URLSearchParams("id=fox"));
  return {
    p, read, tool, post,
    one:async id=>(await read()).extensions.find(e=>e.id===(id ?? extension.id)),
    save:(values,previous=null,id=extension.id,headers={"x-pd-generation":"g"})=>
      post["extension-values"]({method:"POST",headers,body:{previous,values}},new URLSearchParams({id:"fox",extension:id})),
    agent:(values,previous="",id=extension.id)=>
      tool.char_draft({id:"fox",kind:"extension",payload:{extension:id,previous,values}}),
    file:(id,on=engine)=>readFileSync(join(p.root,RECORD(id,on)),"utf8")
  };
}
const refused=(result,code,text)=>{
  assert.equal(result?.ok,false,JSON.stringify(result));
  assert.equal(result.code,code);
  assert.match(result.error,text);
  assert(result.status>=400 && result.status<500);
};
const tree=root=>readdirSync(join(root,"art"),{recursive:true}).map(f=>f.replaceAll("\\","/")).sort();

test("one rule resolves: saved, else the default now, never a key the extension dropped",()=>{
  const at=values=>resolveValues(WET_COAT,values && {values});
  assert.deepEqual(at(null),{wetness:0,fur:0});
  assert.deepEqual(at({wetness:.4}),{wetness:.4,fur:0});
  assert.deepEqual(at({wetness:7,fur:"long",glow:1}),{wetness:0,fur:0});
  const inherited={...WET_COAT,fields:[{key:"constructor",type:"toggle",label:"C",default:true}]};
  assert.deepEqual(resolveValues(inherited,{values:{}}),{constructor:true});
});

test("a first save writes the plan's record and nothing else",async()=>{
  const s=studio(), character=join(s.p.root,"art/characters/fox/character.json");
  const before=tree(s.p.root), bytes=readFileSync(character);
  const fresh=await s.one();
  assert.deepEqual([fresh.saved,fresh.previous,fresh.values],[null,null,{wetness:0,fur:0}]);
  const saved=await s.save({fur:.06,wetness:.4});
  assert.equal(saved.ok,true);
  assert.equal(s.file(),'{"schemaVersion":1,"extension":"local-wet-coat","engine":"web","dataVersion":1,"values":{"wetness":0.4,"fur":0.06}}');
  assert.deepEqual(readFileSync(character),bytes);
  assert.deepEqual(tree(s.p.root).filter(f=>!before.includes(f)),["characters/fox/extensions",
    "characters/fox/extensions/web","characters/fox/extensions/web/local-wet-coat.json"]);
  const back=await s.one();
  assert.equal(back.previous,saved.previous);
  assert.deepEqual([back.saved,back.values],[{dataVersion:1,values:{wetness:.4,fur:.06}},{wetness:.4,fur:.06}]);
});

test("a value outside its field is refused and names the field",async()=>{
  const fields=[...WET_COAT.fields,{key:"wild",type:"toggle",label:"Wild",default:false},
    {key:"tint",type:"colour",label:"Tint",default:"#ffffff"},
    {key:"season",type:"choice",label:"Season",options:["summer","winter"],default:"summer"}];
  const s=studio({extension:{...WET_COAT,fields}});
  for (const [key,value] of [["wetness",1.5],["wetness",-.1],["wetness","0.4"],["wetness",null],["wild",1],
    ["tint","red"],["tint","#FFFFFF"],["season","spring"],["season",{}]])
    refused(await s.save({[key]:value}),"BAD_VALUES",new RegExp(`"${key}"`));
  refused(await s.save({glow:1}),"BAD_VALUES",/"glow"/);
  for (const values of [null,[],"x",undefined]) refused(await s.save(values),"BAD_VALUES",/values/);
  assert(!existsSync(join(s.p.root,"art/characters/fox/extensions")));
  assert.equal((await s.save({wild:true,tint:"#a0b1c2",season:"winter"})).ok,true);
});

test("a stale digest, an old host or another checkout never writes",async()=>{
  let live=true;
  const s=studio({live:()=>live});
  const first=await s.save({wetness:.4});
  refused(await s.save({wetness:.5}),"STALE",/changed/);
  refused(await s.save({wetness:.5},"0".repeat(64)),"STALE",/changed/);
  assert.equal(await s.save({wetness:.5},first.previous,undefined,{"x-pd-generation":"old"}),null);
  live=false;
  assert.equal(await s.save({wetness:.5},first.previous),null);
  await assert.rejects(s.agent({wetness:.5},first.previous));
  live=true;
  assert.equal((await s.one()).values.wetness,.4);
});

test("only a listed, working extension and a real character can be saved",async()=>{
  const s=studio();
  s.p.add({...WET_COAT,id:"local-new",api:2});
  refused(await s.save({},null,"local-new"),"EXTENSION_REFUSED",/API 2/);
  refused(await s.save({},null,"local-gone"),"NO_EXTENSION",/local-gone/);
  refused(await s.save({},null,"../../x"),"NO_EXTENSION",/not installed/);
  const body={method:"POST",headers:{"x-pd-generation":"g"},body:{previous:null,values:{}}};
  for (const id of ["nobody","../fox",""])
    assert.equal(await s.post["extension-values"](body,new URLSearchParams({id,extension:"local-wet-coat"})),null,id);
  assert.equal(await s.post["extension-values"]({...body,body:{...body.body,approve:true}},
    new URLSearchParams("id=fox&extension=local-wet-coat")),null);
});

test("another engine's record is kept and hidden, and the same id saves on both and back",async()=>{
  const p=project(), both={...WET_COAT,preview:undefined};
  const web=studio({p,extension:both});
  await web.save({wetness:.4});
  p.configure("unity");
  const unity=studio({p,engine:"unity",extension:{...both,engine:"unity"}});
  const fresh=await unity.one();
  assert.deepEqual([fresh.saved,fresh.previous,fresh.values.wetness],[null,null,0]);
  assert.equal((await unity.save({wetness:.9})).ok,true);
  assert.equal(JSON.parse(unity.file()).engine,"unity");
  p.configure("web");
  const back=studio({p,extension:both});
  assert.deepEqual((await back.one()).values,{wetness:.4,fur:0});
  assert.equal(JSON.parse(back.file(undefined,"unity")).values.wetness,.9);
});

test("an older record resolves against the fields now and is not rewritten until the next save",async()=>{
  const s=studio();
  await s.save({wetness:.9,fur:.06});
  const raw=s.file(), [wetness]=WET_COAT.fields;
  s.p.add({...WET_COAT,dataVersion:2,fields:[{...wetness,max:.5,default:.1},
    {key:"mud",type:"range",label:"Mud",min:0,max:1,default:.3}]});
  const old=await s.one();
  assert.deepEqual(old.values,{wetness:.1,mud:.3});
  assert.equal(old.note,"Saved by an earlier version of this extension.");
  assert.deepEqual(old.saved,{dataVersion:1,values:{wetness:.9,fur:.06}});
  assert.equal(s.file(),raw);
  await s.save({wetness:.2,mud:0},old.previous);
  assert.deepEqual(JSON.parse(s.file()).values,{wetness:.2,mud:0});
  assert.equal((await s.one()).note,undefined);
});

test("a record that cannot be read is said so, resolves to the defaults and can be replaced",async()=>{
  const s=studio();
  s.p.put(RECORD(),'{"values":');
  const broken=await s.one();
  assert.match(broken.note,/cannot be read/);
  assert.deepEqual([broken.saved,broken.values],[null,{wetness:0,fur:0}]);
  refused(await s.save({wetness:.2}),"STALE",/changed/);
  assert.equal((await s.save({wetness:.2},broken.previous)).ok,true);
});

test("a character holds at most 8 extensions and 16 KiB on one engine",async()=>{
  const s=studio();
  const many=i=>({...WET_COAT,id:"local-n"+i,preview:undefined});
  for (let i=0;i<9;i++) s.p.add(many(i));
  for (let i=0;i<8;i++) assert.equal((await s.save({wetness:.1},null,"local-n"+i)).ok,true);
  refused(await s.save({wetness:.1},null,"local-n8"),"TOO_MANY",/8 extensions.*local-n0/);
  const {previous}=await s.one("local-n0");
  assert.equal((await s.save({wetness:.2},previous,"local-n0")).ok,true,"an existing one still saves");

  const big=studio();
  const long="\u4e00".repeat(64);
  const fields=Array.from({length:32},(_,i)=>({key:"k"+i,type:"choice",label:"K",options:[long],default:long}));
  const values=Object.fromEntries(fields.map(f=>[f.key,long]));
  for (let i=0;i<3;i++) big.p.add({...WET_COAT,id:"local-b"+i,fields,preview:undefined});
  assert.equal((await big.save(values,null,"local-b0")).ok,true);
  assert.equal((await big.save(values,null,"local-b1")).ok,true);
  refused(await big.save(values,null,"local-b2"),"TOO_LARGE",/16 KiB/);
  assert(!existsSync(join(big.p.root,RECORD("local-b2"))));
});

test("the page and the tool read the same data and write the same bytes",async()=>{
  const page=studio(), agent=studio();
  await page.save({fur:.06,wetness:.4});
  await agent.agent({wetness:.4,fur:.06});
  assert.equal(page.file(),agent.file());
  const {generation,...seen}=await agent.read();
  assert.equal(generation,"g");
  assert.deepEqual(await agent.tool.char_extensions({id:"fox"}),seen);
});

test("the page saves, an agent reads and edits, and the page's stale save is refused",async()=>{
  const s=studio();
  await s.save({wetness:.4});
  const open=await s.one();
  const {extensions:[seen]}=await s.tool.char_extensions({id:"fox"});
  assert.equal(seen.previous,open.previous);
  await s.agent({...seen.values,fur:.02},seen.previous);
  refused(await s.save({wetness:1},open.previous),"STALE",/changed/);
  assert.deepEqual((await s.one()).values,{wetness:.4,fur:.02});
  await assert.rejects(s.agent({wetness:2},(await s.one()).previous),/"wetness"/);
  await assert.rejects(s.agent({wetness:.1},open.previous),/changed/);
  await assert.rejects(s.tool.char_draft({id:"fox",kind:"extension",payload:{extension:"local-wet-coat",values:{}}}));
});

test("a linked record folder is refused, read and written",async()=>{
  const s=studio(), outside=project();
  mkdirSync(join(outside.root,"web"));
  symlinkSync(outside.root,join(s.p.root,"art/characters/fox/extensions"),process.platform==="win32" ? "junction" : "dir");
  assert.equal(await s.save({wetness:.4}),null);
  assert.deepEqual(readdirSync(join(outside.root,"web")),[]);
  rmSync(join(s.p.root,"art/characters/fox/extensions"));
});

test("a refused extension still shows what was saved, and values stay on disk",async()=>{
  const s=studio();
  await s.save({wetness:.4});
  s.p.add({...WET_COAT,api:2});
  const e=await s.one();
  assert.match(e.problem,/API 2/);
  assert.deepEqual([e.saved.values,e.values],[{wetness:.4},{}]);
});

test("without an extension the read is an empty list, on every engine",async()=>{
  const s=studio({extension:null});
  assert.deepEqual(await s.read(),{ok:true,id:"fox",engine:"web",extensions:[],generation:"g"});
  const unity=studio({engine:"unity",extension:CLOAK});
  assert.deepEqual((await unity.read()).extensions.map(e=>e.values),[{wind:0,wetness:0}]);
});
