import { regions } from "./regions.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { draftState } from "./outfit.mjs";
import { atlasMesh,diagnose,tintMask } from "./parts-atlas.mjs";
import { randomUUID } from "node:crypto";
import { appendFileSync,mkdirSync,readdirSync } from "node:fs";
import { join } from "node:path";
import { revisionBytes } from "./library.mjs";
import { topology } from "./topology.mjs";
import { read,safe,install } from "./draft-files.mjs";
import { currentElements,saveElements } from "./elements.mjs";
import { stale,region } from "./selections.mjs";
import { matches } from "./schema.mjs";
const selection = readJson("schemas/selection.json");
const event = readJson("schemas/request-event.json");

function check(ok) { if (!ok) throw Error("Request unavailable"); }
const limit=1024*1024;
const fields=event.oneOf[0].properties;

function names(dir,schema,ext) {
  try {
    safe(dir);
    return readdirSync(dir).filter(n=>n.endsWith(ext)).map(n=>n.slice(0,-ext.length)).filter(n=>matches(schema,n));
  } catch(e) { if (e.code==="ENOENT") return []; throw e; }
}
function history(dir,id) {
  check(matches(fields.id,id));
  safe(dir);
  const lines=read(join(dir,id+".jsonl"),limit).toString();
  check(lines.endsWith("\n"));
  return lines.slice(0,-1).split("\n").map((line,i)=>{
    const row=JSON.parse(line);
    check(matches(event,row) && row.id===id && (i?["note","attempt"].includes(row.ev):row.ev==="filed"));
    return row;
  });
}

export async function requests(ctx,{id,rev,sha},input,actor,req) {
  const root=ctx.paths.characters;
  const model=await revisionBytes(root,id,rev);
  check(model.sha===sha);
  const topo=topology(model.bytes),dir=join(root,id);
  const folder=join(dir,"requests"),saved=join(dir,"selections");
  let labels;
  try { labels=currentElements(dir,topo)?.record.labelsSha; }
  catch { /* An incompatible draft makes historical selections stale. */ }
  const who=actor();
  const lookup=key=>{
    check(matches(fields.selection,key));
    safe(saved);
    const raw=read(join(saved,key+".json"),32*limit),record=JSON.parse(raw);
    check(matches(selection,record) && record.id===key && record.screenshot.path==="selections/"+key+".png");
    const state=stale(record,rev,topo)||labels!==record.labelsSha?"stale":"open";
    return {record,state,digest:hash("sha256",raw)};
  };
  if (input.op==="list") {
    const selections=names(saved,fields.selection,".json").map(key=>{
      const {record,state}=lookup(key);
      return {id:key,element:record.element,state};
    });
    const cards=names(folder,fields.id,".jsonl").map(key=>{
      const [first]=history(folder,key);
      return {...first,state:selections.find(s=>s.id===first.selection)?.state??"stale"};
    });
    return {selections,cards:cards.sort((a,b)=>b.at.localeCompare(a.at))};
  }

  const rows=["status","note","diagnose","rebake"].includes(input.op)?history(folder,input.request):[];
  const key=rows[0]?.selection??input.selection;
  const {record,state,digest}=lookup(key);
  const dispatch=(route,args)=>ctx.localJobs.dispatch(ctx,req,route,args);
  if (input.op==="status") {
    const history=rows.map(row=>{
      if (row.ev!=="attempt") return row;
      try {
        const job=dispatch("job-status",{id:row.job});
        check(job.char===id && job.params.repair.request===row.id);
        return {...row,state:job.state,draftRev:job.revision,...(job.reason && {reason:job.reason})};
      } catch { return {...row,state:"unavailable"}; }
    });
    return {state,history};
  }
  const image=read(join(saved,key+".png"),12*limit);
  check("sha256:"+hash("sha256",image)===record.screenshot.sha256);
  const bytes=Buffer.from(record.faces[0].tris,"base64");
  check(bytes.length%4===0);
  const faces=Array.from({length:bytes.length/4},(_,i)=>bytes.readUInt32LE(i*4));
  if (state==="open") {
    const derived=region(topo,faces);
    check(derived.anchors===record.anchors && derived.vertices[0].ids===record.vertices[0].ids &&
      derived.faces[0].tris===record.faces[0].tris);
  }
  function append(row) {
    check(matches(event,row) && row.note.trim());
    const line=Buffer.from(JSON.stringify(row)+"\n"),name=row.id+".jsonl";
    mkdirSync(folder,{recursive:true});
    safe(folder);
    if (rows.length) {
      const path=join(folder,name);
      safe(path,limit-line.length);
      appendFileSync(path,line,{flush:true});
    } else install(folder,name,line,true,limit);
    return {id:row.id,state,history:[...rows,row]};
  }
  if (input.op==="diagnose" || input.op==="rebake") {
    check(state==="open");
    const mask=await regions(root,id,rev,sha);
    const saved=currentElements(dir,topo);
    check(mask && saved?.record.labelsSha===labels);
    actor();
    const code=id=>saved.record.elements.find(e=>e.id===id).label;
    const mesh=atlasMesh(model.bytes),top=code("top");
    const draft=draftState(root,id,mask);
    const eligible=rows[0].type==="extend-region" && rows[0].provider==="blender" &&
      ctx.localJobs && draft.tints && draft.tints.jumper!=="#ffffff";
    if (input.op==="diagnose") {
      return {mask:mask.sha256,...(eligible?{outfitRev:draft.previous,jumper:draft.tints.jumper}:{}),
        ...diagnose(mesh,saved.labels,top,code("hands"),faces,Buffer.from(mask.bits,"base64"))};
    }
    check(eligible && input.outfitRev===draft.previous && input.mask===mask.sha256);
    const corrected=Buffer.from(saved.labels),counts=new Map();
    for (const i of faces) if (corrected[i]!==top) {
      const from=corrected[i];
      counts.set(from,(counts.get(from)??0)+1);
      corrected[i]=top;
    }
    const {bits,overlaps,texels}=tintMask(mesh,corrected,top);
    check(!overlaps && texels>0);
    const at=new Date().toISOString(),elements=saved.record.elements;
    const edits=[...counts].map(([k,faces])=>({tool:"fill",faces,at,to:"top",from:elements.find(e=>e.label===k).id}));
    const repair={request:input.request,base:labels,bits:hash("sha256",bits),
      corrected:saveElements(dir,topo,{previous:labels,labels:corrected,elements,edits,detached:true})};
    const job=dispatch("job",{id,params:{rev,model:sha,mask:mask.sha256,uvHash:mask.uvHash,
      outfitRev:draft.previous,repair}});
    return append({ev:"attempt",id:input.request,actor:structuredClone(who),at,job:job.id,repair,
      note:"Top "+draft.tints.jumper+" / "+edits.reduce((n,e)=>n+e.faces,0)+" faces added / "+texels+" masked texels"});

  }
  if (input.op==="show") return {record,state,digest,faces:state==="open"?faces:[],png:image.toString("base64")};
  check(state==="open" && ["file","note"].includes(input.op));
  const row={id:rows[0]?.id??"rq-"+randomUUID(),actor:structuredClone(who),at:new Date().toISOString(),note:input.note};
  if (rows.length) row.ev="note";
  else Object.assign(row,{ev:"filed",selection:key,baseRev:rev,type:input.type,provider:input.provider??"blender"});
  return append(row);
}

