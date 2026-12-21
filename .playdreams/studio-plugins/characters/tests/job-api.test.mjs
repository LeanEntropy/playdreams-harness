import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import {test as nodeTest} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {register,startLocalJobs} from "../plugin.mjs";
import {openJobs} from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
const sqlite=await loadSqlite();
// node:sqlite is the job store's owner lock; on an older Node the host reports jobs unavailable.
const skip=sqlite ? false : "node:sqlite unavailable (needs Node 22.13+)";
const test=(name,...rest)=>typeof rest[0]==="function" ? nodeTest(name,{skip},rest[0]) : nodeTest(name,{...rest[0],skip},rest[1]);

const pin="a".repeat(64);
const args={id:"hero",action:"bake_tint",params:{rev:"r0-legacy",model:pin,mask:pin,uvHash:pin,outfitRev:pin}};
const secret="private-test-canary";
// Harness actors (playdreams-mcp/art-actor.mjs): the host resolves them, never the request.
const ASTRA={type:"agent",name:"astra",via:"mcp"}, JEN={type:"agent",name:"jen",via:"mcp"};
const PAGE={type:"human",name:"studio-ui",via:"studio-ui"};
function host(t) {
  const jobs=makeTempDir("job-api-");
  t.after(()=>{ ctx.localJobs?.close(); rmSync(jobs,{recursive:true,force:true}); });
  const ctx={paths:{jobs,characters:join(jobs,"characters")},generation:"one",isCurrent:g=>g==="one",sqlite,
    recoverWorkers:async()=>{},trustedTint:input=>input.model===pin,blenderRun(){throw Error(secret);},
    canWrite:()=>true,jobActor:()=>ASTRA};
  return ctx;
}
function bind(ctx) {
  const api={},bind=(name,fn)=>{api[name]=fn;};
  register({...ctx,mcp:{bind}});
  register({...ctx,routes:{get(){},post:bind},auth:{checkRequest:req=>({ok:req.allowed})},
    readJson(req,limit){assert.equal(limit,2048); return req.body;}});
  api.post=(route,body,extra={},query="")=>api[route]({method:"POST",headers:{"x-pd-generation":"one"},
    allowed:true,body,...extra},new URLSearchParams(query));
  return api;
}
const refused={message:"Character job unavailable"};
test("shutdown fences existing bindings immediately and releases ownership after completion",async t=>{
  const ctx=host(t);
  ctx.localJobs=await startLocalJobs(ctx);
  const api=bind(ctx);
  const {id}=await api.char_job(args);
  const drained=ctx.localJobs.shutdown();
  assert.equal(ctx.localJobs.shutdown(),drained);
  await assert.rejects(api.char_job_status({id}),refused);
  await drained;
  await assert.rejects(api.char_job(args),refused);
  const reopened=openJobs(ctx);
  try { assert.equal(reopened.status(id).reason,"bake"); }
  finally { reopened.close(); }
});

test("startup recovery holds the lock, releases on failure and checks generation again",async t=>{
  const ctx=host(t);
  let locked=false;
  ctx.recoverWorkers=async root=>{
    assert.equal(root,ctx.paths.jobs);
    assert.throws(()=>openJobs(ctx),/locked/);
    locked=true;
    throw Error(secret);
  };
  await assert.rejects(startLocalJobs(ctx),{message:"Job recovery unavailable"});
  assert(locked);
  ctx.recoverWorkers=async()=>{ctx.generation="two";};
  await assert.rejects(startLocalJobs(ctx),/recovery unavailable/);
  ctx.generation="one";
  openJobs(ctx).close();
});

test("both transports deny untrusted inputs, spoofed actors and stale or missing capabilities",async t=>{
  const ctx=host(t);
  const disabled=bind(ctx);
  const localJobs=await startLocalJobs(ctx);
  ctx.localJobs=localJobs;
  const api=bind(ctx);
  for (const extra of [{allowed:false},{method:"GET"},{headers:{}}])
    assert.equal(await api.post("job",args,extra),null);
  assert.equal(await api.post("job",args,{},"id=x"),null);
  for (const invalid of [{...args,actor:"user"},{...args,action:"paid"},
      {...args,params:{...args.params,model:"b".repeat(64)}},{...args,params:{...args.params,path:secret}}]) {
    assert.equal(await api.post("job",invalid),null);
    await assert.rejects(api.char_job(invalid),refused);
  }
  for (const denied of [disabled,...[{generation:"two"},{jobActor:()=>"offline"},
      {jobActor:()=>{throw Error(secret);}},{canWrite:()=>false},{paths:{...ctx.paths,jobs:tmpdir()}}]
      .map(change=>bind({...ctx,...change}))]) {
    assert.equal(await denied.post("job",args),null);
    await assert.rejects(denied.char_job(args),refused);
  }
});

