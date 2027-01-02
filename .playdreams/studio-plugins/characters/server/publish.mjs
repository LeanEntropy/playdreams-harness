import { randomUUID } from "node:crypto";
import { hash, readJson } from "./node-compat.mjs";
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { matches } from "./schema.mjs";
import { selectExporter, exportTarget, profileEngine } from "./exporters/index.mjs";
import { decodeManifest, encodeManifest, tintSnapshot } from "./manifest.mjs";
import { markImports } from "./godot-imports.mjs";
import { storeExtras } from "./publish-extras.mjs";
const schema = readJson("schemas/publish-request.json");

const sha=bytes=>hash("sha256",bytes);
const digest=value=>sha(JSON.stringify(value));
const APPROVAL=/^apr_[0-9a-f]{24}$/;
// A refusal the caller can act on: the destination moved, or the reviewed snapshot is not the plan.
const refuse=(code,message)=>Object.assign(Error(message),{code,status:409});

export function directory(path) {
  if (!isAbsolute(path) || !lstatSync(path).isDirectory() || relative(path,realpathSync.native(path)))
    throw Error();
  return realpathSync.native(path);
}

export function readManifest(root) {
  const path=join(root,"manifest.json");
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink!==1 || stat.size>1024*1024) throw Error();
  return readFileSync(path);
}

function manifestHash(root) {
  const bytes=readManifest(root);
  return bytes===null ? null : sha(bytes);
}

// Bytes stand in as their digest, keys sorted: one text per v2 payload.
const pinned=v=>Buffer.isBuffer(v) || v instanceof Uint8Array ? {sha256:sha(Buffer.from(v))}
  : Array.isArray(v) ? v.map(pinned)
  : v && typeof v==="object" ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,pinned(v[k])])) : v;

// The job dispatcher fences the checkout, generation, actor and trusted inputs. The plan names the
// exact reviewed output, outfit, destination, previous manifest bytes and the v2 payload (the saved
// sockets, loadouts, items, springs and face from the store, or a host publishExtras), each by digest.
function snapshot(ctx,req,{job,revision,profile}) {
  if (ctx.config?.enablePublish!==true) throw Error();
  const target=exportTarget(ctx,profile);
  // The host's fence: the configured game dir (ctx.contain). No fence, no publish.
  if (typeof ctx.contain!=="function" || ctx.contain(target.root)!==true) throw Error();
  const root=directory(target.root);
  const destination=relative(directory(ctx.paths.projectRoot),root).split(sep).join("/");
  if (!destination || isAbsolute(destination) || destination.split("/")[0]===".." ||
      !/^[a-zA-Z0-9_./ -]+$/.test(destination)) throw Error();
  const {character,lineage}=ctx.localJobs.dispatch(ctx,req,"job-review",{id:job});
  if (lineage.inputs.repair) throw Error("Repair requires request review");
  if (lineage.revision!==revision) throw Error();
  const extras=(typeof ctx.publishExtras==="function" ? ctx.publishExtras(character,lineage)
    : storeExtras(ctx,character,lineage,profileEngine(target.profile))) ?? null;
  const plan={v:1,action:"char_publish",id:character,job,rev:revision,generation:ctx.generation,
    outfitRev:lineage.inputs.outfitRev,source:lineage.inputs.glb,outputSha256:lineage.outputs.glb,
    profile:target.profile,format:"uncompressed-v1",destination,prevManifestHash:manifestHash(root),
    extrasSha256:extras===null ? null : digest(pinned(extras)),includes:included(extras)};
  return {plan,root,extras};
}

// What the approval card lists: how many of each extra travel with the model.
const count=v=>Array.isArray(v) ? v.length : v && typeof v==="object" ? Object.keys(v).length : 0;
const included=x=>x===null ? null : {sockets:count(x.sockets),loadouts:count(x.loadouts),items:count(x.items),
  springs:count(x.springs),faceClips:count(x.faceClips),eyeAtlas:!!x.eyeAtlas,
  ...(count(x.extensions) ? {extensions:Object.entries(x.extensions).map(([id,e])=>e.text ?? id)} : {})};

/** What the page sends back with a click, so the click means exactly the list that was shown. */
export const planDigest=plan=>digest(pinned(plan));

// Refusals whose text names what the user can change. Everything else stays private.
const ACTIONABLE=new Set(["MANIFEST_MOVED","PLAN_CHANGED","MANIFEST_TOO_LARGE","VALUES_UNREADABLE"]);

