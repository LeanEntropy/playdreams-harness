import { join } from "node:path";
import { hash, readJson } from "./node-compat.mjs";
import { mkdirSync, readdirSync } from "node:fs";
import { safe, read, install } from "./draft-files.mjs";
import { readFile } from "node:fs/promises";
import { revisionBytes } from "./library.mjs";
import { matches } from "./schema.mjs";
import { inspectGlb } from "./inspect.mjs";
const loadoutSchema = readJson("schemas/loadout.json");
const pointer = readJson("schemas/socket-draft.json");
// Shipped sample items: fixtures/<id>.json and fixtures/<id>.glb, both pinned in plugin.json.
const samples = ["lantern"].map(id=>readJson("fixtures/"+id+".json"));
const itemSchema = readJson("schemas/item.json");
const schema = readJson("schemas/sockets.json");
const manifest = readJson("plugin.json");

// Keep the initial hand-authored file readable before the first pointer exists.
export function current(dir) {
  try {
    const draft=JSON.parse(read(join(dir,"draft.json")));
    if (!matches(pointer,draft)) throw Error("Invalid socket draft");
    return draft.socketSetSha.slice(7);
  } catch (err) { if (err.code!=="ENOENT") throw err; }
  const files=readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f));
  return files.length===1 ? files[0].slice(0,64) : null;
}

export function valid(set) {
  if (!matches(schema,set)) return false;
  const [socket]=set.sockets;
  return socket.scale.every(x=>x===1) && Math.hypot(...socket.pos)<=1 &&
    Math.abs(Math.hypot(...socket.quat)-1)<=1e-6;
}

export async function sockets(root,id,rev,sha,edit,canWrite) {
  const model=await revisionBytes(root,id,rev);
  if (model.sha!==sha) return null;
  const dir=join(root,id,"sockets");
  safe(dir);
  const digest=current(dir);
  if (!digest) return null;
  const bytes=read(join(dir,digest+".json"),4096);
  const set=JSON.parse(bytes);
  if (hash("sha256",bytes)!==digest || !valid(set) || set.rigHash!=="sha256:"+sha) return null;
  const [socket]=set.sockets;
  const g = JSON.parse(model.bytes.subarray(20,20+model.bytes.readUInt32LE(12)));
  const index = g.nodes.findIndex(n=>n.name===socket.bone);
  if (g.nodes.filter(n=>n.name===socket.bone).length!==1 ||
      !g.skins?.some(s=>s.joints.includes(index))) return null;
  const previous="sha256:"+digest;
  if (edit===undefined) return {ok:true,socketSetSha:previous,...set};
  if (edit?.previous!==previous || Object.keys(edit).length!==3 || canWrite()!==true) return null;
  const next={rigHash:set.rigHash,parent:previous,sockets:[{...socket,pos:edit.pos,quat:edit.quat}]};
  if (!valid(next)) return null;
  // Synchronous compare and swap on the host. Pin the seed before installing a second file.
  const data=Buffer.from(JSON.stringify(next));
  const key=hash("sha256",data);
  const point=socketSetSha=>install(dir,"draft.json",Buffer.from(JSON.stringify({socketSetSha})),false);
  if (set.parent===null) point(previous);
  install(dir,key+".json",data,true,4096);
  point("sha256:"+key);
  return {ok:true,socketSetSha:"sha256:"+key,...next};
}

// The packaged sample `id` as the catalogue serves it: its exact metadata bytes and the GLB digest
// plugin.json pins. Null for any id that is not a valid packaged sample.
export function samplePin(id) {
  const item=samples.find(s=>s.id===id), file="fixtures/"+id+".glb";
  if (!item || !matches(itemSchema,item) || item.sha256!==manifest.sha256[file]) return null;
  return {metadata:Buffer.from(JSON.stringify(item)),sha256:item.sha256};
}

export async function items() {
  const list=[];
  for (const item of samples) {
    const file = "fixtures/"+item.id+".glb";
    const bytes = await readFile(new URL("../"+file,import.meta.url));
    const sha = hash("sha256",bytes);
    if (!matches(itemSchema,item) || sha !== item.sha256 || sha !== manifest.sha256[file]) return null;
    const stats = inspectGlb(bytes);
    if (stats.skinned || stats.clips.length) return null;
    list.push({...item,glb:bytes.toString("base64")});
  }
  return {ok:true,items:list};
}

