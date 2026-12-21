import { springRevision } from "./springs.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { dirname } from "node:path";
import { revisionBytes } from "./library.mjs";
import { topology } from "./topology.mjs";
import { currentElements } from "./elements.mjs";
import { isDeepStrictEqual } from "node:util";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { matches } from "./schema.mjs";
import { clipKeys } from "./events.mjs";
import { inspectGlb } from "./inspect.mjs";
import { layoutHash, regions } from "./regions.mjs";
import { draftState } from "./outfit.mjs";
const rigSchema = readJson("schemas/rig-rev.json");
const splitSchema = readJson("schemas/split-rev.json");
const outfitSchema = readJson("schemas/outfit.json");
const manifest = readJson("plugin.json");
const schema = readJson("schemas/tint-rev.json");

const sha = data => hash("sha256",data);
const limit = 32*1024*1024;
const files = ["model.glb","rev.json"];
function present(path) {
  try { return lstatSync(path); }
  catch (e) { if (e.code!=="ENOENT") throw e; }
}
function directory(path) {
  if (!lstatSync(path).isDirectory() || relative(path,realpathSync.native(path)))
    throw Error("Unsafe draft directory");
}
function paths(root,job,create) {
  if (!isAbsolute(root)) throw Error("Invalid project root");
  const revs=join(root,job.char,"revs"), dir=join(revs,".drafts");
  directory(revs);
  if (!present(dir)) {
    if (!create) return {};
    mkdirSync(dir);
  }
  directory(dir);
  return {stage:join(dir,"."+job.id),target:join(dir,job.revision)};
}
function read(path,max) {
  const s=lstatSync(path);
  if (!s.isFile() || s.nlink!==1 || s.size>max) throw Error("Unsafe revision file");
  return readFileSync(path);
}

// The digest covers the immutable attempt, including its provenance. Identical
// GLBs from different jobs have the same output hash and distinct revisions.
function describe(job,glb,scriptHash,legacy=false) {
  const {model,mask,outfitRev,uvHash}=job.params;
  if (glb.length>limit || sha(glb)!==job.outputHash || layoutHash(glb)!==uvHash)
    throw Error("Invalid draft model");
  const clips=clipKeys(glb);
  const digest="sha256:"+job.outputHash;
  const body={parent:job.baseRev,job:job.id,createdAt:job.createdAt,
    inputs:{glb:"sha256:"+model,script:"blender/bake_tint.py",scriptHash,mask,outfitRev,
      ...(job.params.repair?{repair:job.params.repair}:{})},
    outputs:{glb:digest},uvHash:"sha256:"+uvHash,rigHash:digest,
    clipHash:clips.map(({name,index,hash})=>({name,index,hash:legacy?digest:hash}))};
  const rev={id:"r1-"+sha(JSON.stringify(body)),...body};
  if (!matches(schema,rev)) throw Error("Invalid revision");
  return rev;
}
const encode=rev=>JSON.stringify(rev)+"\n";

function describeSplit(job,glb,bits,parts,uvHash,scriptHash) {
  if (glb.length>limit || sha(glb)!==job.outputHash || bits.length!==parts.length*524288)
    throw Error("Invalid split draft");
  const body={parent:job.baseRev,job:job.id,createdAt:job.createdAt,boundary:"open",
    inputs:{glb:"sha256:"+job.params.model,script:"blender/split_parts.py",scriptHash,
      labelsSha:job.params.labelsSha,uvHash},
    outputs:{glb:"sha256:"+job.outputHash,masks:"sha256:"+sha(bits)},parts};
  const rev={id:"r1-"+sha(JSON.stringify(body)),...body};
  if (!matches(splitSchema,rev)) throw Error("Invalid split revision");
  return rev;
}

function describeRig(job,glb,scriptHash) {
  if (glb.length>limit || sha(glb)!==job.outputHash) throw Error("Invalid rig draft");
  const body={parent:job.baseRev,job:job.id,createdAt:job.createdAt,
    inputs:{glb:"sha256:"+job.params.model,script:"blender/edit_rig.py",scriptHash,edit:job.params.edit},
    outputs:{glb:"sha256:"+job.outputHash},clips:inspectGlb(glb).clips};
  const rev={id:"r1-"+sha(JSON.stringify(body)),...body};
  if (!matches(rigSchema,rev)) throw Error("Invalid rig revision");
  return rev;
}

export async function prepare(root,job,result) {
  if (job.action==="edit_rig") {
    const {sha}=await revisionBytes(root,job.char,job.baseRev);
    const rev=describeRig({...job,outputHash:result.sha256},result.glb,"sha256:"+manifest.sha256["blender/edit_rig.py"]);
    return {rev,meta:sha};
  }
  if (job.action==="split_parts") {
    const {bytes,sha}=await revisionBytes(root,job.char,job.baseRev);
    if (sha!==job.params.model) throw Error("Stale model");
    const rev=describeSplit({...job,outputHash:result.sha256},result.glb,result.bits,result.parts,
      "sha256:"+layoutHash(bytes),"sha256:"+manifest.sha256["blender/split_parts.py"]);
    return {rev,meta:topology(bytes)};
  }
  const {model,uvHash,mask}=job.params;
  const topo=job.params.repair && topology((await revisionBytes(root,job.char,job.baseRev)).bytes);
  const meta=await regions(root,job.char,job.baseRev,model);
  if (!meta || meta.uvHash!==uvHash || meta.sha256!==mask) throw Error("Stale pins");
  const rev=describe({...job,outputHash:result.sha256},result.glb,"sha256:"+manifest.sha256["blender/bake_tint.py"]);
  return {meta:{...meta,topo},rev};
}

