import { mkdirSync } from "node:fs";
import { hash, readJson } from "./node-compat.mjs";
import { safe,read,install } from "./draft-files.mjs";
import { join } from "node:path";
import { matches } from "./schema.mjs";
const outfit = readJson("schemas/outfit.json");
const pointer = readJson("schemas/outfit-draft.json");

function current(dir) {
  let raw;
  try { raw = read(join(dir,"draft.json")); }
  catch (err) { if (err.code==="ENOENT") return null; throw err; }
  const p = JSON.parse(raw);
  if (!matches(pointer,p)) throw Error("Invalid draft");
  const bytes = read(join(dir,p.outfitRev+".json"));
  const value = JSON.parse(bytes);
  if (hash("sha256",bytes)!==p.outfitRev || !matches(outfit,value)) throw Error("Invalid outfit");
  return {...p,value};
}

// Call only after regions() has validated the character path and current model.
export function draftState(root,id,meta) {
  const dir = join(root,id,"outfits");
  try { safe(dir); }
  catch (err) { if (err.code==="ENOENT") return {previous:""}; throw err; }
  const draft = current(dir);
  if (!draft) return {previous:""};
  const {model,uvHash,mask,tints} = draft.value;
  const stale = meta.model!==model || meta.uvHash!==uvHash || meta.sha256!==mask;
  return {previous:draft.outfitRev,...(stale ? {stale:true} : {tints})};
}

// A tint is Original or one of the host's art-direction swatches. Nothing else is saved.
export function allowedTint(hex,swatches) {
  return hex==="#ffffff" || (Array.isArray(swatches) && swatches.some(s=>s?.hex===hex));
}

// Single exclusive host. Keep compare and atomic pointer replacement in one synchronous turn.
export function commit(root,id,meta,{previous,rev,model,uvHash,mask,jumper},swatches=[]) {
  if (!meta || model!==meta.model || uvHash!==meta.uvHash || mask!==meta.sha256)
    throw Error("Stale inputs");
  if (!allowedTint(jumper,swatches))
    throw Object.assign(Error("SWATCH_NOT_IN_ART_DIRECTION: tint is not in the art direction palette"),{code:"SWATCH_NOT_IN_ART_DIRECTION"});
  const value = {rev,model,uvHash,mask,slots:{},tints:{jumper}};
  if (!matches(outfit,value)) throw Error("Invalid tint");
  const dir = join(root,id,"outfits");
  safe(join(root,id));
  try { mkdirSync(dir); } catch (err) { if (err.code!=="EEXIST") throw err; }
  safe(dir);
  if ((current(dir)?.outfitRev ?? "")!==previous) throw Error("Draft changed");
  const bytes = Buffer.from(JSON.stringify(value)+"\n");
  const outfitRev = hash("sha256",bytes);
  install(dir,outfitRev+".json",bytes,true);
  install(dir,"draft.json",JSON.stringify({outfitRev})+"\n",false);
  return {ok:true,outfitRev};
}
