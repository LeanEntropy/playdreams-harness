import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { publishFixture } from "./publish-fixture.mjs";
import { planPublish, publishTint } from "../server/publish.mjs";
import { markSidecar } from "../server/godot-imports.mjs";

const SCRIPT='import_script/path="res://addons/playdreams_characters/character_import.gd"\n';
const sidecar=(rest="_subresources={}\n")=>"[remap]\n\nimporter=\"scene\"\n\n[params]\n\n"+SCRIPT+rest+"gltf/naming_version=2\n";
const A="a".repeat(64), B="b".repeat(64);
const marks=text=>[...text.matchAll(/"playdreams_manifest": "([^"]*)"/g)].map(m=>m[1]);

test("a mark is added once, replaced on change and left alone when current",()=>{
  const user='_subresources={\n"materials": {\n"M": {\n"use_external/enabled": false\n}\n}\n}\n';
  for (const text of [sidecar(),sidecar(""),sidecar(user),sidecar().replaceAll("\n","\r\n")]) {
    const first=markSidecar(text,A);
    assert.deepEqual(marks(first),[A]);
    assert.equal(markSidecar(first,A),null);
    const next=markSidecar(first,B);
    assert.equal(next,first.replace(A,B));
    assert.deepEqual(marks(markSidecar(next,B,"0123")),[B+"-0123"]);
    assert.equal(markSidecar(markSidecar(next,B,"0123"),B),null,"a salted mark is current too");
  }
  assert.match(markSidecar(sidecar(user),A),/"use_external\/enabled": false/);
  // Godot writes its own keys first when it saves the sidecar again.
  const saved=sidecar(user.replace(/\n\}\n$/,',\n"playdreams_manifest": "'+A+'"\n}\n'));
  assert.equal(markSidecar(saved,A),null);
  assert.deepEqual(marks(markSidecar(saved,B)),[B]);
});

test("a GLB without an import script is not ours to mark",()=>{
  assert.equal(markSidecar(sidecar().replace(SCRIPT,'import_script/path=""\n'),A),null);
});

async function godotHost(t,profile) {
  const f=await publishFixture(t,"test","rigged");
  f.ctx.config.engine=profile==="godot4" ? "godot" : "web";
  f.ctx.paths.exportRoots={[profile]:join(f.root,"export")};
  let n=0, x=0;
  f.ctx.publishExtras=()=>({sockets:{hand_R:{bone:"Hand",pos:[x,0,0],quat:[0,0,0,1]}}});
  const publish=()=>publishTint(f.ctx,planPublish(f.ctx,undefined,f.input),"apr_"+String(n++).padStart(24,"0"));
  await publish();
  const {path}=JSON.parse(readFileSync(f.manifest)).characters.hero.files.default;
  return {...f,publish,move:()=>{ x++; },side:join(f.root,"export",path+".import")};
}
const closing=(profile,fn)=>async t=>{
  const f=await godotHost(t,profile);
  try { await fn(f); } finally { f.ctx.localJobs.close(); }
};

test("a godot publish marks the sidecar when the manifest entry changed, not for a new approval",
  closing("godot4",async f=>{
    assert.equal(existsSync(f.side),false,"a publish never creates a sidecar");
    writeFileSync(f.side,sidecar());
    await f.publish();
    const first=readFileSync(f.side,"utf8");
    assert.equal(marks(first).length,1,"an unmarked sidecar (older harness) is caught up");
    await f.publish();
    assert.equal(readFileSync(f.side,"utf8"),first);
    f.move();
    const result=await f.publish();
    assert.equal(result.reimportInGodot,undefined);
    assert.notDeepEqual(marks(readFileSync(f.side,"utf8")),marks(first));
  }));

test("a mark always lands in a later second: Godot compares whole-second modification times",
  closing("godot4",async f=>{
    writeFileSync(f.side,sidecar());
    const second=Math.floor(Date.now()/1000)+60;
    utimesSync(f.side,second,second);
    await f.publish();
    assert.equal(marks(readFileSync(f.side,"utf8")).length,1);
    assert.equal(Math.floor(statSync(f.side).mtimeMs/1000),second+1);
  }));

test("a sidecar that cannot be marked is reported and the publish stands",closing("godot4",async f=>{
  writeFileSync(f.side,sidecar());
  const contain=f.ctx.contain;
  f.ctx.contain=p=>!p.endsWith(".import") && contain(p);
  const result=await f.publish();
  assert.equal(result.status,"published");
  assert.equal(result.reimportInGodot?.length,1);
  assert.equal(readFileSync(f.side,"utf8"),sidecar());
}));

test("a godot publish says when the game's import script is an old one",closing("godot4",async f=>{
  assert.equal(Object.hasOwn(await f.publish(),"updateGodotImporter"),false,"an older host cannot tell");
  let old=true;
  f.ctx.oldGodotImporter=()=>old;
  assert.equal((await f.publish()).updateGodotImporter,true);
  old=false;
  assert.equal(Object.hasOwn(await f.publish(),"updateGodotImporter"),false);
}));

test("a web publish leaves a sidecar alone",closing("web-three",async f=>{
  f.ctx.oldGodotImporter=()=>assert.fail("only Godot is asked");
  writeFileSync(f.side,sidecar());
  f.move();
  await f.publish();
  assert.equal(readFileSync(f.side,"utf8"),sidecar());
}));
