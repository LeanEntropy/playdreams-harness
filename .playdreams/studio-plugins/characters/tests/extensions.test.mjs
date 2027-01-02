// Studio extensions, reading and checking (plan 2026-12-23, Task 2): two layers, one format, read
// per request. A bad file is one card with its problem and never hides or stops anything else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listExtensions } from "../server/extensions.mjs";
import { hasExtensions } from "../../../scripts/lib/studio-extension-folders.mjs";
import { register } from "../plugin.mjs";
import { CLOAK, COAT, EFFECT, ENGINE, GAME, STAGE, WET_COAT, project } from "./extension-fixtures.mjs";

const list=(p,engine="web",api)=>listExtensions(p.host(engine).roots,engine,api);
const problems=p=>Object.fromEntries(list(p).map(e=>[e.id,e.problem]));
/** The problem of one web extension: the example with `edit` applied. */
function problem(edit,folder,layer) {
  const p=project(), data=structuredClone(WET_COAT);
  edit?.(data,p);
  p.add(data,folder ?? WET_COAT.id,layer);
  const [entry,...rest]=list(p);
  assert.equal(rest.length,0);
  return entry.problem;
}
const link=(target,path)=>symlinkSync(target,path,process.platform==="win32" ? "junction" : "dir");

test("both examples are listed with their layer, fields and preview",()=>{
  const web=project();
  web.add(WET_COAT);
  const coat={...WET_COAT,id:"wet-coat",label:"Stock coat"};
  web.add(coat,"wet-coat",ENGINE("web"));
  const entry=({api:_,...rest},layer)=>({...rest,layer});
  assert.deepEqual(list(web),[entry(coat,"engine"),entry(WET_COAT,"game")]);
  const unity=project("unity");
  unity.add(CLOAK);
  assert.deepEqual(list(unity,"unity"),[entry(CLOAK,"game")]);
});

test("no extension folder gives an empty list, and so does an unknown engine",()=>{
  const p=project();
  assert.deepEqual(list(p),[]);
  assert.equal(hasExtensions(p.root,"web"),false);
  p.add(WET_COAT);
  assert.equal(hasExtensions(p.root,"web"),true);
  assert.deepEqual(listExtensions(p.host("love2d").roots,null),[]);
  assert.equal(hasExtensions(p.root,undefined),false);
});

test("every field type is read, and a field that contradicts itself is refused",()=>{
  const p=project();
  const fields=[WET_COAT.fields[0],{key:"wild",type:"toggle",label:"Wild",default:true},
    {key:"tint",type:"colour",label:"Tint",default:"#a0b1c2"},
    {key:"season",type:"choice",label:"Season",options:["summer","winter"],default:"winter"}];
  p.add({...WET_COAT,fields});
  assert.deepEqual(list(p)[0].fields,fields);
  assert.equal(list(p)[0].problem,undefined);
  const bad=(i,change)=>problem(d=>{ d.fields=structuredClone(fields); Object.assign(d.fields[i],change); });
  assert.match(bad(0,{default:2}),/"wetness".*default/);
  assert.match(bad(0,{min:1,max:0}),/"wetness".*min/);
  assert.match(bad(3,{default:"spring"}),/"season".*default/);
  assert.match(bad(1,{key:"wetness"}),/"wetness".*twice/);
  assert.match(bad(1,{key:"Wild coat"}),/fields/);
  assert.match(bad(2,{default:"red"}),/fields/);
  assert.match(bad(0,{type:"slider"}),/fields/);
  assert.match(problem(d=>{ d.fields=[]; }),/fields/);
  assert.match(problem(d=>{ d.fields=Array.from({length:33},(_,i)=>({...fields[1],key:"k"+i})); }),/fields/);
  assert.match(problem(d=>{ d.panel="<b>"; }),/"panel"/);
});

test("an API this studio does not support is refused with the migration note",()=>{
  assert.equal(problem(d=>{ d.api=2; d.fields="a shape this studio does not know"; }),
    "Wet coat needs studio extension API 2. This studio supports 1. Update the harness to use it.");
  const p=project();
  p.add(WET_COAT);
  const [entry]=list(p,"web",{current:3,supported:[2,3],notes:{2:"Rename tick to frame."}});
  assert.equal(entry.problem,
    "Wet coat needs studio extension API 1. This studio supports 2 and 3. API 2: Rename tick to frame.");
  assert.equal(entry.label,"Wet coat");
  assert.match(problem(d=>{ d.api="1"; }),/"api"/);
});

