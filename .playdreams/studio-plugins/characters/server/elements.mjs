import { createHash } from "node:crypto";
import { readJson } from "./node-compat.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safe,read,install } from "./draft-files.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/elements.json");
const pointer = readJson("schemas/elements-draft.json");

const limit=1024*1024;
const digest=(labels,topoHash)=>"sha256:"+createHash("sha256").update(labels).update(topoHash).digest("hex");
const encode=value=>Buffer.from(JSON.stringify(value)+"\n");

function validate(record,labels,topo) {
  if (!matches(schema,record) || record.topoHash!==topo.topoHash || record.sourceGlb!==topo.sourceGlb ||
      record.topoVersion!==topo.topoVersion || labels.length!==topo.faces ||
      record.labelsSha!==digest(labels,topo.topoHash)) throw Error("Invalid or stale element map");
  const ids=new Set(), codes=new Set();
  for (const {id,label} of record.elements) {
    if (ids.has(id) || codes.has(label) || label>255) throw Error("Invalid element palette");
    ids.add(id);
    codes.add(label);
  }
  if (!labels.every(code=>codes.has(code))) throw Error("Unknown face label");
}

// characterDir is the host-validated character directory. One exclusive studio writer.
function load(dir,topo,labelsSha) {
  if (!matches(pointer,{labelsSha})) throw Error("Invalid label digest");
  const path=join(dir,labelsSha.slice(7));
  const record=JSON.parse(read(path+".json",limit));
  const labels=read(path+".labels.bin",limit);
  validate(record,labels,topo);
  if (record.labelsSha!==labelsSha) throw Error("Mismatched label digest");
  return {record,labels};
}

export function elementVersion(characterDir,topo,labelsSha) {
  const dir=join(characterDir,"elements");
  safe(dir);
  return load(dir,topo,labelsSha);
}

export function initialElements(characterDir,topo) {
  const dir=join(characterDir,"elements");
  safe(dir);
  const record=JSON.parse(read(join(dir,"initial.json"),limit));
  const labels=read(join(dir,"initial.labels.bin"),limit);
  validate(record,labels,topo);
  return {record,labels};
}

export function currentElements(characterDir,topo) {
  const dir=join(characterDir,"elements");
  let draft;
  try {
    safe(dir);
    draft=JSON.parse(read(join(dir,"draft.json")));
  } catch (err) { if (err.code==="ENOENT") return null; throw err; }
  if (!matches(pointer,draft)) throw Error("Invalid element draft");
  return load(dir,topo,draft.labelsSha);
}

export function saveElements(characterDir,topo,{previous,labels,elements,edits=[],suggestedBy,restore,initial,detached=false}) {
  const dir=join(characterDir,"elements");
  safe(characterDir);
  try { mkdirSync(dir); } catch (err) { if (err.code!=="EEXIST") throw err; }
  const current=currentElements(characterDir,topo);
  if ((current?.record.labelsSha ?? null)!==previous) throw Error("Draft changed");
  let labelsSha;
  if (restore!==undefined) {
    labelsSha=load(dir,topo,restore).record.labelsSha;
  } else {
    if (!(labels instanceof Uint8Array)) throw Error("Expected uint8 labels");
    const {topoHash,topoVersion,sourceGlb}=topo;
    labelsSha=digest(labels,topoHash);
    const record={labelsSha,topoHash,topoVersion,sourceGlb,parent:previous,elements,edits};
    if (suggestedBy!==undefined) record.suggestedBy=suggestedBy;
    validate(record,labels,topo);
    if (previous===labelsSha) return previous;
    const bytes=encode(record);
    if (bytes.length>limit) throw Error("Element metadata too large");
    const base=labelsSha.slice(7);
    if (initial!==undefined) {
      if (previous!==null || !(initial instanceof Uint8Array)) throw Error("Invalid initial suggestion");
      const baseline={...record,labelsSha:digest(initial,topoHash),edits:[]};
      validate(baseline,initial,topo);
      install(dir,"initial.labels.bin",Buffer.from(initial),true,limit);
      install(dir,"initial.json",encode(baseline),true,limit);
    }
    // Equivalent edits and retries share an immutable map. Keep its original provenance.
    try {
      const prior=load(dir,topo,labelsSha);
      if (JSON.stringify(prior.record.elements)!==JSON.stringify(elements)) throw Error("Changed palette");
    } catch (err) {
      if (err.code!=="ENOENT") throw err;
      install(dir,base+".labels.bin",Buffer.from(labels),true,limit);
      install(dir,base+".json",bytes,true,limit);
    }
  }
  if (!detached) install(dir,"draft.json",encode({labelsSha}),false);
  return labelsSha;
}
