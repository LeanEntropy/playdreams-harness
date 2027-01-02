// Extension values in a publish (plan 2026-12-23, 3.7 and Task 7): the saved values travel in the
// plan, the approval list and the manifest, a change after the list was shown is refused, and a
// broken extension neither blocks a publish nor drops a look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { register } from "../plugin.mjs";
import { matches } from "../server/schema.mjs";
import { readJson } from "../server/node-compat.mjs";
import { decodeManifest, encodeManifest } from "../server/manifest.mjs";
import { planDigest, planPublish, publishTint } from "../server/publish.mjs";
import { CLOAK, WET_COAT, project } from "./extension-fixtures.mjs";
import { publishFixture } from "./publish-fixture.mjs";

const APPROVAL="apr_"+"5".repeat(24);
const LINE="Wet coat: Wetness 0.4, Fur length 0.06";
const NOTE=" (not checked: the extension could not be read)";

/** A reviewed draft of "hero" in a project with the example extension. */
async function hero(t,engine="web",extension=WET_COAT) {
  const f=await publishFixture(t), p=project(engine);
  if (extension) p.add(extension);
  const load=()=>{ f.ctx.extensions=p.host(engine); };
  load();
  f.ctx.config.engine=engine;
  const profile={web:"web-three",godot:"godot4",unity:"unity"}[engine];
  f.ctx.paths.exportRoots={[profile]:join(f.root,"export")};
  const save=(values,id="local-wet-coat",on=engine)=>{
    const dir=join(f.root,"hero","extensions",on);
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,id+".json"),JSON.stringify({schemaVersion:1,extension:id,engine:on,dataVersion:1,values}));
  };
  const plan=()=>planPublish(f.ctx,undefined,f.input);
  return {...f,p,load,save,plan,publish:(frozen=plan())=>publishTint(f.ctx,frozen,APPROVAL),
    entry:()=>JSON.parse(readFileSync(f.manifest)).characters.hero};
}
const using=(fn,...rest)=>async t=>{
  const f=await hero(t,...rest);
  try { await fn(f,t); } finally { f.ctx.localJobs.close(); }
};

test("a character without saved values has no block, no list and the same manifest bytes",using(async f=>{
  const plan=f.plan();
  assert.equal(plan.includes,null);
  assert.equal(plan.extrasSha256,null);
  await f.publish(plan);
  assert.equal(Object.hasOwn(f.entry(),"extensions"),false);
  const bytes=readFileSync(f.manifest);
  assert(encodeManifest(decodeManifest(bytes)).equals(bytes));
}));

test("the saved values are in the plan's list and in the manifest",using(async f=>{
  f.save({wetness:.4,fur:.06});
  const plan=f.plan();
  assert.deepEqual(plan.includes.extensions,[LINE]);
  assert.equal((await f.publish(plan)).status,"published");
  assert.deepEqual(f.entry().extensions,{"local-wet-coat":{values:{wetness:.4,fur:.06}}});
  assert.equal(JSON.parse(readFileSync(f.manifest)).schemaVersion,2);
  // Only the values change: the same model file, another manifest.
  const file=f.entry().files.default.path;
  f.save({wetness:1,fur:.06});
  await f.publish();
  assert.equal(f.entry().files.default.path,file);
  assert.equal(f.entry().extensions["local-wet-coat"].values.wetness,1);
}));

test("a value changed after the plan is refused and nothing is written",using(async f=>{
  f.save({wetness:.4,fur:.06});
  const plan=f.plan();
  f.save({wetness:.5,fur:.06});
  assert.notEqual(planDigest(f.plan()),planDigest(plan));
  await assert.rejects(f.publish(plan),{code:"PLAN_CHANGED"});
  assert.deepEqual(readdirSync(join(f.root,"export")),[]);
}));

