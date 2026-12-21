import { randomUUID } from "node:crypto";
import { hash, readJson } from "./node-compat.mjs";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { matches } from "./schema.mjs";
import { prepare, inputsCurrent, install, reconcile } from "./registration.mjs";
import { computeRig } from "./edit-rig.mjs";
import { computeSplit } from "./split.mjs";
import { revisionBytes } from "./library.mjs";
import { screenshot } from "./screenshot.mjs";
import { bakeTint } from "./bake.mjs";
const schema = readJson("schemas/job.json");

const validId = new RegExp(schema.properties.id.pattern);
// Jobs run for a harness actor ({type,name,via,...}) the host resolved, never one from the request.
// Owners compare type and name. v1 records named "user" (the studio page) or "jen" (Jen's link).
const legacyActors={user:{type:"human",name:"studio-ui"},jen:{type:"agent",name:"jen"}};
export const validActor=actor=>matches(schema.$defs.actor,actor);
export function sameActor(a,b) {
  const who=x=>typeof x==="string"?legacyActors[x]:x;
  const [x,y]=[who(a),who(b)];
  return typeof x?.type==="string" && x.type===y?.type && x.name===y.name;
}
const now = () => new Date().toISOString();
function digest({action,char,baseRev,params}) {
  if (action==="render") return hash("sha256",JSON.stringify([action,char,baseRev,params.model]));
  if (action==="edit_rig") return hash("sha256",JSON.stringify([action,char,baseRev,params.model,params.edit]));
  if (action==="split_parts") return hash("sha256",JSON.stringify([action,char,baseRev,params.model,params.labelsSha]));
  const {model,mask,uvHash,outfitRev} = params;
  const pins=[action,char,baseRev,model,mask,uvHash,outfitRev];
  if (params.repair) pins.push(params.repair);
  return hash("sha256",JSON.stringify(pins));
}
function check(record,id) {
  if (!matches(schema,record) || (record.action==="render")!==(Object.keys(record.params).length===1) || (record.action==="edit_rig")!==Object.hasOwn(record.params,"edit") ||
       (record.action==="split_parts")!==Object.hasOwn(record.params,"labelsSha") || record.id!==id || digest(record)!==record.inputHash ||
      (record.state==="registering" && !record.revision) ||
      (record.revision && !["registering","done"].includes(record.state)) ||
      (["registering","done"].includes(record.state))!==(record.outputHash!==null) ||
      (record.state==="failed")!==(record.reason!==null) ||
      (record.state!=="running" && record.cancelRequested!==(record.state==="cancelled")))
    throw Error("Invalid job");
  return record;
}
function regular(file) {
  const s=lstatSync(file);
  if (!s.isFile() || s.nlink!==1 || s.size>4096) throw Error("Unsafe job file");
}

