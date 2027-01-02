import { join } from "node:path";
import { readJson } from "./node-compat.mjs";
import { readSteps, webpPreview, checked, record, revisionBytes } from "./library.mjs";
import { digest, validateStep } from "./lineage.mjs";
import { matches } from "./schema.mjs";
const character = readJson("schemas/character.json");

export const querySchema = {
  type:"object", additionalProperties:false, required:["id"],
  properties:{
    id:character.properties.id,
    rev:{type:"string",pattern:"^[a-z0-9-]{1,48}$"},
    step:{type:"string",pattern:"^s-[a-z][a-z0-9-]{0,47}-[0-9]{2}$"}
  }
};

// Registry records may include private host metadata. Project only the fields used in Sources.
function generation(rec, confidence) {
  const text = value => typeof value === "string" ? value.slice(0,8192) : null;
  return {
    artId:rec.artId, confidence, at:text(rec.createdAt), model:text(rec.generator?.model),
    prompt:text(rec.prompt?.user), sent:text(rec.prompt?.sent),
    usdEst:Number.isFinite(rec.cost?.estUsd) ? rec.cost.estUsd : null
  };
}

function enrich(file, records, gaps) {
  if (!file.artId) return;
  const delivery = records?.get(file.artId);
  if (!delivery || delivery.deleted || delivery.file?.sha256 !== file.sha256) {
    gaps.push("Unavailable or changed registry record " + file.artId);
    return;
  }
  const generated = r => r && !r.deleted && r.origin === "generated";
  if (generated(delivery)) file.generations = [generation(delivery,"recorded")];
  else if (delivery.parents?.length) {
    file.generations = delivery.parents.slice(0,32).map(id=>records.get(id))
      .filter(generated).map(r=>generation(r,"recorded"));
    if (!file.generations.length) gaps.push("No generated parent for " + file.artId);
  } else if (file.candidateArtId) {
    const candidate = records.get(file.candidateArtId);
    if (generated(candidate) && candidate.file?.sha256 === file.sha256)
      file.generations = [generation(candidate,"inferred")];
    else gaps.push("Unconfirmed registry candidate " + file.candidateArtId);
  }
}

function link(input, prior, step) {
  const candidates = prior.filter(({file}) => input.producer ? file.producer === input.producer :
    input.artId ? file.artId === input.artId : input.store ? file.store === input.store :
    file.path === input.path);
  if (candidates.length !== 1) {
    step.gaps.push((candidates.length ? "Ambiguous" : "Unknown") + " producer for " + input.path);
    return;
  }
  const parent = candidates[0];
  input.from = parent.id;
  input.linkConfidence = input.producer || input.artId ? parent.file.confidence : "inferred";
  if (parent.stale || parent.file.sha256 !== input.sha256) {
    step.stale = true;
    step.gaps.push("Stale dependency " + parent.id);
  }
}

async function derive(ctx,{id,rev,step:selection}) {
  const root = ctx.paths.characters, dir = join(root,id);
  await checked(root);
  await checked(dir);
  const current = await record(dir,"character.json",character,id);
  if (rev && rev !== current.workspaceRev) return null;
  const steps = await readSteps(dir,id,rev);
  const copies = new Map(), prior = [];
  let records;
  if (steps.some(s=>s.outputs.some(f=>f.artId))) {
    try { records = await ctx.registry?.records?.(); } catch { /* report missing evidence below */ }
  }
  for (const step of steps) {
    step.stale = false;
    for (const input of step.inputs) link(input,prior,step);
    for (const file of [...step.inputs,...step.outputs]) {
      file.integrity = "unverified";
      if (file.store) {
        if (!copies.has(file.store)) {
          try {
            await checked(join(dir,"sources"));
            copies.set(file.store,digest(await checked(join(dir,file.store),32*1024*1024)));
          } catch { copies.set(file.store,null); }
        }
        const actual = copies.get(file.store);
        file.integrity = !actual ? "unavailable" : actual === file.sha256 ? "verified" : "changed";
      } else if (step.rev && step.kind === "export" && step.outputs.includes(file)) {
        try {
          const model = await revisionBytes(root,id,step.rev);
          file.integrity = model.sha === file.sha256 ? "verified" : "changed";
        } catch { file.integrity = "unavailable"; }
      }
      if (file.integrity !== "verified") {
        step.gaps.push(file.integrity + " artifact " + file.path);
        if (file.integrity !== "unverified") step.stale = true;
      }
    }
    for (const file of step.outputs) {
      enrich(file,records,step.gaps);
      prior.push({file,id:step.id,stale:step.stale});
    }
  }
  const result = selection ? steps.filter(s=>s.id === selection) : steps;
  if (selection && !result.length) return null;
  return {ok:true,id,rev:rev ?? null,steps:result};
}

export async function lineage(ctx,args) {
  if (!matches(querySchema,args)) return null;
  try { return await derive(ctx,args); }
  catch { return null; } // Never send local paths or parser errors to a caller.
}

// Resolve a stored image by step and digest only. Descriptive paths never select a file.
export async function sourceImage(ctx,args) {
  const {sha,...query} = args;
  if (!matches(querySchema,query) || !query.step || typeof sha !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha)) return null;
  const {id,rev,step} = query;
  const root = ctx.paths.characters, dir = join(root,id);
  try {
    await checked(root);
    await checked(dir);
    const current = await record(dir,"character.json",character,id);
    if (rev && rev !== current.workspaceRev) return null;
    await checked(join(dir,"lineage"));
    const item = JSON.parse(await checked(join(dir,"lineage",step+".json"),128*1024));
    validateStep(item);
    if (item.char !== id || item.id !== step || (rev && item.rev && rev !== item.rev)) return null;
    const file = item.outputs.find(f=>f.sha256 === sha && /[.](png|webp)$/.test(f.store));
    if (!file) return null;
    await checked(join(dir,"sources"));
    const bytes = await checked(join(dir,file.store),4*1024*1024);
    if (digest(bytes) !== sha) return null;
    if (file.store.endsWith(".webp")) {
      const preview = webpPreview(bytes);
      return preview ? {ok:true,preview} : null;
    }
    if (bytes.toString("hex",0,16) !== "89504e470d0a1a0a0000000d49484452" ||
        ![16,20].every(i=>bytes.readUInt32BE(i)>0 && bytes.readUInt32BE(i)<=2048)) return null;
    return {ok:true,preview:"data:image/png;base64,"+bytes.toString("base64")};
  } catch { return null; }
}