const argsOf=plan=>({character:plan.id,revision:plan.rev,outfitRev:plan.outfitRev,output:plan.outputSha256,
  format:plan.format,expectedManifest:plan.prevManifestHash,profile:plan.profile});

// The whole manifest is built once before anyone is asked, to refuse one over its size limit. Any
// other fault stays for publishTint, which builds it again from the approved plan.
function checkSize(ctx,req,{plan,root,extras}) {
  if (!extras?.extensions) return;
  try {
    tintSnapshot({args:argsOf(plan),glb:ctx.localJobs.dispatch(ctx,req,"job-model",{id:plan.job}),
      decision:"apr_"+"0".repeat(24),extras},readManifest(root));
  } catch (e) { if (e.code==="MANIFEST_TOO_LARGE") throw e; }
}

// The plan the host freezes and shows on the approval card. Reading it registers the reviewed draft.
export function planPublish(ctx,req,input) {
  try {
    if (!matches(schema,input)) throw Error();
    const now=snapshot(ctx,req,structuredClone(input));
    checkSize(ctx,req,now);
    return structuredClone(now.plan);
  } catch (e) {
    if (e?.code==="MANIFEST_TOO_LARGE" || e?.code==="VALUES_UNREADABLE") throw refuse(e.code,e.message);
    throw Error("Character publish unavailable");
  }
}

// The live snapshot must still be the frozen plan, field for field.
function current(ctx,req,plan) {
  const now=snapshot(ctx,req,{job:plan.job,revision:plan.rev,profile:plan.profile});
  if (now.plan.prevManifestHash!==plan.prevManifestHash)
    throw refuse("MANIFEST_MOVED","the destination manifest changed since the plan: quote again");
  if (digest(pinned(now.plan))!==digest(pinned(plan)))
    throw refuse("PLAN_CHANGED","the reviewed draft changed since the plan: quote again");
  return now;
}

function verifyBytes(path,bytes,links=1n) {
  const stat=lstatSync(path,{bigint:true});
  if (!stat.isFile() || stat.nlink!==links || stat.size!==BigInt(bytes.length) ||
      !readFileSync(path).equals(bytes)) throw Error();
  return stat;
}

// Only under the checkout and destination locks, after fresh approval.
// A killed linkSync install can leave exactly one extra name for this GLB.
export const stagingName=/^\.publish-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
function recoverLink(dir,path,bytes) {
  const file=verifyBytes(path,bytes,2n);
  if (!file.ino) throw Error();
  for (const name of readdirSync(dir)) {
    if (!stagingName.test(name)) continue;
    const tmp=join(dir,name);
    const candidate=lstatSync(tmp,{bigint:true});
    if (candidate.isFile() && candidate.nlink===2n &&
        candidate.dev===file.dev && candidate.ino===file.ino) {
      unlinkSync(tmp);
      return;
    }
  }
  throw Error();
}

function staged(dir,bytes,install) {
  const tmp=join(dir,".publish-"+randomUUID()+".tmp");
  writeFileSync(tmp,bytes,{flag:"wx",flush:true});
  try {
    verifyBytes(tmp,bytes);
    install(tmp);
  } finally {
    try { unlinkSync(tmp); } catch(e) { if (e.code!=="ENOENT") throw e; }
  }
}

// One digest-named file under the export root: a fresh name is hard-linked from a staged copy.
// Both its folder and its path pass the host fence; what this call creates is recorded in `wrote`
// with its identity (a folder, or a file's size and sha256) so rollback removes only its own bytes.
function install(root,rel,bytes,contain,wrote) {
  const dir=join(root,dirname(rel)), path=join(root,rel);
  if (contain(dir)!==true) throw Error();
  if (!lstatSync(dir,{throwIfNoEntry:false})) { mkdirSync(dir); wrote.push({path:dir,dir:true}); }
  directory(dir);
  if (contain(path)!==true) throw Error();
  const existing=lstatSync(path,{throwIfNoEntry:false});
  if (!existing) { staged(dir,bytes,tmp=>linkSync(tmp,path)); wrote.push({path,size:bytes.length,sha256:sha(bytes)}); }
  else if (existing.nlink===2) recoverLink(dir,path,bytes);
  verifyBytes(path,bytes);
}