test("an old record with a new field gives the panel, the plan and the game the same value",using(async f=>{
  f.save({wetness:.4,fur:.06,gone:1});
  f.p.add({...WET_COAT,dataVersion:2,fields:[...WET_COAT.fields,{key:"mud",type:"toggle",label:"Mud",default:true}]});
  const get={};
  register({paths:f.ctx.paths,extensions:f.ctx.extensions,auth:{checkRequest:()=>({ok:true})},
    routes:{get:(k,fn)=>get[k]=fn}});
  const [card]=(await get["extension-values"]({},new URLSearchParams("id=hero"))).extensions;
  assert.deepEqual(f.plan().includes.extensions,[LINE+", Mud on"]);
  await f.publish();
  assert.deepEqual(f.entry().extensions["local-wet-coat"].values,card.values);
  assert.deepEqual(card.values,{wetness:.4,fur:.06,mud:true});
}));

test("values of another engine stay out",using(async f=>{
  f.save({wind:.8,wetness:0},"local-cloak-weather","unity");
  assert.equal(f.plan().includes,null);
  f.save({wetness:.4,fur:.06});
  await f.publish();
  assert.deepEqual(Object.keys(f.entry().extensions),["local-wet-coat"]);
}));

test("a missing or refused extension still publishes its values, listed as not checked",using(async f=>{
  f.save({wetness:.4,fur:.06});
  rmSync(join(f.p.root,".playdreams/studio-extensions"),{recursive:true});
  assert.deepEqual(f.plan().includes.extensions,["local-wet-coat: wetness 0.4, fur 0.06"+NOTE]);
  f.p.add({...WET_COAT,api:9});
  assert.deepEqual(f.plan().includes.extensions,["Wet coat: wetness 0.4, fur 0.06"+NOTE]);
  await f.publish();
  assert.deepEqual(f.entry().extensions,{"local-wet-coat":{values:{wetness:.4,fur:.06}}});
}));

test("a list line holds plain text only",using(async f=>{
  f.save({look:"a\u202eb\nc"},"local-gone");
  assert.equal(f.plan().includes.extensions[0],"local-gone: look a b c"+NOTE);
}));

test("a saved file that cannot be read stops the publish, by name",using(async f=>{
  f.save({wetness:.4,fur:.06});
  writeFileSync(join(f.root,"hero/extensions/web/local-wet-coat.json"),"{");
  assert.throws(f.plan,{code:"VALUES_UNREADABLE",message:/Wet coat.*Save them again/});
}));

test("a manifest that would be too large is refused at the plan, with its size and the extensions",using(async f=>{
  await f.publish();
  const manifest=JSON.parse(readFileSync(f.manifest)), {hero:entry}=manifest.characters;
  const full=n=>{
    const characters={hero:entry};
    for (let i=0;i<n;i++) characters["c"+i]={...entry,clips:Array(200).fill("x".repeat(80)),
      files:{default:{...entry.files.default,path:`c${i}/c${i}.${entry.files.default.sha256}.glb`}}};
    return encodeManifest({...manifest,characters});
  };
  let n=1;
  try { for (;;n++) full(n); } catch { n--; }
  let bytes=full(n);
  // Fill the rest, so the few bytes of the values are what goes over.
  const last=JSON.parse(bytes);
  last.characters["c"+(n-1)].extensions={"local-other":{values:{a:1}}};
  const room=1024*1024-encodeManifest(last).length-60;
  for (let left=room,i=0;left>120;i++) {
    const text="y".repeat(Math.min(64,left-100)), key="k"+i;
    last.characters["c"+(n-1)].extensions["local-other"].values[key]=text;
    left=1024*1024-encodeManifest(last).length-60;
  }
  bytes=encodeManifest(last);
  writeFileSync(f.manifest,bytes);
  f.plan();
  f.save({wetness:.4,fur:.06});
  assert.throws(f.plan,e=>e.code==="MANIFEST_TOO_LARGE" && /1,04\d,\d{3} bytes/.test(e.message) &&
    /local-wet-coat/.test(e.message) && /local-other/.test(e.message));
  assert(readFileSync(f.manifest).equals(bytes));
}));

