import { matches } from "../server/schema.mjs";
import { readJson } from "../server/node-compat.mjs";
import { regions } from "../server/regions.mjs";
import { commit } from "../server/outfit.mjs";
import { sockets, loadouts } from "../server/items.mjs";
import { rigSettings } from "../server/rig-map.mjs";
import { clipEvents } from "../server/events.mjs";
import { saveValues } from "../server/extension-values.mjs";
import { elementMap } from "../server/element-map.mjs";
const character = readJson("schemas/character.json");
const outfit = readJson("schemas/outfit.json");
const clipEventsSchema = readJson("schemas/clip-events.json");

const {rev,model,uvHash,mask,tints} = outfit.properties;
const closed = (properties,required=Object.keys(properties)) => ({type:"object",additionalProperties:false,properties,required});
const digest = {type:"string",pattern:"^[0-9a-f]{64}$"};
const sha256 = {type:"string",pattern:"^sha256:[0-9a-f]{64}$"};
const numbers = n => ({type:"array",minItems:n,maxItems:n,items:{type:"number"}});
const outfitPayload = {rev,model,uvHash,mask,jumper:tints.properties.jumper,
  previous:{type:"string",pattern:"^([0-9a-f]{64})?$"}};
// The page's draft writes, one kind per route (POST draft|sockets|loadouts|rig-map|events|elements).
// Each kind sends the same body as its route, to the same writer, with the same compare-and-swap:
// `previous` is the digest the last read returned ("" for a first save; loadouts: the socketSetSha).
const KINDS = {
  outfit:{keys:Object.keys(outfitPayload)},
  sockets:{keys:["rev","sha","previous","pos","quat"]},
  loadout:{keys:["rev","sha","previous","name","mode"],optional:["item"]},
  "rig-map":{keys:["rev","previous","map"]},
  events:{keys:["rev","sha","previous","clip","record"]},
  elements:{keys:["rev","sha","previous","topoHash","labels"],optional:["edits","suggestedBy","initial"]},
  extension:{keys:["extension","previous","values"]}
};
// The host's schema subset has no oneOf, so the payload is the union of the kinds' fields, every one
// optional; run() then requires exactly the chosen kind's fields and the writer checks their values.
const anyJson = description => ({description});
export const draft = {
  name:"char_draft",kind:"domain",scope:"write",target:"checkout",button:false,paid:false,destructive:false,
  annotations:{readOnlyHint:false,destructiveHint:false},
  description:"Save a character draft, as the Characters page does. kind outfit: a jumper tint (#ffffff Original or an art direction swatch GET settings lists) with rev, model, uvHash, mask. sockets: pos and quat of the hand socket. loadout: name, mode (free|carry|reserved) and optional item. rig-map: the bone map (rev r0-legacy). events: the clip index and its events record. elements: topoHash and one element label per face. Every kind needs previous, the digest the last read returned (empty for a first save; loadout: the socketSetSha). Never approves or publishes.",
  schema:closed({id:character.properties.id,kind:{type:"string",enum:Object.keys(KINDS)},
    payload:closed({...outfitPayload,rev:{type:"string",pattern:"^r[a-z0-9-]+$"},
      previous:{type:"string",pattern:"^(sha256:)?([0-9a-f]{64})?$"},sha:digest,
      pos:numbers(3),quat:numbers(4),name:{type:"string",minLength:1,maxLength:64},
      mode:{type:"string",enum:["free","carry","reserved"]},item:{type:"string",minLength:1,maxLength:64},
      map:anyJson("The rig map object GET validate returns (rigHash, humanoid, quadruped?, allowed)."),
      clip:{type:"integer",minimum:0,maximum:999},record:clipEventsSchema,topoHash:{type:"string",minLength:1,maxLength:128},
      labels:{type:"array",items:{type:"integer",minimum:0,maximum:255}},
      initial:{type:"array",items:{type:"integer",minimum:0,maximum:255}},
      edits:anyJson("The element edits list, as the page sends it."),
      suggestedBy:anyJson("The auto-parts provenance object, as the page sends it."),
      extension:{type:"string",maxLength:64,pattern:"^[a-z0-9]+(-[a-z0-9]+)*$",description:"Kind extension: the studio extension id. Read char_extensions first."},
      values:anyJson("Kind extension: the whole set of field values. A field left out uses its default.")},[])})
};
const outfitArgs = closed({id:character.properties.id,kind:{enum:["outfit"]},payload:closed(outfitPayload)});

export async function save(ctx,args,req) {
  try {
    if (matches(outfitArgs,args) && ctx.canWrite(req)===true) {
      const {id,payload} = args, root = ctx.paths.characters;
      const meta = await regions(root,id,payload.rev,payload.model);
      if (ctx.canWrite(req)===true) return commit(root,id,meta,payload,ctx.swatches);
    }
  } catch (err) {
    // Never expose local paths. The swatch refusal carries no path, so it passes through.
    if (err?.code==="SWATCH_NOT_IN_ART_DIRECTION") throw err;
  }
  throw Error("Draft unavailable or changed");
}

function shaped(args) {
  const spec = KINDS[args?.kind], p = args?.payload;
  if (!spec || !p || typeof p!=="object" || typeof args.id!=="string") return false;
  const keys = Object.keys(p);
  return spec.keys.every(k=>keys.includes(k)) && keys.every(k=>spec.keys.includes(k) || spec.optional?.includes(k));
}

// The MCP char_draft: kind outfit is the route's own save(); the others call their route's writer.
export async function saveDraft(ctx,args) {
  if (args?.kind==="outfit") return save(ctx,args);
  let result = null;
  try {
    if (shaped(args) && ctx.canWrite()===true) result = await write(ctx,args);
  } catch { /* Never expose local paths. */ }
  if (result?.ok===false) throw Error(result.error);
  if (result) return result;
  throw Error("Draft unavailable or changed");
}

function write(ctx,{id,kind,payload:p}) {
  const canWrite = ()=>ctx.canWrite();
  const previous = p.previous || null;
  if (kind==="extension") return saveValues(ctx,id,p.extension,{previous,values:p.values},canWrite);
  if (kind==="sockets")
    return sockets(ctx.paths.characters,id,p.rev,p.sha,{previous,pos:p.pos,quat:p.quat},canWrite);
  if (kind==="loadout") {
    if (!ctx.paths.items) return null;
    return loadouts(ctx.paths,id,p.rev,p.sha,{name:p.name,mode:p.mode,socketSetSha:previous,
      ...(p.item===undefined?{}:{item:p.item})},canWrite);
  }
  if (kind==="rig-map")
    return p.rev==="r0-legacy" ? rigSettings(ctx.paths.characters,id,p.rev,{previous,map:p.map},canWrite) : null;
  if (kind==="events") {
    const query = new URLSearchParams({id,rev:p.rev,sha:p.sha,clip:String(p.clip)});
    // clipEvents reads its edit through readJson(req): here the edit itself stands in for the request.
    return clipEvents({...ctx,readJson:edit=>edit,canWrite},query,{previous,record:p.record});
  }
  const {sha,rev:modelRev,previous:_,...body} = p;
  return elementMap({...ctx,canWrite},new URLSearchParams({id,rev:modelRev,sha}),{...body,previous});
}