test("the id is the folder name, and local- is for games only",()=>{
  assert.match(problem(null,"local-other"),/"local-wet-coat".*"local-other"/);
  assert.match(problem(d=>{ d.id="wet-coat"; },"wet-coat"),/must start with "local-"/);
  assert.match(problem(null,"local-wet-coat",ENGINE("web")),/"local-" is reserved for game extensions/);
  assert.match(problem(d=>{ d.id="local-"; },"local-"),/"id"/);
});

test("a linked extension file or folder is refused",()=>{
  const p=project(), outside=project();
  outside.add(WET_COAT);
  mkdirSync(join(p.root,GAME),{recursive:true});
  link(join(outside.root,GAME,"local-wet-coat"),join(p.root,GAME,"local-wet-coat"));
  p.add({...WET_COAT,id:"local-good"});
  assert.match(problems(p)["local-wet-coat"],/link/);
  assert.equal(problems(p)["local-good"],undefined);
  const whole=project();
  link(join(outside.root,GAME),join(whole.root,GAME));
  assert.match(list(whole)[0].problem,/link/);
});

test("the preview file must be a plain .js file inside the game",()=>{
  const stage=(path,setup)=>problem((d,p)=>{ setup?.(p); d.preview={stage:path}; });
  assert.match(stage("prototypes/other/coat.js",p=>p.put("prototypes/other/coat.js",EFFECT)),/outside the game/);
  for (const path of ["../coat.js","/etc/coat.js","C:/coat.js","prototypes/fox-run/../../coat.js","prototypes\\fox-run\\a.js"])
    assert.match(stage(path),/not a project path/,path);
  assert.match(stage("prototypes/fox-run/missing.js"),/not found/);
  assert.match(stage("prototypes/fox-run/coat.ts",p=>p.put("prototypes/fox-run/coat.ts",EFFECT)),/\.js file/);
  assert.match(stage("prototypes/fox-run/big.js",p=>p.put("prototypes/fox-run/big.js","/".repeat(600*1024))),/512 KiB/);
  assert.match(stage("prototypes/fox-run/bytes.js",p=>p.put("prototypes/fox-run/bytes.js",Buffer.from([0x80,0x81]))),/UTF-8/);
  assert.match(stage("prototypes/fox-run/linked/wet-coat.js",
    p=>link(join(p.root,"prototypes/fox-run/src/render"),join(p.root,"prototypes/fox-run/linked"))),/link/);
});

test("the preview file can never be harness state or git, wherever the game folder is",()=>{
  for (const path of [".playdreams/scripts/a.js",".PlayDreams/a.js",".git/hooks/a.js","src/.git/a.js"]) {
    const p=project();
    p.put(".playdreams/config.json",{engine:"web",gameDir:".",gameDirMode:"repo-root"});
    p.put(path,EFFECT);
    p.add({...WET_COAT,preview:{stage:path}});
    assert.match(list(p)[0].problem,/\.playdreams or \.git/,path);
  }
});

