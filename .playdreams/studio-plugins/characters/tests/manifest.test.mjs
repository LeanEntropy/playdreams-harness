import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { main } from "../../../scripts/characters-inspect-publish.mjs";
import { EXIT } from "../../../scripts/verdict.mjs";
import { decodeManifest, encodeManifest, tintSnapshot } from "../server/manifest.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import { inspectPublish } from "../server/inspect-publish.mjs";
import { matches } from "../server/schema.mjs";
import { exportFox } from "./builders.mjs";

const sha=b=>hash("sha256",b);
const read=path=>readFileSync(new URL("../"+path,import.meta.url));
const fox=exportFox(read("fixtures/fox/revs/r0-legacy/model.glb"));
const lantern=read("fixtures/lantern.glb");
const lanternRev="sha256:"+sha(read("fixtures/lantern.json"));
// Bone names from inspectExport on fixtures/fox/revs/r0-legacy/model.glb: "Head" and Tail1..Tail8.
const tail=Array.from({length:8},(_,i)=>"Tail"+(i+1));
const clip=Buffer.from(JSON.stringify({name:"blink",dur:1})+"\n");
const atlas=Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),Buffer.alloc(16)]);

function extras(over={}) {
  return {
    sockets:{head:{bone:"Head",pos:[0,0.1,0],quat:[0,0,0,1]}},
    loadouts:{night:{mode:"carry",items:[{socket:"head",item:"lantern",itemRev:lanternRev}]}},
    defaultLoadout:"night",
    springs:[{chain:tail,stiffness:400,damping:20,gravity:[0,-9.8,0],radius:0.02,
      colliders:[{bone:"Body",radius:0.1,offset:[0,0,0]}]}],
    faceClips:[{name:"blink",dur:1,bytes:clip}],
    eyeAtlas:{bytes:atlas},
    items:[{id:"lantern",rev:lanternRev,glb:lantern,
      license:{id:"CC0-1.0",source:"blender/lantern.py",author:"PlayDreams"}}],
    ...over
  };
}
function reviewed(glb,more,character="fox") {
  return {glb,decision:"apr_"+"a".repeat(24),extras:more,args:{character,revision:"r1-"+sha("revision"),
    outfitRev:sha("outfit"),format:"uncompressed-v1",output:"sha256:"+sha(glb),expectedManifest:null}};
}
const adapter=selectExporter({config:{engine:"godot"},paths:{exportRoots:{godot4:resolve("unused")}}}).adapter;
async function publish(more=extras()) {
  const root=makeTempDir("char-manifest-v2-");
  const files=await adapter.build(tintSnapshot(reviewed(fox,more)));
  for (const [path,bytes] of files) {
    mkdirSync(dirname(join(root,path)),{recursive:true});
    writeFileSync(join(root,path),bytes);
  }
  return {root,files};
}
const quiet={log(){},error(){}};

test("the fox with a head socket, a lantern loadout and a tail spring publishes a verified v2 manifest",async()=>{
  const {root,files}=await publish();
  const manifest=decodeManifest(files.get("manifest.json"));
  assert.equal(manifest.schemaVersion,2);
  const entry=manifest.characters.fox;
  assert.deepEqual(entry.sockets.head,{bone:"Head",pos:[0,0.1,0],quat:[0,0,0,1]});
  assert.equal(entry.defaultLoadout,"night");
  assert.deepEqual(entry.springs[0].chain,tail);
  const item=manifest.items.lantern;
  assert.equal(item.path,"items/lantern."+sha(lantern)+".glb");
  assert.deepEqual(item.license,{id:"CC0-1.0",source:"blender/lantern.py",author:"PlayDreams"});
  assert.deepEqual(files.get(item.path),lantern);
  assert.equal(entry.faceClips[0].path,"fox/face."+sha(clip)+".json");
  assert.deepEqual(files.get(entry.faceClips[0].path),clip);
  assert.equal(entry.eyeAtlas.path,"fox/eyes."+sha(atlas)+".png");
  for (const path of files.keys()) assert(!path.includes("..") && !path.startsWith("/"),path);
  const report=await inspectPublish(root);
  assert.deepEqual([report.conflicts,report.missing],[[],[]]);
  assert.deepEqual(report.assets.sort(),[item.path,entry.faceClips[0].path,entry.eyeAtlas.path].sort());
  assert.equal(await main([root],{io:quiet}),EXIT.pass);
});

test("a v1 manifest still validates and a plain publish stays two files",async()=>{
  const entry={rev:"r1-"+sha("r"),outfitRev:sha("o"),approval:"apr_"+"b".repeat(24),clips:[],
    files:{default:{path:"fox/fox."+sha("g")+".glb",sha256:sha("g"),decoders:[]}}};
  const v1={schemaVersion:1,prevHash:null,characters:{fox:entry},items:{}};
  assert.deepEqual(decodeManifest(encodeManifest(v1)),v1);
  assert.throws(()=>encodeManifest({...v1,characters:{fox:{...entry,defaultLoadout:"x"}}}),/Invalid/);
  const files=await adapter.build(tintSnapshot(reviewed(fox)));
  assert.equal(files.size,2);
  assert.equal(JSON.parse(files.get("manifest.json")).schemaVersion,2);
  const next=tintSnapshot({...reviewed(fox,extras(),"dog"),args:{...reviewed(fox,extras(),"dog").args,
    expectedManifest:sha(encodeManifest(v1))}},encodeManifest(v1));
  assert.deepEqual(next.manifest.characters.fox,entry);
});

test("a tampered item GLB fails the inspect CLI",async()=>{
  const {root,files}=await publish();
  const path=JSON.parse(files.get("manifest.json")).items.lantern.path;
  const bytes=Buffer.from(lantern);
  bytes[bytes.length-1]^=1;
  writeFileSync(join(root,path),bytes);
  assert.deepEqual((await inspectPublish(root)).conflicts,[path]);
  assert.equal(await main([root],{io:quiet}),EXIT.fail);
  assert.equal(await main([join(root,"missing")],{io:quiet}),EXIT.absent);
});

test("a loadout naming an unknown socket, item or bone is refused",()=>{
  const bad=[
    extras({loadouts:{night:{mode:"carry",items:[{socket:"tail",item:"lantern",itemRev:lanternRev}]}}}),
    extras({loadouts:{night:{mode:"carry",items:[{socket:"head",item:"torch",itemRev:lanternRev}]}}}),
    extras({defaultLoadout:"day"}),
    extras({sockets:{head:{bone:"Skull",pos:[0,0,0],quat:[0,0,0,1]}}}),
    extras({springs:[{...extras().springs[0],chain:["Tail1","Tail99"]}]}),
    extras({items:[{...extras().items[0],glb:Buffer.from("not a glb")}]})
  ];
  for (const more of bad) assert.throws(()=>tintSnapshot(reviewed(fox,more)));
});

test("socket files accept legacy hand names and the v2 socket-name pattern",()=>{
  const schema=JSON.parse(read("schemas/sockets.json"));
  const v1=JSON.parse(read("fixtures/compat/sockets-v1.json"));
  assert(matches(schema,v1));
  const named=name=>({...v1,sockets:[{...v1.sockets[0],name}]});
  assert(matches(schema,named("back_sheath")));
  for (const name of ["Hand_X","9a","hand-R",""]) assert(!matches(schema,named(name)),name);
});
