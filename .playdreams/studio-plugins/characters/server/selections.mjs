import { randomUUID } from "node:crypto";
import { hash, readJson } from "./node-compat.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { revisionBytes } from "./library.mjs";
import { topology } from "./topology.mjs";
import { geometry } from "./inspect.mjs";
import { currentElements } from "./elements.mjs";
import { install, safe } from "./draft-files.mjs";
import { screenshot } from "./screenshot.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/selection.json");

function check(ok) { if (!ok) throw Error("Invalid or stale selection"); }
function ids(values) {
  const bytes=Buffer.alloc(values.length*4);
  values.forEach((id,i)=>bytes.writeUInt32LE(id,i*4));
  return bytes.toString("base64");
}

export function region(topo,faces) {
  check(topo.primitives.length===1 && Array.isArray(faces) && faces.length && faces.length<=topo.faces &&
    faces.every(i=>Number.isSafeInteger(i) && i>=0 && i<topo.faces) && new Set(faces).size===faces.length);
  const {positions,indices}=topo.primitives[0],vertices=new Set(),anchors=Buffer.alloc(12*faces.length);
  const sorted=faces.toSorted((a,b)=>a-b);
  sorted.forEach((face,i)=>{
    const [a,b,c]=indices.subarray(face*3,face*3+3);
    vertices.add(a).add(b).add(c);
    for (let j=0;j<3;j++)
      anchors.writeFloatLE((positions[3*a+j]+positions[3*b+j]+positions[3*c+j])/3,12*i+4*j);
  });
  return {faces:[{prim:0,tris:ids(sorted)}],vertices:[{prim:0,ids:ids([...vertices].sort((a,b)=>a-b))}],
    anchors:anchors.toString("base64")};
}

export function stale(record,rev,topo) {
  return record.rev!==rev || record.sourceGlb!==topo.sourceGlb || record.topoHash!==topo.topoHash;
}

export async function saveSelection(ctx,query,body,req) {
  const {id,rev,sha}=Object.fromEntries(query),root=ctx.paths.characters;
  check(query.size===3 && id && rev && sha && ctx.canWrite(req)===true);
  const image=await screenshot(body.png);
  const model=await revisionBytes(root,id,rev);
  check(model.sha===sha && ctx.canWrite(req)===true);
  const topo=topology(model.bytes),dir=join(root,id);
  const {faces,mode,visibleOnly,view,labelsSha}=body;
  check(topo.topoHash===body.topoHash);
  const selection=region(topo,faces),saved=currentElements(dir,topo);
  check(saved && saved.record.labelsSha===labelsSha);
  const first=saved.labels[faces[0]];
  const element=faces.every(i=>saved.labels[i]===first)?saved.record.elements.find(e=>e.label===first).id:"mixed";
  const key="sel-"+randomUUID(),name=key+".png";
  const record={id:key,rev,sourceGlb:topo.sourceGlb,topoHash:topo.topoHash,labelsSha,
    ...selection,element,mode,visibleOnly,view,screenshot:{sha256:"sha256:"+hash("sha256",image),path:"selections/"+name}};
  check(matches(schema,record) && view.fov<180);
  if (view.restPose) check(view.clip==="" && view.time===0);
  else {
    const {g,data}=geometry(model.bytes);
    const clips=(g.animations??[]).filter(a=>a.name===view.clip);
    check(clips.length===1 && clips[0].samplers.some(s=>data[s.input].at(-1)>=view.time));
  }
  const folder=join(dir,"selections");
  safe(dir);
  mkdirSync(folder,{recursive:true});
  safe(folder);
  install(folder,name,image,true,image.length);
  const bytes=Buffer.from(JSON.stringify(record)+"\n");
  install(folder,key+".json",bytes,true,bytes.length);
  return {id:key,element,count:faces.length};
}
