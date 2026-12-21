import { quadrupedMap } from "./rig.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { inspectGlb } from "./inspect.mjs";

import { validateStep } from "./lineage.mjs";
import { matches } from "./schema.mjs";
const character = readJson("schemas/character.json");
const revision = readJson("schemas/rev.json");

export async function checked(path, limit) {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || relative(path,await realpath(path)) ||
      (limit ? !stat.isFile() || stat.size > limit : !stat.isDirectory()))
    throw new Error("Invalid library path");
  if (limit) return readFile(path);
}

export async function record(dir, name, schema, id) {
  const value = JSON.parse(await checked(join(dir,name), 16384));
  if (!matches(schema,value) || value.id !== id) throw new Error("Invalid record");
  return value;
}

async function preview(dir) {
  const b = await checked(join(dir,"preview.webp"), 256 * 1024);
  return webpPreview(b);
}

export function webpPreview(b) {
  const format = b.toString("ascii",8,16);
  if (b.toString("ascii",0,4) !== "RIFF" || b.readUInt32LE(4) !== b.length - 8) return;
  const dims = format === "WEBPVP8X" ? [24,27].map(i => b.readUIntLE(i,3)+1)
    : format === "WEBPVP8 " ? [26,28].map(i => b.readUInt16LE(i) & 16383) : [];
  if (dims.length && dims.every(n => n > 0 && n <= 1536))
    return "data:image/webp;base64," + b.toString("base64");
}

export async function card(root,id,images=true) {
  if (!matches(character.properties.id,id)) throw new Error("Invalid character");
  const dir = join(root,id);
  await checked(dir);
  const entry = await record(dir,"character.json",character,id);
  const {workspaceRev,tags} = entry;
  const result = { ...entry };
  if (images) try { result.preview = await preview(dir); } catch { /* optional */ }
  if (workspaceRev) {
    try {
      const { stats,rev } = await model(dir,workspaceRev);
      result.stats = stats;
      try { await checked(join(dir,"masks")); result.hasMasks = true; } catch { /* optional */ }
      try { await checked(join(dir,"sockets")); result.hasSockets = true; } catch { /* optional */ }
      result.inputs = rev.inputs;
      result.digest = rev.outputs.glb;
    } catch { result.issue = "Revision missing, changed or unsupported"; }
  }
  let steps = [];
  try { steps = await readSteps(dir,id); }
  catch { result.historyIssue = "Check source history"; }
  const tasks = new Map();
  for (const step of steps) {
    if (["concept","source-image"].includes(step.kind) && step.approval)
      result.designApproval = step.approval.ref;
    for (const {provider,cost} of step.tasks) tasks.set(provider.task,cost);
  }
  result.approved = !!(entry.approvedDesign || result.designApproval);
  result.lastRecorded = steps.map(s=>s.at).sort().at(-1) ?? null;
  result.tripo = tasks.size ? {
    tasks:tasks.size,
    credits:[...tasks.values()].reduce((n,t)=>n+t.credits,0),
    usdEst:Number([...tasks.values()].reduce((n,t)=>n+t.usdEst,0).toFixed(6))
  } : null;
  result.needsAttention = !!(result.issue || result.historyIssue);
  // Neither a skin alone nor a rig profile proves a bone map. Clips are directly observable.
  result.stage = tags.includes("retired") ? "retired" :
    result.stats?.clips.length ? "animated" : result.stats ? "model" :
    result.approved ? "source-approved" : "concept";
  return result;
}

export async function library(root,images=true) {
  const characters = [];
  try { await checked(root); }
  catch (error) {
    if (error.code === "ENOENT") return { ok:true, characters };
    throw error;
  }
  let skipped = 0;
  for (const id of (await readdir(root)).sort()) {
    if (!matches(character.properties.id,id)) continue;
    try { characters.push(await card(root,id,images)); }
    catch { skipped++; }
  }
  characters.sort((a,b) => Number(a.tags.includes("retired")) - Number(b.tags.includes("retired")) ||
    Number(b.role === "player") - Number(a.role === "player") ||
    a.name.localeCompare(b.name));
  return { ok:true, characters, ...(skipped ? { skipped } : {}) };
}

// Cache only validated facts. Every access still reads and hashes the current file.
const inspections = new Map();
async function model(dir,workspaceRev,refresh=false) {
  const folder = join(dir,"revs",workspaceRev);
  await checked(join(dir,"revs"));
  await checked(folder);
  const rev = await record(folder,"rev.json",revision,workspaceRev);
  const bytes = await checked(join(folder,"model.glb"),32 * 1024 * 1024);
  if ("sha256:" + hash("sha256",bytes) !== rev.outputs.glb) throw new Error("Changed bytes");
  const digest = rev.outputs.glb;
  if (refresh || !inspections.has(digest)) {
    const rig = {};
    const stats = inspectGlb(bytes,rig);
    if (inspections.size >= 64) inspections.delete(inspections.keys().next().value);
    inspections.set(digest,{stats,rig});
  }
  return {bytes,rev,...inspections.get(digest)};
}

export async function revisionBytes(root,id,version,refresh=false) {
  if (!matches(character.properties.id,id) || !version) throw new Error("Invalid revision");
  await checked(root);
  const dir = join(root,id);
  await checked(dir);
  const current = await record(dir,"character.json",character,id);
  if (current.workspaceRev !== version) throw new Error("Stale revision");
  const {bytes,rev,rig} = await model(dir,version,refresh);
  if (refresh) return {ok:true,digest:rev.outputs.glb,...rig,rigProfile:current.rigProfile,humanoid:current.kind === "biped" ? rig.humanoid : [],
    ...(current.kind==="quadruped"?{quadruped:quadrupedMap(rig.tree)}:{})};
  return {bytes,sha:rev.outputs.glb.slice(7)};
}

export async function readSteps(dir,id,rev) {
  const folder = join(dir,"lineage");
  let names = [];
  try { await checked(folder); names = await readdir(folder); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
  const steps = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    if (!new RegExp("^s-"+id+"-[0-9]{2}[.]json$").test(name)) throw new Error("Invalid step");
    const step = JSON.parse(await checked(join(folder,name),128*1024));
    validateStep(step);
    if (step.char !== id || name !== step.id+".json") throw new Error("Invalid step");
    if (!rev || !step.rev || step.rev === rev) steps.push(step);
  }
  return steps;
}
