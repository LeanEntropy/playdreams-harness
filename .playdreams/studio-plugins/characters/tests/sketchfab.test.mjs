import {test} from "node:test";
import assert from "node:assert/strict";
import {register} from "../plugin.mjs";
import {searchSketchfab} from "../server/sketchfab.mjs";

test("public metadata only, with fixed provider and no credential or archive forwarding",async()=>{
  const uid="a".repeat(32), q="lamp &count=90";
  const thumbnail="https://media.sketchfab.com/models/"+uid+"/thumbnails/a/a.jpeg";
  const model={uid,isDownloadable:true,isAgeRestricted:false,name:"Lamp",user:{username:"Ana"},
    faceCount:16,vertexCount:8,animationCount:0,tags:[{name:"rigged"}],license:{label:"CC0"},
    thumbnails:{images:[{url:thumbnail+"?private"},{url:thumbnail}]},archives:{glb:"private"}};
  const result=await searchSketchfab(q,async(url,opts)=>{
    const u=new URL(url);
    assert.equal(u.origin+u.pathname,"https://api.sketchfab.com/v3/search");
    assert.deepEqual([...u.searchParams],[["type","models"],["downloadable","true"],["count","12"],["q",q]]);
    assert.equal(opts.credentials,"omit");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.headers,undefined);
    return {ok:true,json:async()=>({results:[model,{...model,isAgeRestricted:true},
      {...model,uid:"../bad"},{...model,isDownloadable:false}]})};
  });
  assert.deepEqual(result.models,[{uid,name:"Lamp",author:"Ana",licence:"CC0",downloadable:true,
    thumbnail,faces:16,vertices:8,clips:0,hints:["rigged"],url:"https://sketchfab.com/3d-models/"+uid}]);
  await assert.rejects(searchSketchfab("lamp",async()=>{throw Error("private");}),/^Error: Sketchfab unavailable$/);
});

test("Sketchfab route and MCP accept queries only",async()=>{
  let route,search;
  register({paths:{characters:import.meta.dirname},auth:{checkRequest:req=>({ok:req.allowed})},
    routes:{get(name,fn){if(name==="sketchfab") route=fn;}}});
  assert.throws(()=>route({},new URLSearchParams("q=lamp")),/Access denied/);
  assert.equal(await route({allowed:true},new URLSearchParams("q=a&q=b")),null);
  register({paths:{characters:import.meta.dirname},mcp:{bind(name,fn){if(name==="char_sketchfab_search") search=fn;}}});
  for (const args of [{q:" "},{q:"x".repeat(121)},{q:"lamp",download:true}])
    await assert.rejects(search(args),/unavailable/);
});

import {createImports} from "../server/sketchfab-import.mjs";
import {readFileSync} from "node:fs";
import {hash} from "node:crypto";
import {crc32} from "node:zlib";
import {fixture} from "./builders.mjs";

const lantern=readFileSync(new URL("../fixtures/lantern.glb",import.meta.url));
const uid="b".repeat(32),args={uid,use:"item"};
const by={label:"CC BY",url:"https://creativecommons.org/licenses/by/4.0/"};
const zero={label:"CC0",url:"https://creativecommons.org/publicdomain/zero/1.0/"};
function setup(bytes=lantern) {
  const model={uid,name:"Lamp",isDownloadable:true,isAgeRestricted:false,
    user:{uid:"a".repeat(32),username:"ana",displayName:"Ana"},license:by};
  const state={model,fetches:0,owner:false};
  const imports=createImports({generation:"g",isCurrent:()=>true,
    provider:{metadata:async()=>model,fetchBytes:async id=>{
      state.fetches++;
      assert.equal(id,uid);
      return bytes;
    }},
    approvals:{
      confirm:async({meta})=>{
        state.binding={planDigest:meta.planDigest,requestId:"request",generation:"g"};
        return {status:"needs_confirmation",requestId:"request"};
      },
      consumeOwner:async binding=>{assert.deepEqual(binding,state.binding); return state.owner;},
      ownerCurrent:()=>state.owner
    }});
  register({sketchfabImports:{draft:imports.draft},canWrite:()=>true,
    mcp:{bind(name,fn){if(name==="char_sketchfab_import") state.draft=fn;}}});
  state.complete=()=>imports.complete("request");
  return state;
}