test("shared jobs persist the requester, isolate cancellation and sanitize failures",async t=>{
  const ctx=host(t);
  ctx.localJobs=await startLocalJobs(ctx);
  const api=bind(ctx),other=bind({...ctx,jobActor:()=>JEN});
  const {id,actor,quote}=await api.char_job(args);
  assert.deepEqual(actor,ASTRA);
  assert.equal(quote.amount,0);
  assert.equal(await other.post("job-status",{id}),null);
  await assert.rejects(other.char_job_cancel({id}),refused);
  assert.equal((await api.post("job-cancel",{id})).cancelRequested,true);
  async function terminal(id) {
    for (let i=0;i<100;i++) {
      const job=await api.char_job_status({id});
      if (job.state!=="running") return job;
      await delay(10);
    }
    assert.fail("job timeout");
  }
  assert.equal((await terminal(id)).state,"cancelled");
  const next=await api.post("job",args);
  const result=await terminal(next.id);
  assert.equal(result.reason,"bake");
  assert.deepEqual(JSON.parse(readFileSync(join(ctx.paths.jobs,next.id+".json"))),result);
  assert(!JSON.stringify(result).includes(ctx.paths.jobs));
  ctx.isCurrent=()=>false;
  await assert.rejects(api.char_job_status({id}),refused);
});

test("portrait review survives restart, checks actor and digest, and creates no revision",async t=>{
  const ctx=host(t);
  const {cpSync,writeFileSync,readdirSync}=await import("node:fs");
  const {hash}=await import("node:crypto");
  const {png}=await import("../server/png.mjs");
  const dir=join(ctx.paths.characters,"fox");
  cpSync(new URL("../fixtures/fox",import.meta.url),dir,{recursive:true});
  const glb=readFileSync(join(dir,"revs/r0-legacy/model.glb"));
  const input={id:"fox",rev:"r0-legacy",model:hash("sha256",glb),uvHash:pin,mask:pin};
  const image=png(Buffer.alloc(384*384*4,255),384,384);
  ctx.trustedTint=arg=>arg.model===input.model;
  ctx.blenderRun=async (name,request)=>{
    assert.equal(name,"render");
    assert.deepEqual(request.glb,glb);
    return image;
  };
  ctx.localJobs=await startLocalJobs(ctx);
  const api=bind(ctx);
  assert.equal(await api.post("job-render",{...input,model:pin}),null);
  const {id}=await api.post("job-render",input);
  await ctx.localJobs.shutdown();
  ctx.localJobs=await startLocalJobs(ctx);
  const reopened=bind(ctx);
  const result=await reopened.post("job-status",{id});
  assert.equal(result.state,"done");
  assert.equal(result.outputHash,hash("sha256",image));
  assert.deepEqual(readdirSync(join(dir,"revs")),["r0-legacy"]);
  assert.equal(await bind({...ctx,jobActor:()=>JEN}).post("job-image",{id}),null);
  assert.deepEqual(await reopened.post("job-image",{id}),{png:image.toString("base64")});
  writeFileSync(join(ctx.paths.jobs,id+".png"),"changed");
  assert.equal(await reopened.post("job-image",{id}),null);
});

// Behaviour change (Task 6): jobs carry the harness actor object, not the plugin's "user"|"jen"|"astra".
test("jobs record the host's harness actor, ownership is type and name, plugin actor names are refused",async t=>{
  const ctx=host(t);
  ctx.localJobs=await startLocalJobs(ctx);
  const api=bind(ctx);
  const {id,actor}=await api.char_job(args);
  assert.deepEqual(actor,ASTRA);
  const same=bind({...ctx,jobActor:()=>({...ASTRA,via:"chat",by:"octo"})});
  assert.equal((await same.post("job-status",{id})).id,id);
  for (const other of [JEN,{...ASTRA,type:"human"},PAGE])
    assert.equal(await bind({...ctx,jobActor:()=>other}).post("job-status",{id}),null);
  for (const legacy of ["user","jen","astra",{type:"user"},{type:"agent",name:"astra",via:"mcp",extra:1}]) {
    const denied=bind({...ctx,jobActor:()=>legacy});
    assert.equal(await denied.post("job",args),null);
    await assert.rejects(denied.char_job(args),refused);
  }
  await ctx.localJobs.shutdown();
});

test("v1 job records with the old actor names stay readable to the matching harness actor",async t=>{
  const ctx=host(t);
  const owner=openJobs(ctx);
  const {id:userJob,completion}=owner.start({id:"hero",...args.params},"user");
  await completion;
  owner.close();
  ctx.localJobs=await startLocalJobs(ctx);
  assert.equal((await bind({...ctx,jobActor:()=>PAGE}).post("job-status",{id:userJob})).actor,"user");
  assert.equal(await bind({...ctx,jobActor:()=>JEN}).post("job-status",{id:userJob}),null);
});