// Trusted local project only. SQLite holds an OS lock for the host lifetime.
// No PID recycling, stale lock deletion or timeout-based takeover.
// The host passes node:sqlite as ctx.sqlite (loaded dynamically): a static import would stop the
// whole MCP server from starting on a Node without it.
export function openJobs(ctx,compute=bakeTint) {
  const DatabaseSync=ctx.sqlite?.DatabaseSync;
  if (typeof DatabaseSync!=="function") throw Object.assign(new Error("local jobs need Node 22.13+"),{code:"JOBS_UNAVAILABLE"});
  const characters=ctx.paths.characters, root=ctx.paths.jobs, generation=ctx.generation;
  const current=()=>ctx.paths.characters===characters && ctx.paths.jobs===root && ctx.generation===generation && ctx.isCurrent(generation)===true;
  if (!generation || !current() || !isAbsolute(root)) throw Error("Job host unavailable");
  mkdirSync(root,{recursive:true});
  if (relative(root,realpathSync.native(root)) || !lstatSync(root).isDirectory()) throw Error("Unsafe job root");
  const lock=join(root,"owner.sqlite");
  try { regular(lock); } catch(e) { if(e.code!=="ENOENT") throw e; }
  const owner=new DatabaseSync(lock);
  let active, closed=false, broken=false;
  function status(id) {
    if (closed || typeof id!=="string" || !validId.test(id)) throw Error("Invalid job lookup");
    const path=join(root,id+".json");
    regular(path);
    return check(JSON.parse(readFileSync(path,"utf8")),id);
  }
  function save(record) {
    if (broken) throw Error("Job storage unavailable");
    const {id}=check(record,record.id);
    const temp=join(root,id+".tmp");
    try {
      writeFileSync(temp,JSON.stringify(record)+"\n",{flag:"wx",flush:true,mode:0o600});
      renameSync(temp,join(root,id+".json"));
    } catch {
      broken=true;
      throw Error("Job storage unavailable");
    }
  }
  function finish(job,state,reason=null,outputHash=null) {
    const record={...job,state,reason,outputHash,updatedAt:now()};
    if (state!=="done") delete record.revision;
    save(record);
    return record;
  }
  try {
    owner.exec("BEGIN EXCLUSIVE");
    const files=readdirSync(root);
    for (const file of files) {
      if (/^j-[a-f0-9]{32}\.tmp$/.test(file)) {
        const path=join(root,file);
        regular(path);
        unlinkSync(path);
      }
    }
    // Finish interrupted writes only after freeing all temporary names.
    for (const file of files) {
      if (/^j-[a-f0-9]{32}\.json$/.test(file)) {
        const job=status(file.slice(0,-5));
        if (job.state==="registering") {
          if (reconcile(characters,job)) finish(job,"done",null,job.outputHash);
          else finish(job,"failed","interrupted");
        } else if (job.state==="running") {
          if (job.cancelRequested) finish(job,"cancelled");
          else finish(job,"failed","interrupted");
        }
      }
    }
  } catch(e) {
    owner.close();
    throw e;
  }

  async function run(slot) {
    const {job,controller}=slot;
    try {
      if (job.action==="render") {
        try {
          const {bytes,sha}=await revisionBytes(characters,job.char,job.baseRev);
          if (sha!==job.params.model) return {record:finish(job,"failed","stale")};
          const image=await ctx.blenderRun("render",{glb:bytes,signal:controller.signal});
          if (image.length>576*1024 || image.readUInt32BE(16)!==384 || image.readUInt32BE(20)!==384) throw Error();
          const png=await screenshot(image.toString("base64"),true);
          controller.signal.throwIfAborted();
          if (!current()) return {record:finish(job,"failed","generation")};
          writeFileSync(join(root,job.id+".png"),png,{flag:"wx",flush:true,mode:0o600});
          return {record:finish(job,"done",null,hash("sha256",png))};
        } catch (error) {
          if (slot.job.cancelRequested) return {record:finish(slot.job,"cancelled")};
          return {record:finish(job,"failed",error.code==="BLENDER_EXIT"?"blender_exit":"render")};
        }
      }
      let result, exited=false;
      try {
        const worker=job.action==="edit_rig"?computeRig:job.action==="split_parts"?computeSplit:compute;
        result=await worker(ctx,{id:job.char,rev:job.baseRev,...job.params},controller.signal);
        if (!Buffer.isBuffer(result.glb) || !result.glb.length ||
            hash("sha256",result.glb)!==result.sha256) result=null;
      } catch (error) { exited=error?.code==="BLENDER_EXIT"; result=null; } // Worker diagnostics may contain paths or command lines.
      if (slot.job.cancelRequested) return {record:finish(slot.job,"cancelled")};
      if (!current()) return {record:finish(job,"failed","generation")};
      if (exited) return {record:finish(job,"failed","blender_exit")};
      if (!result) return {record:finish(job,"failed",job.action==="edit_rig"?"rig":job.action==="split_parts"?"split":"bake")};
      // Computation-only fake workers can run without a project.
      if (!characters && compute!==bakeTint)
        return {record:finish(job,"done",null,result.sha256),glb:result.glb};
      let rev;
      try {
        const prepared=await prepare(characters,job,result);
        if (inputsCurrent(characters,job,prepared.meta)) rev=prepared.rev;
      } catch { /* Missing or changed inputs cannot become a revision. */ }
      if (slot.job.cancelRequested) return {record:finish(slot.job,"cancelled")};
      if (!current()) return {record:finish(job,"failed","generation")};
      if (!rev) return {record:finish(job,"failed","stale")};
      const intent={...job,state:"registering",outputHash:result.sha256,revision:rev.id,updatedAt:now()};
      save(intent);
      try { install(characters,intent,rev,result.glb,current,result.bits); }
      catch {
        broken=true;
        throw Error("Registration unavailable");
      }
      return {record:finish(intent,"done",null,result.sha256),glb:result.glb};
    } finally { active=null; }
  }
  function start(action,{id:char,rev:baseRev,...params},actor="offline") {
      if (closed || broken || !current()) throw Error("Job host unavailable");
      if (active) throw Error("Job busy");
      const id="j-"+randomUUID().replaceAll("-",""), createdAt=now();
      const job={id,char,baseRev,params,createdAt,updatedAt:createdAt,actor,action,
        quote:{currency:"USD",amount:0,source:"local"},state:"running",reason:null,cancelRequested:false,outputHash:null};
      job.inputHash=digest(job);
      save(job);
      active={job,controller:new AbortController()};
      return {id,completion:run(active)};
  }
  return {
    status,
    start:start.bind(null,"bake_tint"),
    startRender:start.bind(null,"render"),
    image(id) {
      const job=status(id);
      if (job.action!=="render" || job.state!=="done") throw Error();
      const file=join(root,id+".png"), stat=lstatSync(file);
      if (!stat.isFile() || stat.nlink!==1 || stat.size>600*1024) throw Error();
      const bytes=readFileSync(file);
      if (hash("sha256",bytes)!==job.outputHash) throw Error();
      return {png:bytes.toString("base64")};
    },
    startRig:(args,actor)=>start("edit_rig",structuredClone(args),actor),
    startSplit:start.bind(null,"split_parts"),
    cancel(id) {
      if (!active || id!==active.job.id || !current()) return false;
      if (!active.job.cancelRequested) {
        const next={...active.job,cancelRequested:true,updatedAt:now()};
        try {
          save(next);
          active.job=next;
        } finally { active.controller.abort(); }
      }
      return true;
    },
    close() {
      if (active) throw Error("Job busy");
      if (!closed) owner.close();
      closed=true;
    }
  };
}
