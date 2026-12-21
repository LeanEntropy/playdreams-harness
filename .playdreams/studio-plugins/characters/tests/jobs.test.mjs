import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJobs } from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
const sqlite=await loadSqlite();
// node:sqlite is the job store's owner lock; on an older Node the host reports jobs unavailable.
const skip=sqlite ? false : "node:sqlite unavailable (needs Node 22.13+)";
const test=(name,...rest)=>typeof rest[0]==="function" ? nodeTest(name,{skip},rest[0]) : nodeTest(name,{...rest[0],skip},rest[1]);

const pins={id:"example",rev:"r0-legacy",model:"a".repeat(64),mask:"b".repeat(64),
  uvHash:"c".repeat(64),outfitRev:"d".repeat(64)};
const glb=Buffer.from("fake"), result={glb,sha256:hash("sha256",glb)};
function project(t) {
  const jobs=makeTempDir("character-jobs-");
  t.after(()=>rmSync(jobs,{recursive:true,force:true,maxRetries:3}));
  return {paths:{jobs},generation:"one",isCurrent:g=>g==="one",sqlite};
}

test("validated inputs, persisted output, exclusive ownership and generation fence",async t=>{
  const ctx=project(t);
  let calls=0;
  const jobs=openJobs(ctx,()=>{ calls++; return result; });
  try {
    assert.throws(()=>openJobs(ctx),/locked/);
    assert.throws(()=>jobs.status("../escape"));
    for(const extra of [{id:"../bad"},{mask:"invalid"},{actor:"owner"},{rev:"r1"}])
      assert.throws(()=>jobs.start({...pins,...extra}),/Invalid job/);
    assert.equal(calls,0);
    const {id,completion}=jobs.start(pins);
    assert.equal(jobs.status(id).state,"running");
    assert.throws(()=>jobs.start(pins),/busy/);
    assert.throws(()=>jobs.close(),/busy/);
    assert.deepEqual((await completion).glb,glb);
    assert.equal(jobs.status(id).outputHash,result.sha256);
    assert.equal(jobs.cancel(id),false);
    const next=jobs.start(pins);
    ctx.generation="two";
    assert.equal((await next.completion).record.reason,"generation");
    assert.throws(()=>jobs.start(pins),/unavailable/);
    jobs.close();
    ctx.generation="one";
    const fresh=openJobs(ctx);
    try {
      assert.equal(fresh.status(id).state,"done");
      assert.equal(fresh.status(next.id).inputHash,fresh.status(id).inputHash);
    } finally { fresh.close(); }
  } finally { jobs.close(); }
});

test("cancel wins over late output and worker failures stay private",async t=>{
  const ctx=project(t);
  let signal, calls=0;
  const jobs=openJobs(ctx,async(_,input,s)=>{
    signal=s;
    if (++calls===2) throw Error("private diagnostic");
    return calls===1 ? result : {...result,glb:Buffer.alloc(0)};
  });
  try {
    const {id,completion}=jobs.start(pins);
    assert.equal(jobs.cancel("other"),false);
    assert(jobs.cancel(id) && jobs.cancel(id));
    assert(signal.aborted && jobs.status(id).cancelRequested);
    const cancelled=await completion;
    assert.equal(cancelled.record.state,"cancelled");
    assert(!cancelled.glb);
    for (let i=0;i<2;i++) {
      const {record}=await jobs.start(pins).completion;
      assert.equal(record.reason,"bake");
      assert.equal(record.outputHash,null);
      assert(!readFileSync(join(ctx.paths.jobs,record.id+".json"),"utf8").includes("private"));
    }
  } finally { jobs.close(); }
});

test("unexpected Blender exit persists a safe reason across restart",async t=>{
  const ctx=project(t);
  const jobs=openJobs(ctx,async()=>{throw Object.assign(Error("private path"),{code:"BLENDER_EXIT"});});
  const {id,completion}=jobs.start(pins);
  await completion;
  jobs.close();
  const next=openJobs(ctx);
  try {
    const record=next.status(id);
    assert.equal(record.state,"failed");
    assert.equal(record.reason,"blender_exit");
    assert.equal(record.outputHash,null);
    assert(!record.revision && !JSON.stringify(record).includes("private"));
  } finally { next.close(); }
});