// Called synchronously after the last await and before committing the intent.
export function inputsCurrent(root,job,meta) {
  if (job.action==="edit_rig") return meta===job.params.model;
  if (job.action==="split_parts")
    return currentElements(join(root,job.char),meta)?.record.labelsSha===job.params.labelsSha;
  if (job.params.repair && currentElements(join(root,job.char),meta.topo)?.record.labelsSha!==job.params.repair.base)
    return false;
  const draft=draftState(root,job.char,meta);
  return !!draft.tints && draft.previous===job.params.outfitRev;
}

export function install(root,job,rev,glb,current,bits) {
  const {stage,target}=paths(root,job,true);
  if (present(target)) throw Error("Existing revision");
  mkdirSync(stage);
  const opts={flag:"wx",flush:true};
  writeFileSync(join(stage,files[0]),glb,opts);
  writeFileSync(join(stage,files[1]),encode(rev),opts);
  if (job.action==="split_parts") writeFileSync(join(stage,"masks.bin"),bits,opts);
  if (!current() || present(target)) throw Error("Registration stopped");
  renameSync(stage,target);
}

// Recovery never promotes staging bytes. Only the directory rename commits.
export function reconcile(root,job) {
  const {stage,target}=paths(root,job,false);
  if (!stage) return false;
  if (present(stage)) {
    directory(stage);
    for (const name of readdirSync(stage)) {
      const path=join(stage,name);
      if ((!files.includes(name) && !(job.action==="split_parts" && name==="masks.bin")) || !lstatSync(path).isFile()) throw Error("Unexpected staging file");
      unlinkSync(path);
    }
    rmdirSync(stage);
  }
  if (!present(target)) return false;
  verified(target,job);
  return true;
}

function verified(target,job) {
  directory(target);
  const glb=read(join(target,files[0]),limit);
  const raw=read(join(target,files[1]),256*1024).toString("utf8");
  const {inputs,parts,clipHash}=JSON.parse(raw);
  const rev=job.action==="edit_rig" ? describeRig(job,glb,inputs.scriptHash) : job.action==="split_parts"
    ? describeSplit(job,glb,read(join(target,"masks.bin"),7*524288),parts,inputs.uvHash,inputs.scriptHash)
    : describe(job,glb,inputs.scriptHash,clipHash?.[0]?.hash==="sha256:"+job.outputHash);
  if (rev.id!==job.revision || encode(rev)!==raw) throw Error("Changed revision");
  return {glb,rev};
}

// Offline adapters receive a checked, actor-owned job from the host.
export function verifiedRig(pathsRoot,job) {
  if (job.action!=="edit_rig" || job.state!=="done" || !/^r1-[a-f0-9]{64}$/.test(job.revision) ||
      !/^[a-z][a-z0-9-]{0,47}$/.test(job.char)) throw Error("Unavailable rig draft");
  const {target}=paths(pathsRoot,job,false);
  return {...verified(target,job),dir:dirname(target)};
}

// Only called with a checked, actor-owned job. Never consult the moving outfit pointer.
export function review(host,job,modelOnly,settings,actor) {
  const {characters,projectRoot}=host.paths;
  const {model,mask,uvHash,outfitRev}=job.params;
  if (job.action==="edit_rig" && job.state==="done" && job.revision) {
    const {glb,rev,dir}=verifiedRig(characters,job);
    if (modelOnly) return glb;
    const rig={},stats=inspectGlb(glb,rig);
    const spring=springRevision(dir,rev,rig,settings);
    return {character:job.char,lineage:{...rev,revision:rev.id,spring},rig,stats};
  }
  if (settings!==undefined || job.action!=="bake_tint" || job.state!=="done" || !job.revision ||
      host.trustedTint({id:job.char,rev:job.baseRev,...job.params})!==true) throw Error("Unavailable draft");
  const {target}=paths(characters,job,false);
  const {glb,rev}=verified(target,job);
  const outfits=join(characters,job.char,"outfits");
  directory(outfits);
  const bytes=read(join(outfits,outfitRev+".json"),2048);
  const outfit=JSON.parse(bytes);
  if (sha(bytes)!==outfitRev || !matches(outfitSchema,outfit) || outfit.rev!==job.baseRev ||
      outfit.model!==model || outfit.mask!==mask || outfit.uvHash!==uvHash) throw Error("Changed outfit");
  if (modelOnly) return glb;

  // Registry is a retryable projection of the committed revision. One synchronous
  // writer per checkout. A lost append acknowledgement is resolved by the next fold.
  const path=relative(projectRoot,join(target,"model.glb")).replaceAll("\\","/");
  if (!isAbsolute(projectRoot) || isAbsolute(path) || path.startsWith("../")) throw Error("Outside project");
  const artId="a-tint-"+rev.id.slice(3);
  const lineage={job:job.id,parent:rev.parent,inputs:rev.inputs,uvHash:rev.uvHash,
    tints:outfit.tints,revision:rev.id,outputs:rev.outputs,createdAt:rev.createdAt};
  const fields={artId,character:job.char,origin:"derived",parents:[],
    file:{path,sha256:job.outputHash,bytes:glb.length,kind:"model",mediaType:"model/gltf-binary"},
    generator:{tool:"Blender",op:job.action,params:lineage},cost:{basis:"free",estUsd:0,actualUsd:0}};
  const lookup=()=>host.registry.records().get(artId);
  let entry=lookup();
  if (!entry) {
    // The host stamps the requesting actor and the art-direction fingerprint (never from the job input).
    host.registry.append({type:"created",...structuredClone(fields)},actor);
    entry=lookup();
  }
  if (!entry || entry.deleted || Object.entries(fields).some(([k,v])=>!isDeepStrictEqual(entry[k],v)))
    throw Error("Registry conflict");
  return {artId,character:job.char,lineage};
}
