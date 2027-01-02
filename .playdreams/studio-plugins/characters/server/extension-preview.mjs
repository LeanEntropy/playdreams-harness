// One still picture of the game's own character, drawn by its engine (plan 2026-12-23, 3.5, 3.6 and
// Tasks 9 and 10). The page's route and char_extension_preview share this. It checks the request, asks
// the host's engine preview (ctx.extensions.preview) for the picture, and says which published model
// is in it. It writes nothing, and a prefab or scene on an older model is named, never edited.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { exportTarget } from "./exporters/index.mjs";
import { extensionValues } from "./extension-values.mjs";
import { fits } from "./extensions.mjs";
import { decodeManifest } from "./manifest.mjs";
import { readManifest } from "./publish.mjs";
import { matches } from "./schema.mjs";

const NAMES = {unity:"Unity",godot:"Godot"};
const PROFILE = {unity:"unity",godot:"godot4"};
const FILE = {unity:"prefab",godot:"scene"};
const point = {type:"array",minItems:3,maxItems:3,items:{type:"number",minimum:-100000,maximum:100000}};
const side = {type:"integer",minimum:64,maximum:1600};
/** What a caller may ask for, beside `values`: field values to show unsaved. The engine file comes from the extension, never from the request. */
export const requestSchema = {type:"object",additionalProperties:false,required:["id","extension"],properties:{
  id:{type:"string",pattern:"^[a-z][a-z0-9-]{0,47}$"},
  extension:{type:"string",pattern:"^[a-z0-9]+(-[a-z0-9]+)*$",maxLength:64},
  clip:{type:"string",maxLength:128,description:"A clip of the published model; empty for the rest pose."},
  seconds:{type:"number",minimum:0,maximum:3600},
  eye:{...point,description:"Camera position, metres, glTF axes. With target; without both, a three-quarter view."},
  target:point,width:side,height:side
}};

const refuse = (code,error,more={},status=409)=>({ok:false,status,code,error,...more});
export const shortRev = rev => rev.slice(0,7);

function published(ctx,engine,id) {
  // Without a publish folder in the settings, nothing was ever published.
  if (!ctx.paths.exportRoots?.[PROFILE[engine]]) return {};
  const {root} = exportTarget(ctx,PROFILE[engine]);
  const bytes = readManifest(root);
  return {root,entry:bytes && decodeManifest(bytes).characters[id]};
}

/** The revision of an earlier published model, from the studio's own record, or null. */
function recorded(ctx,id,digest) {
  for (const record of ctx.registry?.records?.().values() ?? []) {
    const {revision,outputs} = record.generator?.params ?? {};
    if (record.character===id && outputs?.glb==="sha256:"+digest && /^r\d-[a-f0-9]{64}$/.test(revision ?? "")) return revision;
  }
  return null;
}

/** Which published model is in the picture. Only the current manifest makes it "current". */
function modelOf(ctx,{engine,id,file},digest,{root,entry}) {
  const newest = shortRev(entry.rev), now = entry.files.default.sha256;
  if (digest===now) return {state:"current",newest,used:newest};
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) return {state:"unknown",newest};
  const rev = recorded(ctx,id,digest);
  // Every publish leaves its model in the export folder, so the file there is proof enough.
  const kept = lstatSync(join(root,id,`${id}.${digest}.glb`),{throwIfNoEntry:false})?.isFile();
  if (!rev && !kept) return {state:"unknown",newest};
  const used = rev ? shortRev(rev) : digest.slice(0,8);
  return {state:"older",newest,used,warning:`${id}: your game uses ${rev ? "" : "model "}${used}, the newest is ${newest}. Point `+
    `${engine==="unity" ? "the prefab "+file : file.replace(/^res:\/\//,"")} at the new model, or ask your developer agent to do it.`};
}

/** The scene that Godot loads for this character's pictures, or null. */
export function sceneOf(ctx,id) {
  const {engine} = ctx.extensions ?? {};
  if (typeof id!=="string" || !matches(requestSchema.properties.id,id)) return null;
  const card = extensionValues(ctx,id)?.extensions.find(e=>!e.problem && e.preview?.[FILE[engine]]);
  try { return card && published(ctx,engine,id).entry ? {id,file:card.preview[FILE[engine]].replaceAll("{id}",id)} : null; }
  catch { return null; }
}

/** → { ok, engine, version, at, clip, seconds, model, note?, png } or { ok: false, status, code, error }. */
export async function drawPreview(ctx,input) {
  const {values:given={},...asked} = input ?? {};
  if (!matches(requestSchema,asked) || !!asked.eye!==!!asked.target || (asked.eye && String(asked.eye)===String(asked.target)) || !given || typeof given!=="object" || Array.isArray(given)) return refuse("BAD_REQUEST","The picture request is not valid.",{},400);
  const {id,extension} = asked, {engine=null,preview=null} = ctx.extensions ?? {}, name = NAMES[engine];
  if (!name || typeof preview?.draw!=="function") return refuse("NO_PREVIEW","This project's engine has no pictures in the studio.");
  const found = extensionValues(ctx,id);
  if (!found) return refuse("NO_CHARACTER","There is no such character.",{},404);
  const card = found.extensions.find(e=>e.id===extension);
  if (!card) return refuse("NO_EXTENSION","The extension is not installed for this engine.",{},404);
  if (card.problem) return refuse("EXTENSION_REFUSED",card.problem);
  const path = card.preview?.[FILE[engine]];
  if (!path) return refuse("NO_PREVIEW",`${card.label} names no ${FILE[engine]} to draw.`);
  const values = {...card.values,...given};
  for (const [key,value] of Object.entries(values)) {
    const field = card.fields.find(f=>f.key===key);
    if (!field || !fits(field,value)) return refuse("BAD_VALUES",`The value of "${key.replace(/[^\w-]/g,"").slice(0,40)}" is not allowed.`,{},400);
  }
  let game;
  try { game = published(ctx,engine,id); }
  catch { return refuse("NOT_PUBLISHED","The game's character manifest cannot be read."); }
  if (!game.entry) return refuse("NOT_PUBLISHED","Publish this character first.");
  const file = path.replaceAll("{id}",id);
  const {clip="",seconds=0,eye,target,width=960,height=720} = asked;
  const drawn = await preview.draw({id,label:card.label,file,extension,values,clip,seconds,eye,target,width,height});
  if (!drawn.ok) {
    const {code,error,changed,detail} = drawn;
    return refuse(code,error+(changed?.length ? " Changed: "+changed.join(", ")+". No picture is shown, and nothing was put back." : ""),detail ? {detail} : {});
  }
  const {png,model,modelPath:_path,ok:_ok,...rest} = drawn;
  return {ok:true,engine,at:new Date().toISOString(),...rest,model:modelOf(ctx,{engine,id,file},model,game),png};
}