test("damaged pins prevent recovery and release ownership",async t=>{
  const ctx=project(t), jobs=openJobs(ctx,()=>result);
  const {id,completion}=jobs.start(pins);
  await completion;
  jobs.close();
  const file=join(ctx.paths.jobs,id+".json"), original=readFileSync(file,"utf8");
  writeFileSync(file,original.replace(pins.mask,pins.model));
  assert.throws(()=>openJobs(ctx),/Invalid job/);
  writeFileSync(file,original);
  openJobs(ctx).close();
});

for(const cancel of [true,false]) test("failed "+(cancel?"cancel":"terminal")+" write blocks new work and recovers conservatively",async t=>{
  const ctx=project(t), jobs=openJobs(ctx,()=>result);
  const {id,completion}=jobs.start(pins);
  const path=join(ctx.paths.jobs,id+".tmp");
  mkdirSync(path);
  if (cancel) assert.throws(()=>jobs.cancel(id),/storage/);
  await assert.rejects(completion,/storage/);
  assert.throws(()=>jobs.start(pins),/unavailable/);
  jobs.close();
  assert.throws(()=>openJobs(ctx),/Unsafe/);
  rmdirSync(path);
  const fresh=openJobs(ctx);
  try { assert.equal(fresh.status(id).reason,"interrupted"); }
  finally { fresh.close(); }
});

for (const cancel of [false,true]) test("forced host exit after "+(cancel?"cancel":"start"),{timeout:15000},async t=>{
  const ctx=project(t);
  const source=`
    import {openJobs} from "${new URL("../server/jobs.mjs",import.meta.url)}";
    const jobs=openJobs({... ${JSON.stringify(ctx)},sqlite:await import("node:sqlite"),isCurrent:()=>true},()=>new Promise(()=>{}));
    const {id}=jobs.start(${JSON.stringify(pins)});
    if (${cancel}) jobs.cancel(id);
    // Keep the SQLite owner reachable until the parent kills this host.
    globalThis.hostJobs=jobs;
    setInterval(()=>{},1000);
    process.send(id);
  `;
  const child=spawn(process.execPath,["--input-type=module","-e",source],{
    stdio:["ignore","ignore","inherit","ipc"],windowsHide:true,env:{SystemRoot:process.env.SystemRoot}
  });
  const exited=once(child,"exit");
  try {
    const [id]=await Promise.race([once(child,"message"),exited.then(()=>{throw Error("Premature exit");})]);
    assert.throws(()=>openJobs(ctx),/locked/);
    const temp=join(ctx.paths.jobs,id+".tmp"), other=join(ctx.paths.jobs,"other.tmp");
    writeFileSync(temp,"{");
    writeFileSync(other,"keep");
    child.kill("SIGKILL");
    await exited;
    const fresh=openJobs(ctx,()=>result);
    try {
      const recovered=fresh.status(id);
      assert.equal(recovered.state,cancel?"cancelled":"failed");
      assert.equal(recovered.reason,cancel?null:"interrupted");
      assert(!existsSync(temp) && existsSync(other));
      const retry=fresh.start(pins);
      assert.notEqual(retry.id,id);
      assert.equal((await retry.completion).record.state,"done");
    } finally { fresh.close(); }
  } finally {
    if (!child.killed) child.kill("SIGKILL");
    await exited;
  }
});

test("split jobs use distinct pins, share the tint slot and survive restart",async t=>{
  const ctx=project(t);
  const {id,rev,model}=pins, split={id,rev,model,labelsSha:"sha256:"+"e".repeat(64)};
  const jobs=openJobs(ctx);
  let work;
  try {
    assert.throws(()=>jobs.start(split),/Invalid job/);
    assert.throws(()=>jobs.startSplit(pins),/Invalid job/);
    work=jobs.startSplit(split);
    assert.throws(()=>jobs.start(pins),/busy/);
    assert.equal(jobs.cancel(work.id),true);
    assert.equal((await work.completion).record.state,"cancelled");
  } finally { jobs.close(); }
  const reopened=openJobs(ctx);
  try {
    const job=reopened.status(work.id);
    assert.equal(job.state,"cancelled");
    assert.equal(job.action,"split_parts");
    assert.equal(job.params.labelsSha,split.labelsSha);
  } finally { reopened.close(); }
});