function ensure(dir) {
  try { mkdirSync(dir); } catch (err) { if (err.code!=="EEXIST") throw err; }
  safe(dir);
}

// v1 wrote "rowing" for both hands reserved. Read it as "reserved"; it can never be written.
const LEGACY_MODES = {rowing:"reserved"};

// Only packaged CC0 sample items can enter this catalogue. The revision covers the
// source, licence and pivot as well as the GLB digest. Never replace a local item.
export async function loadouts(paths,id,rev,sha,edit,canWrite) {
  const catalog=await items();
  const set=await sockets(paths.characters,id,rev,sha);
  if (!catalog || !set) return null;
  const dir=join(paths.characters,id,"loadouts");
  const entries=new Map(catalog.items.map(({glb,...item})=>{
    const metadata=Buffer.from(JSON.stringify(item));
    return [item.id,{item,metadata,itemRev:"sha256:"+hash("sha256",metadata),model:Buffer.from(glb,"base64")}];
  }));
  function record(name,mode,itemId) {
    const entry=entries.get(itemId);
    return {name,rev,rigHash:set.rigHash,socketSetSha:set.socketSetSha,mode,
      items:mode==="carry" ? [{socket:set.sockets[0].name,item:entry?.item.id,itemRev:entry?.itemRev,
        grip:{pos:(entry?.item.grip ?? [0,0,0]).map(x=>-x),quat:[0,0,0,1]}}] : []};
  }
  if (edit!==undefined) {
    const keys=Object.keys(edit ?? {}).filter(k=>k!=="item");
    const itemId=edit?.item ?? catalog.items[0]?.id;
    const row=record(edit?.name,edit?.mode,itemId);
    if (keys.length!==3 || edit.socketSetSha!==set.socketSetSha || (edit.item!==undefined && !entries.has(edit.item)) ||
        !matches(loadoutSchema,row) || canWrite()!==true) return null;
    if (row.items.length) {
      const {item,metadata,model}=entries.get(itemId), itemDir=join(paths.items,item.id);
      ensure(paths.items);
      ensure(itemDir);
      install(itemDir,"model.glb",model,true,model.length);
      install(itemDir,"item.json",metadata,true);
    }
    ensure(dir);
    const bytes=Buffer.from(JSON.stringify(row)), key=hash("sha256",bytes);
    install(dir,key+".json",bytes,true);
    return {ok:true,loadoutRev:"sha256:"+key,...row};
  }
  const list=[];
  try { safe(dir); } catch (err) {
    if (err.code==="ENOENT") return {ok:true,loadouts:list};
    throw err;
  }
  const registered=new Set();
  for (const file of readdirSync(dir).sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const bytes=read(join(dir,file)), stored=JSON.parse(bytes);
    const row={...stored,mode:LEGACY_MODES[stored.mode] ?? stored.mode};
    if (hash("sha256",bytes)+".json"!==file || !matches(loadoutSchema,row)) return null;
    if (row.rev!==rev || row.rigHash!==set.rigHash || row.socketSetSha!==set.socketSetSha) continue;
    const itemId=row.items[0]?.item;
    if (row.items.length && !entries.has(itemId)) return null;
    if (JSON.stringify(record(stored.name,stored.mode,itemId))!==bytes.toString()) return null;
    if (row.items.length && !registered.has(itemId)) {
      const {metadata,model}=entries.get(itemId), itemDir=join(paths.items,itemId);
      safe(paths.items);
      safe(itemDir);
      if (!read(join(itemDir,"item.json")).equals(metadata) ||
          !read(join(itemDir,"model.glb"),model.length).equals(model)) return null;
      registered.add(itemId);
    }
    // The stored bytes stay pinned by loadoutRev, so publishing copies them unchanged.
    list.push(Object.defineProperty({loadoutRev:"sha256:"+file.slice(0,64),...row},"stored",{value:bytes}));
  }
  return {ok:true,loadouts:list};
}
