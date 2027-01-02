import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { hash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, mask } from "./builders.mjs";
import { layoutHash } from "../server/regions.mjs";
import { register, startLocalJobs } from "../plugin.mjs";
import { openJobs } from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
const sqlite=await loadSqlite();

// A 2048² baseline grayscale JPEG. All 256² blocks have zero DC difference
// and immediate end-of-block, one zero bit each. Every pixel decodes to 128.
function grayTriangle(skinned=false,bone) {
  const table=Buffer.from([1,...Array(16).fill(0)]);
  const jpeg=Buffer.concat([
    Buffer.from("ffd8ffdb004300","hex"),Buffer.alloc(64,1),
    Buffer.from("ffc0000b080800080001011100","hex"),
    Buffer.from("ffc4002600","hex"),table,Buffer.from([16]),table,
    Buffer.from("ffda0008010100003f00","hex"),Buffer.alloc(256*256/4),Buffer.from("ffd9","hex")
  ]);
  const bin=Buffer.alloc(68+Math.ceil(jpeg.length/4)*4);
  for (const offset of [12,28,44,56]) bin.writeFloatLE(1,offset);
  bin.writeUInt16LE(1,62);
  bin.writeUInt16LE(2,64);
  jpeg.copy(bin,68);
  const skin=Buffer.alloc(24);
  for (const offset of [12,16,20]) skin[offset]=255;
  return fixture({
    animations:undefined,skins:undefined,scene:0,
    images:[{bufferView:3,mimeType:"image/jpeg"}],textures:[{source:0}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}],
    bufferViews:[{buffer:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:24},
      {buffer:0,byteOffset:60,byteLength:6},{buffer:0,byteOffset:68,byteLength:jpeg.length},
      ...(skinned?[0,12].map(n=>({buffer:0,byteOffset:bin.length+n,byteLength:12})):[])],
    meshes:[{primitives:[{material:0,attributes:{POSITION:0,TEXCOORD_0:1},indices:2}]}],
    accessors:[{count:3,type:"VEC3",componentType:5126,bufferView:0,min:[0,0,0],max:[1,1,0]},
      {count:3,type:"VEC2",componentType:5126,bufferView:1},
      {count:3,type:"SCALAR",componentType:5123,bufferView:2},
      ...(skinned?[4,5].map(bufferView=>({count:3,type:"VEC4",componentType:5121,bufferView,normalized:bufferView===5})):[])],
    ...(skinned?{
      nodes:[{mesh:0,skin:0},bone?{name:bone}:{}],skins:[{joints:[1]}],
      meshes:[{primitives:[{material:0,attributes:{POSITION:0,TEXCOORD_0:1,JOINTS_0:3,WEIGHTS_0:4},indices:2}]}]
    }:{})
  },skinned?Buffer.concat([bin,skin]):bin);
}

