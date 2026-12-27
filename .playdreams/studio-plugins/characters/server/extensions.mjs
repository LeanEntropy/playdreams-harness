// Studio extensions (plan 2026-12-23, 3.1 to 3.3): two folders, one file format, read per request
// and never while the studio starts, so a bad extension is one card and nothing more.
//   roots: { engine, game, project, contain(path), modules } from the host
//   listExtensions(roots, engine) -> [{ id, label, layer, engine, dataVersion, fields, preview, problem? }]
//   stageModule(roots, engine, id) -> { ok, id, sha256, source, three } | null, a listed extension only
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { read, safe } from "./draft-files.mjs";
import { gameThree, readStage } from "./extension-stage.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/extension.json");
const versions = readJson("schemas/extension-versions.json");
const LIMIT = 32*1024;
const PREVIEW = {web:"stage",unity:"prefab",godot:"scene"};

const and = list => list.length<2 ? String(list[0]) : list.slice(0,-1).join(", ")+" and "+list.at(-1);

function apiProblem(label,api,{current,supported,notes}) {
  if (supported.includes(api)) return null;
  const steps = Object.keys(notes).filter(n=>n>api && n<=current).map(n=>`API ${n}: ${notes[n]}`);
  return [`${label} needs studio extension API ${api}. This studio supports ${and(supported)}.`,
    ...(api>current ? ["Update the harness to use it."] : steps)].join(" ");
}

function formatProblem(data) {
  const {properties,required,$defs} = schema;
  const extra = Object.keys(data).find(key=>!Object.hasOwn(properties,key));
  if (extra!==undefined) return `extension.json has an unknown entry "${extra.replace(/[^\w-]/g,"").slice(0,40)}".`;
  for (const [key,spec] of Object.entries(properties))
    if (Object.hasOwn(data,key) ? !matches({...spec,$defs},data[key]) : required.includes(key))
      return `extension.json: "${key}" is missing or not valid.`;
  return null;
}

/** Whether one value fits one field. Saving, resolving and the field's own default share it. */
export function fits(field,value) {
  if (field.type==="range") return Number.isFinite(value) && value>=field.min && value<=field.max;
  if (field.type==="toggle") return typeof value==="boolean";
  if (field.type==="colour") return typeof value==="string" && /^#[0-9a-f]{6}$/.test(value);
  return typeof value==="string" && field.options.includes(value);
}

function fieldProblem(fields) {
  const seen = new Set();
  for (const field of fields) {
    const name = `extension.json: the field "${field.key}"`;
    if (seen.has(field.key)) return `${name} is there twice.`;
    seen.add(field.key);
    if (field.type==="range" && field.min>=field.max) return `${name} needs min below max.`;
    if (!fits(field,field.default)) return `${name} has a default it does not allow.`;
  }
  return null;
}

function idProblem(id,folder,layer) {
  if (id!==folder) return `The id "${id}" and the folder "${folder}" must be the same.`;
  if (layer==="game" && !id.startsWith("local-")) return 'The id of a game extension must start with "local-".';
  if (layer==="engine" && id.startsWith("local-")) return '"local-" is reserved for game extensions.';
  return null;
}

function parse(dir) {
  try { safe(dir); }
  catch { return {problem:"The extension folder is a link. Links are not read."}; }
  let bytes;
  try { bytes = read(join(dir,"extension.json"),LIMIT); }
  catch (err) {
    return {problem:err.code==="ENOENT" ? "The folder has no extension.json." :
      "extension.json is a link, or larger than 32 KiB."};
  }
  try {
    const data = JSON.parse(bytes);
    if (data && typeof data==="object" && !Array.isArray(data)) return {data};
  } catch { /* the message below */ }
  return {problem:"extension.json is not a JSON object."};
}

/** One folder as its card and, for a usable stage effect, its source. Null: another engine's. */
function load(root,folder,layer,roots,engine,api) {
  const shown = folder.replace(/[^\w .-]/g,"?").slice(0,64);
  const card = {id:shown,label:shown,layer,engine,fields:[],preview:null};
  const {data,problem} = parse(join(root,folder));
  const refuse = text => ({card:{...card,problem:text}});
  if (!data) return refuse(problem);
  const {properties,$defs} = schema;
  if (data.engine!==engine && properties.engine.enum.includes(data.engine)) return null;
  if (matches({...properties.label,$defs},data.label)) card.label = data.label;
  if (!matches(properties.api,data.api)) return refuse('extension.json: "api" is missing or not valid.');
  const bad = apiProblem(card.label,data.api,api) ?? formatProblem(data) ??
    idProblem(data.id,shown,layer) ?? fieldProblem(data.fields);
  if (bad) return refuse(bad);
  const {fields,dataVersion,preview=null} = data;
  Object.assign(card,{dataVersion,fields,preview});
  if (!preview) return {card};
  if (!Object.hasOwn(preview,PREVIEW[engine] ?? ""))
    return refuse(PREVIEW[engine] ? `The preview of a ${engine} extension must be "${PREVIEW[engine]}".` :
      `There is no preview for ${engine} yet. Remove "preview".`);
  if (!preview.stage) return {card};
  const stage = readStage(preview.stage,roots);
  return stage.problem ? refuse(stage.problem) : {card,stage};
}

function* loadAll(roots,engine,api) {
  if (!roots || !schema.properties.engine.enum.includes(engine)) return;
  for (const layer of ["engine","game"]) {
    let folders;
    try {
      safe(roots[layer]);
      folders = readdirSync(roots[layer],{withFileTypes:true});
    } catch (err) {
      if (err.code!=="ENOENT") yield {card:{id:"studio-extensions",label:"Studio extensions",layer,engine,
        fields:[],preview:null,problem:"The studio-extensions folder is a link or cannot be read."}};
      continue;
    }
    const names = folders.filter(e=>!e.isFile() && !e.name.startsWith(".")).map(e=>e.name).sort();
    for (const name of names) {
      const entry = load(roots[layer],name,layer,roots,engine,api);
      if (entry) yield entry;
    }
  }
}

export const listExtensions = (roots,engine,api=versions) =>
  [...loadAll(roots,engine,api)].map(({card})=>card);

export function stageModule(roots,engine,id) {
  for (const {card,stage} of loadAll(roots,engine,versions))
    if (card.id===id && !card.problem && stage)
      return {ok:true,id,sha256:hash("sha256",stage.bytes),source:stage.source,
        three:gameThree(card.preview.stage,roots.project)};
  return null;
}
