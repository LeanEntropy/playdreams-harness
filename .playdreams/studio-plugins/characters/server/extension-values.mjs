// Saved extension values (plan 2026-12-23, 3.7): art/characters/<id>/extensions/<engine>/<extension>.json,
// one file per character, engine and extension. character.json never changes.
//   resolveValues(extension, record) -> the values every reader uses: panel, tool, previews, publish
//   extensionValues(ctx, id)         -> what GET extension-values and char_extensions answer
//   publishedValues(ctx, id, engine) -> what a publish carries: { extension: { values, text } } | null
//   saveValues(ctx, id, extension, body, canWrite) -> the saved state | { ok:false, status, code, error } | null
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { install, read, safe } from "./draft-files.mjs";
import { fits, listExtensions } from "./extensions.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/extension-values.json");
const character = readJson("schemas/character.json");
const LIMIT = 16*1024, MOST = 8;

const refusal = (code,message) => Object.assign(Error(message),{code,status:409});
const refuse = (status,code,error) => ({ok:false,status,code,error});

/** Saved values, plus the default for a field the record lacks or whose value is not allowed now. */
export function resolveValues(extension,record) {
  const saved = record?.values ?? {};
  return Object.fromEntries(extension.fields.map(field=>[field.key,
    Object.hasOwn(saved,field.key) && fits(field,saved[field.key]) ? saved[field.key] : field.default]));
}

/** The character's folder, or null when there is no such character. Throws on a linked one. */
function characterDir(ctx,id) {
  if (!matches(character.properties.id,id)) return null;
  const dir = join(ctx.paths.characters,id);
  try {
    safe(dir);
    safe(join(dir,"character.json"),16384);
  } catch (err) {
    if (err.code==="ENOENT") return null;
    throw err;
  }
  return dir;
}

/** { record, previous, unreadable? }: previous is the digest of the bytes on disk, null for none. */
function stored(dir,engine,id) {
  const folder = join(dir,"extensions",engine);
  let raw;
  try {
    safe(folder);
    raw = read(join(folder,id+".json"),LIMIT);
  } catch (err) {
    return {record:null,previous:null,...(err.code==="ENOENT" ? {} : {unreadable:true})};
  }
  const previous = hash("sha256",raw);
  try {
    const record = JSON.parse(raw);
    if (matches(schema,record) && record.extension===id && record.engine===engine) return {record,previous};
  } catch { /* unreadable below */ }
  return {record:null,previous,unreadable:true};
}

function noteOf(card,{record,unreadable}) {
  if (unreadable) return "The saved settings cannot be read. The defaults are used until the next save.";
  if (!record || !card.dataVersion || record.dataVersion===card.dataVersion) return undefined;
  return `Saved by ${record.dataVersion<card.dataVersion ? "an earlier" : "a later"} version of this extension.`;
}

function state(card,file) {
  const {record,previous} = file, note = noteOf(card,file);
  return {...card,saved:record && {dataVersion:record.dataVersion,values:record.values},
    values:resolveValues(card,record),previous,...(note ? {note} : {})};
}

export function extensionValues(ctx,id) {
  const dir = characterDir(ctx,id);
  if (!dir) return null;
  const {engine=null,roots=null} = ctx.extensions ?? {};
  return {ok:true,id,engine,
    extensions:listExtensions(roots,engine).map(card=>state(card,stored(dir,engine,card.id)))};
}

const plain = text => String(text).replace(/[\p{C}\s]+/gu," ").trim();
const show = value => typeof value==="boolean" ? (value ? "on" : "off") :
  typeof value==="number" ? String(Number(value.toPrecision(12))) : plain(value);

/**
 * Every saved record of the engine a publish writes for. Export and the approval card both show
 * `text`. A missing or refused extension does not stop the publish: its saved values go as they are.
 */