// The job owner holds BEGIN EXCLUSIVE across the checkout. Serialize publishers
// within that owner too, including the asynchronous exporter build.
// Publish exactly the frozen plan under the host's approval id (the human's card or click; the
// host checks it, never this package). Nothing here grants or derives an approval.
const writing=new Set();
// Best effort: remove what a refused publish installed, newest first; reported, never thrown.
// A path is removed only while it still holds what this publish wrote: the same bytes, or a real
// folder that is empty (rmdir refuses one that is not). Anything else is someone's: left, reported.
function ours(item) {
  const stat=lstatSync(item.path);
  if (item.dir) return stat.isDirectory();
  return stat.isFile() && stat.size===item.size && sha(readFileSync(item.path))===item.sha256;
}
function undo(wrote) {
  const removed=[], left=[];
  for (const item of wrote.reverse()) {
    try {
      if (!ours(item)) throw Error();
      (item.dir ? rmdirSync : unlinkSync)(item.path);
      removed.push(item.path);
    } catch { left.push(item.path); }
  }
  return {removed,left};
}
export async function publishTint(ctx,plan,approval,req) {
  let root;
  const wrote=[];
  try {
    if (!plan || typeof plan!=="object" || plan.v!==1 || plan.action!=="char_publish" ||
        typeof approval!=="string" || !APPROVAL.test(approval)) throw Error();
    const now=current(ctx,req,plan);
    root=now.root;
    if (writing.has(root)) { root=undefined; throw Error(); }
    writing.add(root);
    const glb=ctx.localJobs.dispatch(ctx,req,"job-model",{id:plan.job});
    if ("sha256:"+sha(glb)!==plan.outputSha256) throw Error();
    const args=argsOf(plan);
    const previous=readManifest(root);
    const snapshot=tintSnapshot({args,glb,decision:approval,...(now.extras ? {extras:now.extras} : {})},previous);
    const {adapter}=selectExporter(ctx,undefined,args.profile);
    const file=snapshot.manifest.characters[args.character].files.default;
    const manifest=encodeManifest(snapshot.manifest);
    const files=await adapter.build(snapshot);
    // v2: item GLBs and face files travel too. Each path and digest must be one the manifest names.
    const entry=snapshot.manifest.characters[args.character];
    const named=new Map([[file.path,file.sha256],
      ...Object.values(snapshot.manifest.items).map(item=>[item.path,item.sha256]),
      ...[...(entry.faceClips ?? []),...(entry.eyeAtlas ? [entry.eyeAtlas] : [])].map(ref=>[ref.path,ref.sha256])]);
    const outputs=[...files].filter(([path])=>path!=="manifest.json");
    if (files.size!==1+snapshot.glbs.size+snapshot.assets.size || !manifest.equals(files.get("manifest.json")) ||
        !glb.equals(files.get(file.path)) || outputs.some(([path,bytes])=>named.get(path)!==sha(bytes)))
      throw Error();
    // No await between the renewed snapshot check and the manifest switch.
    const recheck=()=>current(ctx,req,plan);
    recheck();
    for (const [path,bytes] of outputs) install(root,path,bytes,ctx.contain,wrote);
    // The manifest compare-and-replace is atomic only within this process (`writing` and the job
    // owner's lock): another process may still replace manifest.json between this last check and
    // the rename. Cross-process locking is out of scope (Sol review 2026-12-20 S4).
    staged(root,manifest,tmp=>{
      recheck();
      if (manifestHash(root)!==plan.prevManifestHash) throw refuse("MANIFEST_MOVED","the destination manifest changed");
      renameSync(tmp,join(root,"manifest.json"));
    });
    // Godot only: a manifest-only change must also reach the imported scenes (godot-imports.mjs).
    const unmarked=args.profile!=="godot4" ? [] : markImports(root,snapshot.manifest,
      previous===null ? null : decodeManifest(previous),{contain:ctx.contain,
        replace:(path,bytes)=>staged(dirname(path),bytes,tmp=>renameSync(tmp,path))});
    return {status:"published",revision:plan.rev,manifestHash:sha(manifest),
      ...(unmarked.length ? {reimportInGodot:unmarked} : {}),
      ...(args.profile==="godot4" && ctx.oldGodotImporter?.() ? {updateGodotImporter:true} : {}),
      // Unity reads a manifest only when somebody runs the import (CharacterImporter.cs).
      ...(args.profile==="unity" ? {importInUnity:plan.destination+"/manifest.json"} : {})};
  } catch (e) {
    const cleanup=wrote.length ? {cleanup:undo(wrote)} : {};
    if (ACTIONABLE.has(e?.code)) throw Object.assign(refuse(e.code,e.message),cleanup);
    throw Object.assign(Error("Character publish unavailable"),cleanup);
  } finally { if (root) writing.delete(root); }
}
