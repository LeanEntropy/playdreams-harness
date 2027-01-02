import { join } from "node:path";
import { elements } from "./segment.mjs";
import { revisionBytes } from "./library.mjs";
import { topology } from "./topology.mjs";
import { layoutHash } from "./regions.mjs";
import { currentElements,initialElements,saveElements } from "./elements.mjs";

export async function elementMap(ctx,query,body,req) {
  const {id,rev,sha}=Object.fromEntries(query);
  if (query.size!==3 || !id || !rev || !sha) return null;
  const root=ctx.paths.characters;
  const model=await revisionBytes(root,id,rev);
  if (model.sha!==sha) return null;
  layoutHash(model.bytes);
  const topo=topology(model.bytes), dir=join(root,id);
  if (topo.primitives.length!==1) return null;
  const {faces,topoHash}=topo;
  if (body) {
    if (ctx.canWrite(req)!==true || body.topoHash!==topoHash ||
        !Array.isArray(body.labels) || body.labels.length!==faces ||
        !body.labels.every(k=>Number.isInteger(k) && elements[k]?.label===k)) return null;
    const {previous,edits,suggestedBy,initial}=body;
    if (previous===null && (!Array.isArray(initial) || initial.length!==faces ||
        !initial.every(k=>Number.isInteger(k) && elements[k]?.label===k))) return null;
    const labelsSha=saveElements(dir,topo,{previous,elements,edits,suggestedBy,
      initial:previous===null?Uint8Array.from(initial):undefined,labels:Uint8Array.from(body.labels)});
    return {labelsSha,initialSha:previous===null?initialElements(dir,topo).record.labelsSha:undefined};
  }
  const saved=currentElements(dir,topo);
  if (saved && saved.record.elements.some(e=>elements[e.label]?.id!==e.id)) return null;
  let baseline=null;
  if (saved) {
    try {
      const {record,labels}=initialElements(dir,topo);
      if (record.elements.every(e=>elements[e.label]?.id===e.id))
        baseline={labelsSha:record.labelsSha,labels:[...labels]};
    } catch (error) {
      if (error.code!=="ENOENT") throw error;
    }
  }
  return {generation:ctx.generation,faces,topoHash,baseline,previous:saved?.record.labelsSha??null,
    labels:saved ? [...saved.labels] : null};
}