export function publishedValues(ctx,id,engine) {
  const dir = characterDir(ctx,id);
  if (!dir) return null;
  const files = others(join(dir,"extensions",engine)), {roots} = ctx.extensions ?? {};
  const cards = files.length && ctx.extensions?.engine===engine ? listExtensions(roots,engine) : [];
  const rows = files.map(({id:extension})=>{
    const card = cards.find(c=>c.id===extension), label = plain(card?.label ?? extension);
    const {record} = stored(dir,engine,extension);
    if (!record) throw refusal("VALUES_UNREADABLE",
      `The saved Game look settings of "${label}" cannot be read. Save them again in Game look, then publish.`);
    const checked = card && !card.problem;
    const values = checked ? resolveValues(card,record) : {...record.values};
    const name = key=>checked ? plain(card.fields.find(f=>f.key===key).label) : key;
    return [extension,{values,text:label+": "+Object.entries(values).map(([key,value])=>name(key)+" "+show(value)).join(", ")+
      (checked ? "" : " (not checked: the extension could not be read)")}];
  });
  return rows.length ? Object.fromEntries(rows) : null;
}

function valuesProblem(card,values) {
  if (!values || typeof values!=="object" || Array.isArray(values)) return "values must be an object of field values.";
  for (const [key,value] of Object.entries(values)) {
    const field = card.fields.find(f=>f.key===key), shown = key.replace(/[^\w-]/g,"").slice(0,40);
    if (!field) return `"${shown}" is not a field of ${card.label}.`;
    if (!fits(field,value)) return `The value of "${shown}" is not allowed.`;
  }
  return null;
}

/** What the engine folder holds beside `id`: the limits are per character and engine. */
function others(folder,id) {
  try { safe(folder); }
  catch (err) { if (err.code==="ENOENT") return []; throw err; }
  return readdirSync(folder).filter(n=>n.endsWith(".json") && n!==id+".json").sort()
    .map(n=>({id:n.slice(0,-5),bytes:lstatSync(join(folder,n)).size}));
}

// The page and the tool send the whole set of values. The record keeps them in the order of the
// fields, so the same values are the same bytes whoever saved them.
export function saveValues(ctx,id,extension,body,canWrite) {
  const keys = body && typeof body==="object" ? Object.keys(body) : [];
  if (keys.some(k=>k!=="previous" && k!=="values")) return null;
  const dir = characterDir(ctx,id);
  if (!dir) return null;
  const {engine,roots} = ctx.extensions ?? {};
  const card = listExtensions(roots,engine).find(e=>e.id===extension);
  if (!card) return refuse(404,"NO_EXTENSION",
    `The extension "${String(extension).replace(/[^\w-]/g,"").slice(0,64)}" is not installed for this engine.`);
  if (card.problem) return refuse(409,"EXTENSION_REFUSED",card.problem);
  const problem = valuesProblem(card,body.values);
  if (problem) return refuse(400,"BAD_VALUES",problem);
  if ((body.previous ?? null)!==stored(dir,engine,card.id).previous)
    return refuse(409,"STALE","These settings changed since you opened them. Read them again, then save.");
  const values = Object.fromEntries(card.fields.filter(f=>Object.hasOwn(body.values,f.key))
    .map(f=>[f.key,body.values[f.key]]));
  const bytes = Buffer.from(JSON.stringify({schemaVersion:1,extension:card.id,engine,
    dataVersion:card.dataVersion,values}));
  const folder = join(dir,"extensions",engine), rest = others(folder,card.id);
  if (rest.length>=MOST) return refuse(409,"TOO_MANY",
    `This character already has settings for ${MOST} extensions: ${rest.map(r=>r.id).join(", ")}.`);
  if (rest.reduce((sum,r)=>sum+r.bytes,bytes.length)>LIMIT) return refuse(409,"TOO_LARGE",
    "The extension settings of one character may take at most 16 KiB.");
  if (canWrite()!==true) return null;
  for (const step of [join(dir,"extensions"),folder]) {
    mkdirSync(step,{recursive:true});
    safe(step);
  }
  install(folder,card.id+".json",bytes,false);
  return {ok:true,...state(card,stored(dir,engine,card.id))};
}
