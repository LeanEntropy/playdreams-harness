import { mkdirSync } from "node:fs";
import { readJson } from "../server/node-compat.mjs";
import { join } from "node:path";
import { mixPoses } from "../client/face.js";
import { matches } from "../server/schema.mjs";
import { faceClips, facePoses } from "../server/poses.mjs";
import { revisionBytes } from "../server/library.mjs";
import { inspectExport } from "../server/inspect.mjs";
import { safe, install } from "../server/draft-files.mjs";
import { buildFace } from "../server/exporters/face.mjs";
const character = readJson("schemas/character.json");
const selection = readJson("schemas/selection.json");
const pose = readJson("schemas/face-pose.json");
const clip = readJson("schemas/face-clip.json");

const digest={type:"string",pattern:"^[a-f0-9]{64}$"};
const model={id:character.properties.id,rev:selection.properties.rev};
const pins={...model,sha:digest};
const previous={type:"string",pattern:"^([a-f0-9]{64})?$"};
const object=(properties,required=Object.keys(properties))=>({type:"object",properties,required,additionalProperties:false});
const unit={type:"number",minimum:0,maximum:1};
// The host accepts closed objects and homogeneous arrays only.
const {name,dur}=clip.properties,time=clip.$defs.time;
const {head,tags}=pose.properties;
const channels=pose.properties.weights.propertyNames.enum;
const weights=object(Object.fromEntries(channels.map(n=>[n,unit])),[]);
const manual=object({name,head,tags,weights,from:{type:"string",enum:["manual"]}});
const cue=object({time,name:{type:"string",enum:clip.properties.visemes.items.prefixItems[1].enum}});
const take=object({name,dur,visemes:{type:"array",maxItems:1001,items:cue},
  blinks:{type:"array",maxItems:1001,items:time},
  keys:{type:"array",minItems:1,maxItems:1001,items:object({time,head,weights})}});

function action(name,description,schema,write=true) {
  return {name,description,schema,kind:"domain",scope:write?"write":"read",...(write?{target:"checkout"}:{}),
    button:false,paid:false,destructive:false,annotations:{readOnlyHint:!write,destructiveHint:false}};
}
export const faceActions=[
  action("char_face_info","Inspect the revision for ARKit morph names and return its model SHA.",object(model),false),
  action("char_face_pose","List saved poses, load by key, mix key with second at amount 0 to 1, or save a manual pose with JPEG data URL image and previous from list.",
    object({...pins,op:{type:"string",enum:["list","load","mix","save"]},key:digest,second:digest,amount:unit,
      additive:{type:"boolean"},pose:manual,image:{type:"string",maxLength:19999},previous},["id","rev","sha","op"])),
  action("char_face_clip","List clips, save clip with previous from list, or export by key to an unpublished face GLB draft.",
    object({...pins,op:{type:"string",enum:["list","save","export"]},key:digest,clip:take,previous},["id","rev","sha","op"]))
];

export function bindFace(ctx) {
  for (const action of faceActions) ctx.mcp.bind(action.name,async args=>{
    try {
      if (matches(action.schema,args)) {
        const result=await run(ctx,action.name,args);
        if (result) return result;
      }
    } catch { /* Keep project paths private. */ }
    throw Error("Face data unavailable or changed");
  });
}

async function run(ctx,name,{id,rev,sha,op,...args}) {
  if (name==="char_face_info") {
    const model=await revisionBytes(ctx.paths.characters,id,rev);
    const names=new Set(inspectExport(model.bytes).morphs);
    const supported=channels.filter(n=>names.has(n));
    return {sha:model.sha,method:supported.length?"morphs":"none",supported};
  }
  const poses=name==="char_face_pose",query=new URLSearchParams({id,rev,sha});
  if (op==="export") {
    if (!args.key || ctx.canWrite()!==true) return;
    query.set("clip",args.key);
    const {glb,...receipt}=await buildFace(ctx,query);
    if (ctx.canWrite()!==true) return;
    const face=join(ctx.paths.characters,id,"face"),dir=join(face,"exports");
    safe(face);
    mkdirSync(dir,{recursive:true});
    safe(dir);
    const file=receipt.sha256+".glb";
    install(dir,file,glb,true,glb.length);
    return {...receipt,path:"face/exports/"+file};
  }
  let edit;
  if (op==="save") {
    if (args.previous===undefined || ctx.canWrite()!==true) return;
    edit={previous:args.previous||null,...(poses?{pose:args.pose,image:args.image,replace:null}:
      {...args.clip,visemes:args.clip.visemes.map(({time,name})=>[time,name])})};
    if (Buffer.byteLength(JSON.stringify(edit))>(poses?32768:1048576)) return;
  }
  const library=await (poses?facePoses:faceClips)({...ctx,readJson:req=>req,canWrite:()=>ctx.canWrite()},query,edit);
  if (!library) return;
  const version=library.previous??"";
  if (!poses) return {previous:version,clips:library.clips};
  const find=key=>library.poses.find(p=>p.key===key)?.pose;
  if (op==="load") return find(args.key);
  if (op==="mix") {
    const a=find(args.key),b=find(args.second);
    if (a && b && args.amount!==undefined) return mixPoses(a,b,args.amount,args.additive);
    return;
  }
  return {previous:version,poses:library.poses.map(({key,pose})=>({key,name:pose.name}))};
}