export function setup(t,atlas=false) {
  const root = makeTempDir("outfit-");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id="hero", rev="r0-legacy", dir=join(root,id), folder=join(dir,"revs",rev);
  // Header-only JPEG stub for the fake decoder. Never pass this fixture to Blender.
  const binary=Buffer.alloc(atlas ? 52 : 36);
  if (atlas) binary.write("ffd8ffc0000808080008000101020304",36,"hex");
  const data = atlas==="skinned" ? grayTriangle(true) : atlas==="rigged" ? grayTriangle(true,"Hand") : atlas==="gray" ? grayTriangle() : fixture({
    ...(atlas ? {
      images:[{bufferView:1,mimeType:"image/jpeg"}],textures:[{source:0}],
      materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}],
      bufferViews:[{buffer:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:12},{buffer:0,byteOffset:48,byteLength:4}]
    } : {}),
    meshes:[{primitives:[{material:0,attributes:{POSITION:0,TEXCOORD_0:1},indices:2}]}],
    accessors:[{count:3,type:"VEC3",componentType:5126,bufferView:0},
      {count:3,type:"VEC2",componentType:5126,bufferView:0},
      {count:3,type:"SCALAR",componentType:5123,bufferView:0,byteOffset:24}]
  },binary);
  const model=hash("sha256",data), uvHash=layoutHash(data), masks=join(dir,"masks",uvHash);
  mkdirSync(folder,{recursive:true});
  mkdirSync(masks,{recursive:true});
  const json=(path,obj)=>writeFileSync(path,JSON.stringify(obj));
  json(join(dir,"character.json"),{schemaVersion:1,id,name:"Hero",role:"player",kind:"biped",
    tags:[],sourceArtIds:[],workspaceRev:rev});
  json(join(folder,"rev.json"),{id:rev,parent:null,inputs:{script:"test",scriptHash:"sha256:"+model},outputs:{glb:"sha256:"+model}});
  writeFileSync(join(folder,"model.glb"),data);
  function update(i) {
    const rows=Buffer.alloc(2049*2048);
    rows[i]=255;
    const png=mask(rows,2048), sha256=hash("sha256",png);
    writeFileSync(join(masks,"regions.png"),png);
    json(join(masks,"regions.json"),{model,uvHash,sha256,region:"jumper",texels:1,shared:0});
    return sha256;
  }
  const payload={rev,model,uvHash,mask:update(1),previous:"",jumper:"#56c4d5"};
  // The art direction's swatches. The tests save the three legacy jumper colours as palette hexes.
  const swatches=["#56c4d5","#e27696","#98bf73"].map((hex,i)=>({name:"tint"+i,hex}));
  function mount(canWrite=()=>true,extra={}) {
    const handlers={}, bind=(key,fn)=>{handlers[key]=fn;};
    const ctx={paths:{characters:root},canWrite,swatches,...extra};
    register({...ctx,mcp:{bind}});
    register({...ctx,routes:{get:bind,post:bind},generation:"live",
      auth:{checkRequest:r=>({ok:r.token && r.origin==="local"})},readJson:r=>r.body});
    return handlers;
  }
  const args=patch=>({id,kind:"outfit",payload:{...payload,...patch}});
  const req={method:"POST",token:true,origin:"local",headers:{"x-pd-generation":"live"},body:args()};
  const read=async()=> (await mount().regions(req,new URLSearchParams({id,rev,sha:model})))?.draft;
  return {mount,req,args,read,update,dir:join(dir,"outfits"),root};
}

export async function registration(t,atlas=true) {
  const project=setup(t,atlas);
  const {mount,args,root}=project;
  const {outfitRev}=await mount().char_draft(args());
  const {rev,model,mask,uvHash}=args().payload;
  const pins={id:"hero",rev,model,mask,uvHash,outfitRev};
  const ctx={paths:{characters:root,jobs:join(root,"jobs")},generation:"test",isCurrent:()=>true,sqlite};
  const drafts=join(root,"hero","revs",".drafts");
  const source=join(root,"hero","revs",rev,"model.glb");
  return {...project,pins,ctx,drafts,source};
}

export async function publishHost(ctx,worker={}) {
  const records=new Map();
  // Also runs as source text in child hosts, so it loads node:sqlite and node:path itself.
  // The host fence (ctx.contain): here, the project root stands in for the game dir.
  const {isAbsolute,relative,sep}=await import("node:path");
  const contain=p=>{ const r=relative(ctx.paths.projectRoot,p); return !(r===".." || r.startsWith(".."+sep) || isAbsolute(r)); };
  Object.assign(ctx,{config:{engine:"web",enablePublish:true},contain,recoverWorkers:async()=>{},sqlite:await import("node:sqlite").catch(()=>null),
    isCurrent:()=>true,canWrite:()=>true,jobActor:()=>({type:"agent",name:"astra",via:"mcp"}),trustedTint:()=>true,blenderRun(){},
    ...worker,registry:{records:()=>records,append:e=>records.set(e.artId,e)}});
  ctx.localJobs=await startLocalJobs(ctx);
}

export async function publishFixture(t,generation="test",atlas=true) {
  const {pins,ctx,root,source}=await registration(t,atlas);
  const target=join(root,"export"), manifest=join(target,"manifest.json");
  mkdirSync(target);
  Object.assign(ctx.paths,{projectRoot:root,exportRoots:{"web-three":target}});
  const owner=openJobs(ctx,()=>({glb:readFileSync(source),sha256:pins.model}));
  let record;
  try { ({record}=await owner.start(pins,{type:"agent",name:"astra",via:"mcp"}).completion); }
  finally { owner.close(); }
  const input={job:record.id,revision:record.revision};
  ctx.generation=generation;
  await publishHost(ctx);
  return {ctx,root,input,manifest,source,model:pins.model};
}
