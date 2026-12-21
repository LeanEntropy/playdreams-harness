import { createHash } from "node:crypto";
import { hash, readJson } from "./node-compat.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safe,read,install } from "./draft-files.mjs";
import { revisionBytes } from "./library.mjs";
import { geometry } from "./inspect.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/clip-events.json");

// Ignore packing offsets, unrelated clips, materials and image data.
export function clipKeys(bytes) {
  const {g,data}=geometry(bytes);
  return (g.animations??[]).map((clip,index)=>{
    const name=String(clip.name??index+1);
    const digest=createHash("sha256").update(JSON.stringify([index,name]));
    let duration=0;
    for(const {target,sampler} of clip.channels) {
      const {input,output,interpolation="LINEAR"}=clip.samplers[sampler];
      const times=data[input],values=data[output];
      digest.update(JSON.stringify([target.node,g.nodes[target.node].name,target.path,interpolation,
        times.constructor.name,times.length,values.constructor.name,values.length]));
      digest.update(times).update(values);
      duration=Math.max(duration,times.at(-1));
    }
    return {name:name.slice(0,80),index,hash:"sha256:"+digest.digest("hex"),duration};
  });
}

export async function clipEvents(ctx,query,req) {
  const id=query.get("id"), index=query.get("clip");
  if (query.size!==4 || !/^(0|[1-9]\d{0,2})$/.test(index)) return null;
  const edit=req && await ctx.readJson(req,32768);
  const root=ctx.paths.characters;
  const {bytes,sha}=await revisionBytes(root,id,query.get("rev"));
  if (query.get("sha")!==sha) return null;
  const clip=clipKeys(bytes)[Number(index)];
  if (!clip?.duration) return null;
  const dir=join(root,id,"events"),file=clip.hash.slice(7)+".json";
  const valid=row=>matches(schema,row) && row.clipHash===clip.hash &&
    row.events.every((e,i,list)=>e.seconds<=clip.duration && (!i || list[i-1].seconds<=e.seconds));
  let record={clipHash:clip.hash,events:[]},previous=null;
  try {
    safe(dir);
    const raw=read(join(dir,file),32768);
    record=JSON.parse(raw);
    if (!valid(record)) return null;
    previous=hash("sha256",raw);
  } catch (err) { if (err.code!=="ENOENT") throw err; }
  if (req) {
    if (!edit || edit.previous!==previous || !valid(edit.record) || ctx.canWrite(req)!==true) return null;
    record=edit.record;
    const raw=Buffer.from(JSON.stringify(record));
    mkdirSync(dir,{recursive:true});
    safe(dir);
    install(dir,file,raw,false);
    previous=hash("sha256",raw);
  }
  return {record,previous,generation:ctx.generation};
}