function zip() {
  const h=Buffer.alloc(39),d=Buffer.alloc(55),e=Buffer.alloc(22);
  h.writeUInt32LE(0x04034b50);
  h.writeUInt16LE(20,4);
  h.writeUInt32LE(crc32(lantern),14);
  for(const offset of [18,22]) h.writeUInt32LE(lantern.length,offset);
  h.writeUInt16LE(9,26);
  h.write("model.glb",30);
  d.writeUInt32LE(0x02014b50);
  h.copy(d,6,4,30);
  h.copy(d,46,30);
  e.writeUInt32LE(0x06054b50);
  for(const offset of [8,10]) e.writeUInt16LE(1,offset);
  e.writeUInt32LE(d.length,12);
  e.writeUInt32LE(h.length+lantern.length,16);
  return Buffer.concat([h,lantern,d,e]);
}

test("MCP can only draft and each owner grant binds the intended use",async()=>{
  const s=setup();
  await assert.rejects(s.draft({...args,approved:true}));
  await assert.rejects(s.draft({...args,use:"other"}));
  const draft=await s.draft(args);
  assert.equal(draft.status,"needs-approval");
  assert.equal(s.fetches,0);
  const other=setup();
  await other.draft({...args,use:"face-template"});
  assert.notEqual(s.binding.planDigest,other.binding.planDigest);
  await assert.rejects(s.complete(),/refused/);
  s.owner=true;
  await assert.rejects(s.complete(),/refused/);
  assert.equal(s.fetches,0);
});

test("changed identity, availability or terms require a new decision before fetch",async()=>{
  for(const change of [{uid:"c".repeat(32)},{license:zero},{isDownloadable:false},
    {license:{...by,url:zero.url}},{user:{uid:"d".repeat(32),username:"ana",displayName:"Ana"}}]){
    const s=setup();
    await s.draft(args);
    s.owner=true;
    Object.assign(s.model,change);
    await assert.rejects(s.complete(),/refused/);
    assert.equal(s.fetches,0);
  }
  for(const label of ["CC BY-NC","CC BY-ND","Standard"]){
    const s=setup();
    s.model.license={...by,label};
    await assert.rejects(s.draft(args));
  }
});

test("approved direct and stored GLBs carry both hashes and linked attribution",async()=>{
  for(const bytes of [lantern,zip()]){
    const s=setup(bytes);
    if(bytes===lantern) s.model.license=zero;
    const draft=await s.draft(args);
    draft.plan.use="character";
    s.owner=true;
    const {glb,record,credits}=await s.complete();
    assert.deepEqual(glb,lantern);
    assert.equal(record.use,"item");
    assert.equal(record.sha256,hash("sha256",lantern));
    assert.equal(record.archiveSha256,hash("sha256",bytes));
    for(const value of [uid,"Ana",record.authorUrl,s.model.license.url,"unchanged"]) assert(credits.includes(value));
    await assert.rejects(s.complete());
    assert.equal(s.fetches,1);
  }
});

test("quarantine rejects traversal, links, extra entries, expansion, corruption and external resources",async()=>{
  const bad=[fixture({buffers:[{byteLength:36,uri:"other.bin"}]}),Buffer.alloc(32*1024*1024+117)];
  for(const mutate of [
    b=>{b.write("../mo.glb",30);b.write("../mo.glb",b.length-31);},
    b=>b.writeUInt32LE(0xa0000000,b.length-39),
    b=>b.writeUInt16LE(2,b.length-12),
    b=>b.writeUInt32LE(0xffffffff,22),
    b=>b[42]^=1
  ]) {
    const bytes=zip();
    mutate(bytes);
    bad.push(bytes);
  }
  for(const bytes of bad){
    const s=setup(bytes);
    await s.draft(args);
    s.owner=true;
    await assert.rejects(s.complete(),/refused/);
    assert.equal(s.fetches,1);
  }
});