test("godot: changed values reach the manifest and cause no reimport",using(async f=>{
  await f.publish();
  const side=join(f.root,"export",f.entry().files.default.path+".import");
  writeFileSync(side,'[remap]\n\nimporter="scene"\n\n[params]\n\nimport_script/path="res://a.gd"\n_subresources={}\n');
  await f.publish();
  const first=readFileSync(side,"utf8");
  assert.match(first,/playdreams_manifest/);
  // The game reads the values from manifest.json while it runs (character_extensions.gd).
  for (const glow of [.2,.3]) {
    f.save({glow},"local-glow");
    await f.publish();
    assert.deepEqual(f.entry().extensions,{"local-glow":{values:{glow}}});
    assert.equal(readFileSync(side,"utf8"),first);
  }
  // Anything the import script does read still marks the model.
  f.ctx.publishExtras=()=>({loadouts:{A:{mode:"free",items:[]}},defaultLoadout:"A"});
  await f.publish();
  assert.notEqual(readFileSync(side,"utf8"),first);
},"godot",null));

test("unity: the answer names the manifest that must be imported in the editor",using(async f=>{
  f.save({wind:.8,wetness:0},"local-cloak-weather");
  const result=await f.publish();
  assert.equal(result.importInUnity,"export/manifest.json");
  assert.deepEqual(f.entry().extensions,{"local-cloak-weather":{values:{wind:.8,wetness:0}}});
},"unity",CLOAK));

/** The page's two publish routes, with a host that approves what it is given. */
function page(f) {
  const post={}, seen=[];
  register({...f.ctx,generation:"test",auth:{checkRequest:()=>({ok:true})},readJson:req=>req.body,
    approvePublish:(_req,plan)=>{ seen.push(plan); return {status:"approved",approval:APPROVAL,plan}; },
    routes:{get(){},post:(k,fn)=>post[k]=fn}});
  const send=route=>(body=f.input)=>post[route]({method:"POST",headers:{"x-pd-generation":"test"},body},new URLSearchParams());
  return {seen,plan:send("publish-plan"),publish:send("publish")};
}

test("the page gets the plan first, and publishes values only with the digest of that plan",using(async f=>{
  f.save({wetness:.4,fur:.06});
  const {seen,plan,publish}=page(f);
  const shown=await plan();
  assert.equal(shown.ok,true);
  assert.deepEqual(shown.plan.includes.extensions,[LINE]);
  assert.match(shown.planDigest,/^[0-9a-f]{64}$/);
  assert.deepEqual(readdirSync(join(f.root,"export")),[]);
  for (const body of [f.input,{...f.input,planDigest:"0".repeat(64)}]) {
    const refused=await publish(body);
    assert.deepEqual([refused.ok,refused.status,refused.code],[false,409,"PLAN_CHANGED"]);
    assert.match(refused.error,/check the list/i);
  }
  f.save({wetness:.5,fur:.06});
  assert.equal((await publish({...f.input,planDigest:shown.planDigest})).code,"PLAN_CHANGED");
  assert.equal(seen.length,0,"no refused click asks for an approval");
  const again=await plan();
  assert.equal((await publish({...f.input,planDigest:again.planDigest})).status,"published");
  assert.equal(f.entry().extensions["local-wet-coat"].values.wetness,.5);
  assert.equal(await plan({...f.input,more:1}),null);
}));

test("a page publish without values needs no digest, and a refusal the user can act on keeps its text",using(async f=>{
  const {plan,publish}=page(f);
  assert.equal((await publish()).status,"published");
  f.save({});
  writeFileSync(join(f.root,"hero/extensions/web/local-wet-coat.json"),"{");
  for (const answer of [await plan(),await publish()]) assert.equal(answer.code,"VALUES_UNREADABLE");
}));

test("the manifest block is closed: known names, plain values",()=>{
  const schema=readJson("schemas/manifest.json"), block={...schema.$defs.extensions,$defs:schema.$defs};
  const ok=v=>matches(block,v);
  assert(ok({"local-x":{values:{a:1,b:true,c:"x"}}}));
  for (const bad of [{X:{values:{}}},{"local-x":{}},{"local-x":{values:{a:[1]}}},{"local-x":{values:{A:1}}},
    {"local-x":{values:{},label:"x"}},{"local-x":{values:{a:"x".repeat(65)}}}]) assert.equal(ok(bad),false,JSON.stringify(bad));
});