test("an effect may import three.js and its viewer addons, nothing else",()=>{
  const effect=source=>problem((_,p)=>p.put(STAGE,source));
  const body="export function mount() { return {}; }\n";
  assert.equal(effect(`import * as THREE from "three";\nimport { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";\n`+body),undefined);
  assert.equal(effect(`// import old from "./old.js"\n`+body),undefined);
  assert.equal(effect(`const words = ["import", "from"];\n`+body),undefined);
  assert.equal(effect(`/* import old from "./old.js"\n   import("./older.js") */\nconst a = 1; // from "./old.js"\n`+body),undefined);
  assert.equal(effect(`const help = 'import "./x.js"';\n`+body),undefined);
  for (const start of [`const a = "/*";`,"const a = `/*`;",`const a = /[/*]/;`,`const a = "//"; `])
    assert.match(effect(start+` import x from "./game.js"; const b = "*/";\n`+body),/"\.\/game\.js"/,start);
  assert.match(effect(`/* a */ const x = await import /* b */ ("three");\n`+body),/import\(\)/);
  assert.match(effect(`/* export function mount() {} */\n`),/mount/);
  assert.match(effect(`import{speed}from"./game.js";\n`+body),/"\.\/game\.js"/);
  assert.match(effect(`import { speed } from "./game.js";\n`+body),/"\.\/game\.js"/);
  assert.match(effect(`export * from "../x.js";\n`+body),/"\.\.\/x\.js"/);
  assert.match(effect(`import "https://example.com/x.js";\n`+body),/"https:/);
  assert.match(effect(`import {\n  a,\n} from\n  "lodash";\n`+body),/"lodash"/);
  assert.match(effect(`import { Sky } from "three/addons/objects/Sky.js";\n`+body),/Sky\.js/);
  assert.match(effect(`const x = await import("three");\n`+body),/import\(\)/);
  assert.match(effect("const x = 1;\n"),/mount/);
  assert.match(effect("const mount = 1; export const x = 1;\n"),/mount/);
  assert.equal(effect("const mount = () => ({});\nexport { mount };\n"),undefined);
  // About 500 KB. A pattern that starts again at every export takes minutes here.
  const start=performance.now();
  assert.match(effect("export \n".repeat(60_000)),/mount/);
  assert.ok(performance.now()-start<5000,"linear");
});

test("the preview kind fits the engine, and an extension may have none",()=>{
  assert.match(problem(d=>{ d.preview=CLOAK.preview; }),/preview/);
  assert.equal(problem(d=>{ delete d.preview; }),undefined);
  const p=project("unity");
  p.add({...CLOAK,preview:{prefab:"Assets/../Secrets/{id}.prefab"}});
  assert.match(list(p,"unity")[0].problem,/preview/);
  const g=project("godot"), scene=path=>{ g.add({...COAT,preview:{scene:path}}); return list(g,"godot")[0].problem; };
  for (const path of ["res://fox.tscn","res://characters/{id}.tscn","res://a b/{id}/look-1.tscn"]) assert.equal(scene(path),undefined,path);
  for (const path of ["res://../{id}.tscn","C:/x.tscn","res:///x.tscn","res://a/../x.tscn","user://x.tscn","res://x.gd","res://.godot/x.tscn"])
    assert.match(scene(path),/preview/,path);
});

test("an extension for another engine is not listed",()=>{
  const p=project();
  p.add(CLOAK);
  p.add({...WET_COAT,id:"wet-coat",engine:"unity"},"wet-coat",ENGINE("web"));
  assert.deepEqual(list(p),[]);
  p.add(WET_COAT);
  assert.deepEqual(list(p).map(e=>e.id),["local-wet-coat"]);
});

test("one bad file never hides a good one, and shows no local path",()=>{
  const p=project();
  p.put(GAME+"/local-a/extension.json","{ not json");
  p.put(GAME+"/local-b/notes.txt","no extension file here");
  p.put(GAME+"/local-c/extension.json","[]");
  p.put(GAME+"/local-d/extension.json"," ".repeat(40000));
  p.put(GAME+"/README.md","not an extension");
  p.add(WET_COAT);
  const found=list(p);
  assert.deepEqual(found.map(e=>e.id),["local-a","local-b","local-c","local-d","local-wet-coat"]);
  for (const e of found.slice(0,4)) {
    assert(e.problem,e.id);
    assert(!e.problem.includes(p.root) && !/[\\]/.test(e.problem),e.problem);
    assert.deepEqual([e.fields,e.preview],[[],null]);
  }
  assert.equal(found[4].problem,undefined);
});

function routes(host,extra) {
  const get={};
  register({paths:{characters:join(import.meta.dirname,"missing")},generation:"g",extensions:host,
    auth:{checkRequest:req=>({ok:req.allowed})},routes:{get:(k,f)=>get[k]=f},...extra});
  return get;
}
const q=new URLSearchParams();

test("GET extensions needs the session and lists what is there now",async()=>{
  const p=project(), get=routes(p.host());
  assert.throws(()=>get.extensions({},q),/Access denied/);
  assert.deepEqual(await get.extensions({allowed:true},q),{ok:true,engine:"web",extensions:[],generation:"g"});
  p.add(WET_COAT);
  assert.deepEqual((await get.extensions({allowed:true},q)).extensions.map(e=>e.id),["local-wet-coat"]);
  assert.equal(await get.extensions({allowed:true},new URLSearchParams("x=1")),null);
  rmSync(join(p.root,GAME),{recursive:true});
  assert.deepEqual((await get.extensions({allowed:true},q)).extensions,[]);
});

test("a host without the extension folders answers an empty list",async()=>{
  assert.deepEqual((await routes(undefined).extensions({allowed:true},q)).extensions,[]);
});

test("the game folder is read again for each request",()=>{
  const p=project();
  p.add(WET_COAT);
  assert.equal(list(p)[0].problem,undefined);
  writeFileSync(join(p.root,"prototypes/registry.json"),JSON.stringify({active:"x",prototypes:{x:{status:"active"}}}));
  assert.match(list(p)[0].problem,/outside the game/);
});
