import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { hash, readJson } from "./node-compat.mjs";
import { read, safe } from "./draft-files.mjs";
import { matches } from "./schema.mjs";
import { current as socketPointer, samplePin, valid as validSocketSet } from "./items.mjs";
import { publishedValues } from "./extension-values.mjs";
import { springSchema } from "./springs.mjs";
import { valid as validPose, validClip } from "./poses.mjs";
const loadoutSchema = readJson("schemas/loadout.json");
const itemSchema = readJson("schemas/item.json");

// The v2 publish payload, read synchronously from the character's saved drafts: the same files the
// page's GET sockets, loadouts, items and face-clips routes serve, plus the rig's spring revision.
// Drafts for another model or revision are simply absent; changed or invalid bytes refuse the publish.
const sha=bytes=>hash("sha256",bytes);
const fail=what=>{ throw Error("Invalid saved "+what); };
const LEGACY_MODES={rowing:"reserved"};
// Only the packaged CC0 samples (blender/<name>.py in this package) can enter the item catalogue.
const SAMPLE_AUTHOR="PlayDreams";

function present(dir) {
  try { safe(dir); return true; }
  catch (err) { if (err.code==="ENOENT") return false; throw err; }
}

function socketSet(root,id,model) {
  const dir=join(root,id,"sockets");
  if (!present(dir)) return null;
  const digest=socketPointer(dir);
  if (!digest) return null;
  const bytes=read(join(dir,digest+".json"),4096), set=JSON.parse(bytes);
  if (sha(bytes)!==digest || !validSocketSet(set)) fail("socket set");
  return set.rigHash==="sha256:"+model ? {socketSetSha:"sha256:"+digest,...set} : null;
}

// One row per loadout name: the latest save of that name on the current socket set.
function loadoutRows(root,id,rev,set) {
  const dir=join(root,id,"loadouts");
  if (!set || !present(dir)) return [];
  const latest=new Map();
  for (const file of readdirSync(dir).sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const path=join(dir,file), bytes=read(path), stored=JSON.parse(bytes);
    const row={...stored,mode:LEGACY_MODES[stored.mode] ?? stored.mode};
    if (sha(bytes)+".json"!==file || !matches(loadoutSchema,row)) fail("loadout");
    if (row.rev!==rev || row.rigHash!==set.rigHash || row.socketSetSha!==set.socketSetSha) continue;
    const time=lstatSync(path).mtimeMs, prior=latest.get(row.name);
    if (!prior || time>=prior.time) latest.set(row.name,{time,row});
  }
  return [...latest.values()].map(({row})=>row).sort((a,b)=>a.name<b.name ? -1 : 1);
}

function catalogueItem(root,id,rev) {
  const dir=join(root,id);
  safe(root);
  safe(dir);
  const metadata=read(join(dir,"item.json")), item=JSON.parse(metadata);
  if ("sha256:"+sha(metadata)!==rev || !matches(itemSchema,item) || item.id!==id) fail("item");
  const glb=read(join(dir,"model.glb"),32*1024*1024);
  if (sha(glb)!==item.sha256) fail("item model");
  // The packaged sample pin the catalogue uses (plugin.json): metadata and GLB must be exactly it.
  // Drift from a pinned input is PLAN_CHANGED (publish.mjs passes the code through at commit).
  const pin=samplePin(id);
  if (!pin || !metadata.equals(pin.metadata) || sha(glb)!==pin.sha256)
    throw Object.assign(Error("the item is not its packaged sample"),{code:"PLAN_CHANGED",status:409});
  return {id,rev,license:{id:item.licence,source:item.source,author:SAMPLE_AUTHOR},glb};
}

// A spring draft belongs to the rig revision the tint was baked from, and to that exact GLB.
function springs(root,id,parent,glb) {
  if (!/^r1-[a-f0-9]{64}$/.test(parent ?? "")) return null;
  const dir=join(root,id,"revs",".drafts");
  let pointer;
  try { pointer=read(join(dir,parent+".spring"),67).toString(); }
  catch (err) { if (err.code==="ENOENT") return null; throw err; }
  if (!matches(springSchema.properties.id,pointer)) fail("spring pointer");
  const record=JSON.parse(read(join(dir,pointer+".json"),16384));
  const {id:recordId,...body}=record;
  if (recordId!==pointer || !matches(springSchema,record) || "r2-"+sha(JSON.stringify(body))!==recordId ||
      body.parent!==parent) fail("spring");
  if (body.glb!==glb) return null;
  const s=body.settings;
  return [{chain:[...s.joints],stiffness:s.stiffness,damping:s.damping,gravity:[0,s.gravity ? -s.gravity : 0,0],
    radius:s.strandRadius ?? 0,colliders:(s.colliders ?? []).map(c=>({bone:c.bone,radius:c.radius,offset:[...c.offset]}))}];
}

// Each saved take ships resolved: the clip with its pose pins replaced by the pinned keys.
function faceClips(root,id,model) {
  const face=join(root,id,"face"), dir=join(face,"clips"), poses=join(face,"poses");
  if (!present(face) || !present(dir)) return null;
  let list;
  try { list=JSON.parse(read(join(dir,model+".library.json"),32768)); }
  catch (err) { if (err.code==="ENOENT") return null; throw err; }
  if (!Array.isArray(list) || list.length>64) fail("face library");
  const clips=list.map(({name,key})=>{
    if (typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key)) fail("face library");
    const bytes=read(join(dir,key+".json"),1048576), clip=JSON.parse(bytes);
    if (sha(bytes)!==key || !validClip(clip) || clip.name!==name) fail("face clip");
    safe(poses);
    const keys=clip.poses.map(([time,pin])=>{
      const raw=read(join(poses,pin+".json"),32768), pose=JSON.parse(raw);
      if (sha(raw)!==pin || !validPose(pose)) fail("face pose");
      return {time,weights:pose.weights,head:pose.head};
    });
    const {poses:_pins,...take}=clip;
    return {name,dur:clip.dur,bytes:Buffer.from(JSON.stringify({...take,keys})+"\n")};
  });
  return clips.length ? clips : null;
}

/** Host default for publishExtras: (ctx, character, tint lineage, engine) => the v2 payload or null. */
export function storeExtras(ctx,character,lineage,engine) {
  const root=ctx.paths.characters, glb=lineage.inputs.glb, model=glb.slice(7), rev=lineage.parent;
  const extras={};
  const set=socketSet(root,character,model);
  if (set) {
    const [{name,bone,pos,quat}]=set.sockets;
    extras.sockets={[name]:{bone,pos:[...pos],quat:[...quat]}};
  }
  const rows=ctx.paths.items ? loadoutRows(root,character,rev,set) : [];
  if (rows.length) {
    const refs=new Map();
    extras.loadouts=Object.fromEntries(rows.map(row=>[row.name,{mode:row.mode,
      items:row.items.map(({socket,item,itemRev})=>{
        if ((refs.get(item) ?? itemRev)!==itemRev) fail("loadout items");
        refs.set(item,itemRev);
        return {socket,item,itemRev};
      })}]));
    if (refs.size) extras.items=[...refs].sort(([a],[b])=>a<b ? -1 : 1)
      .map(([item,itemRev])=>catalogueItem(ctx.paths.items,item,itemRev));
  }
  const chains=springs(root,character,rev,glb);
  if (chains) extras.springs=chains;
  const clips=faceClips(root,character,model);
  if (clips) extras.faceClips=clips;
  const looks=engine ? publishedValues(ctx,character,engine) : null;
  if (looks) extras.extensions=looks;
  return Object.keys(extras).length ? extras : null;
}
