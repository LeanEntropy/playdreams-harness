import { mkdirSync } from "node:fs";
import { hash, readJson } from "./node-compat.mjs";
import { join } from "node:path";
import { safe,read,install } from "./draft-files.mjs";
import { revisionBytes } from "./library.mjs";
import { matches } from "./schema.mjs";
const clipSchema = readJson("schemas/face-clip.json");
const schema = readJson("schemas/face-pose.json");

const digest=bytes=>hash("sha256",bytes);
export const valid=pose=>matches(schema,pose) && pose.name.trim()===pose.name && !!pose.name;
const thumbnail=s=>typeof s==="string" && s.length<20000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(s);

// Scope the pointer list to the exact model. Rebuilt heads need explicit review.
export async function facePoses(ctx,query,req) {
  const id=query.get("id"),root=ctx.paths.characters;
  const edit=req && await ctx.readJson(req,32768);
  const {sha}=await revisionBytes(root,id,query.get("rev"));
  if (query.size!==3 || query.get("sha")!==sha) return null;
  const face=join(root,id,"face"),dir=join(face,"poses"),file=sha+".library.json";
  let previous=null,index=[];
  try {
    safe(face);
    safe(dir);
    const bytes=read(join(dir,file),1500000);
    index=JSON.parse(bytes);
    previous=digest(bytes);
  } catch (err) { if (err.code!=="ENOENT") throw err; }
  if (!Array.isArray(index) || index.length>64) return null;
  const poses=index.map(({key,image})=>{
    if (!/^[a-f0-9]{64}$/.test(key) || !thumbnail(image)) throw Error("Invalid pose pointer");
    const bytes=read(join(dir,key+".json"),32768),pose=JSON.parse(bytes);
    if (digest(bytes)!==key || !valid(pose)) throw Error("Invalid pose");
    return {key,image,pose};
  });
  if (req) {
    const {pose,image,replace}=edit;
    const i=replace===null?poses.length:poses.findIndex(p=>p.key===replace);
    if (previous!==edit.previous || i<0 || i>=64 || !valid(pose) || pose.from!=="manual" ||
        !thumbnail(image) || poses.some((p,j)=>i!==j && p.pose.name===pose.name) || ctx.canWrite(req)!==true) return null;
    for (const path of [face,dir]) {
      mkdirSync(path,{recursive:true});
      safe(path);
    }
    const bytes=Buffer.from(JSON.stringify(pose)),key=digest(bytes);
    install(dir,key+".json",bytes,true,32768);
    poses[i]={key,image,pose};
    const list=Buffer.from(JSON.stringify(poses.map(({key,image})=>({key,image}))));
    install(dir,file,list,false);
    previous=digest(list);
  }
  return {poses,previous,generation:ctx.generation};
}

// Store snapshots independently of the editable expression library.
export function validClip(clip) {
  if (!matches(clipSchema,clip) || clip.name!==clip.name.trim()) return false;
  if (clip.capture) {
    const {channels,samples}=clip.capture;
    const names=schema.properties.weights.propertyNames.enum;
    if (new Set(channels).size!==channels.length || channels.some(n=>n==="tongueOut" || !names.includes(n))) return false;
    if (samples.some((row,i)=>row.length!==channels.length+1 || row[0]>clip.dur*1000 ||
        (i && row[0]<=samples[i-1][0]))) return false;
  }
  return [clip.poses.map(p=>p[0]),clip.visemes.map(v=>v[0]),clip.blinks].every(times=>
    times.every((t,i)=>t<=clip.dur && Math.round(t*100)/100===t && (!i || t>times[i-1])));
}

export function faceClips(ctx,query,req) {
  return clipLibrary(ctx,query,req,false);
}

export async function savedFace(ctx,query) {
  if (!query.has("clip")) throw Error("Missing clip");
  const take=await clipLibrary(ctx,query,undefined,true);
  if (!take) throw Error("Unknown face clip or model");
  return take;
}

async function clipLibrary(ctx,query,req,includeModel) {
  const id=query.get("id"),root=ctx.paths.characters,key=query.get("clip");
  const edit=req && await ctx.readJson(req,1048576);
  const {sha,bytes:model}=await revisionBytes(root,id,query.get("rev"));
  if (query.size!==(key===null?3:4) || query.get("sha")!==sha || (req && key!==null)) return null;
  const face=join(root,id,"face"),dir=join(face,"clips"),poses=join(face,"poses"),file=sha+".library.json";
  let previous=null,clips=[];
  try {
    safe(face);
    safe(dir);
    const bytes=read(join(dir,file),32768);
    clips=JSON.parse(bytes);
    previous=digest(bytes);
  } catch (err) { if (err.code!=="ENOENT") throw err; }
  if (!Array.isArray(clips) || clips.length>64 || clips.some(c=>typeof c.name!=="string" ||
      typeof c.key!=="string" || !/^[a-f0-9]{64}$/.test(c.key))) return null;
  if (key!==null) {
    const entry=clips.find(c=>c.key===key);
    if (!entry) return null;
    const bytes=read(join(dir,key+".json"),1048576),clip=JSON.parse(bytes);
    if (digest(bytes)!==key || !validClip(clip) || entry.name!==clip.name) return null;
    safe(poses);
    const keys=clip.poses.map(([time,pin])=>{
      const raw=read(join(poses,pin+".json"),32768),pose=JSON.parse(raw);
      if (digest(raw)!==pin || !valid(pose)) throw Error("Invalid clip pose");
      return {time,weights:pose.weights,head:pose.head};
    });
    return includeModel ? {clip,keys,bytes:model} : {clip,keys};
  }
  if (req) {
    const {name,keys,visemes,blinks,dur=4,capture}=edit;
    if (previous!==edit.previous || clips.length>=64 || clips.some(c=>c.name===name) ||
        !Array.isArray(keys) || keys.length>1001) return null;
    const snapshots=new Map(),channels=Object.keys(keys[0]?.weights??{}).sort().join();
    const pins=[];
    for (const {time,weights,head} of keys) {
      const pose={name:"Timeline",from:"manual",tags:[],weights,head};
      if (!valid(pose) || Object.keys(weights).sort().join()!==channels) return null;
      const raw=Buffer.from(JSON.stringify(pose)),pin=digest(raw);
      snapshots.set(pin,raw);
      pins.push([time,pin]);
    }
    const clip={name,dur,...(capture===undefined?{}:{capture}),fps:100,poses:pins,visemes,blinks,layer:"over-body"};
    if (!validClip(clip) || ctx.canWrite(req)!==true) return null;
    for (const path of [face,dir,poses]) {
      mkdirSync(path,{recursive:true});
      safe(path);
    }
    for (const [pin,raw] of snapshots) install(poses,pin+".json",raw,true,32768);
    const bytes=Buffer.from(JSON.stringify(clip)),pin=digest(bytes);
    install(dir,pin+".json",bytes,true,1048576);
    clips.push({name,key:pin});
    const list=Buffer.from(JSON.stringify(clips));
    install(dir,file,list,false);
    previous=digest(list);
  }
  return {clips,previous,generation:ctx.generation};
}
