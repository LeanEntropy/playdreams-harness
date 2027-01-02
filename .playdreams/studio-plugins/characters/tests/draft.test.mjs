import { inspectPublish } from "../server/inspect-publish.mjs";
import { tintSnapshot } from "../server/manifest.mjs";
import { spawnSync } from "node:child_process";
import { linkSync, lstatSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { planPublish, publishTint, stagingName } from "../server/publish.mjs";
import { openJobs } from "../server/jobs.mjs";
import { bakeTint } from "../server/bake.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { escapesDir } from "../../../scripts/lib/win-cmd.mjs";
import { setup, registration, publishHost, publishFixture } from "./publish-fixture.mjs";
import { mask } from "./builders.mjs";
import { layoutHash } from "../server/regions.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { actions, publishAction, register, startLocalJobs } from "../plugin.mjs";
// Harness actors (Task 6): the host resolves them; the plugin no longer names "user"|"jen"|"astra".
const ASTRA={type:"agent",name:"astra",via:"mcp"}, JEN={type:"agent",name:"jen",via:"mcp"};
const PAGE={type:"human",name:"studio-ui",via:"studio-ui"};

test("HTTP and MCP share immutable revisions, CAS and compatible reload",async t=>{
  const {mount,req,args,read,dir,update}=setup(t);
  const {draft,char_draft}=mount();
  assert.deepEqual(await read(),{previous:""});
  const {outfitRev:previous}=await draft(req,new URLSearchParams());
  const file=join(dir,previous+".json"), bytes=readFileSync(file);
  assert.equal(hash("sha256",bytes),previous);
  assert.deepEqual(await read(),{previous,tints:{jumper:"#56c4d5"}});
  const saves=await Promise.allSettled(["#98bf73","#e27696"].map(jumper=>char_draft(args({previous,jumper}))));
  assert.equal(saves.filter(s=>s.status==="fulfilled").length,1);
  assert.deepEqual(readFileSync(file),bytes);
  const next=(await read()).previous;
  assert.notEqual(next,previous);
  update(2);
  assert.deepEqual(await read(),{previous:next,stale:true});
  await assert.rejects(char_draft(args({previous:next})));
});

test("selected mask invalidates drafts, fails closed and permits exact rollback",async t=>{
  const {root,read,mount,args}=setup(t);
  const {char_draft}=mount();
  const {outfitRev:previous}=await char_draft(args());
  const {model,uvHash}=args().payload;
  const folder=join(root,"hero","masks",uvHash), active=join(folder,"active.json");
  const rows=Buffer.alloc(2049*2048);
  rows[2]=255;
  const bytes=mask(rows,2048), sha256=hash("sha256",bytes);
  writeFileSync(active,JSON.stringify({model,uvHash,sha256,region:"jumper",texels:1,shared:0}));
  assert.equal(await read(),undefined);
  const png=join(folder,sha256+".png");
  writeFileSync(png,readFileSync(join(folder,"regions.png")));
  assert.equal(await read(),undefined);
  writeFileSync(png,bytes);
  assert.deepEqual(await read(),{previous,stale:true});
  await assert.rejects(char_draft(args({previous})));
  writeFileSync(active,"{}");
  assert.equal(await read(),undefined);
  rmSync(active);
  assert.deepEqual(await read(),{previous,tints:{jumper:"#56c4d5"}});
});

test("missing auth, wrong origin, stale generation, shutdown and stale inputs refuse writes",async t=>{
  const {mount,req,args,dir}=setup(t);
  const {draft,char_draft}=mount(), query=new URLSearchParams();
  for (const change of [{token:false},{origin:"foreign"}]) await assert.rejects(draft({...req,...change},query));
  for (const headers of [{},{"x-pd-generation":"old"}]) assert.equal(await draft({...req,headers},query),null);
  let checks=0;
  await assert.rejects(mount(()=>++checks===1).char_draft(args()));
  assert.equal(checks,2);
  for (const patch of [{rev:"other"},{model:"0".repeat(64)},{mask:"0".repeat(64)},
    {uvHash:"0".repeat(64)},{jumper:"red"},{approved:true}]) await assert.rejects(char_draft(args(patch)));
  assert(!existsSync(dir));
});

test("junctions and corrupted outfit files cannot redirect or replace drafts",async t=>{
  const {mount,args,dir,root,read}=setup(t);
  const {char_draft}=mount();
  symlinkSync(root,dir,"junction");
  await assert.rejects(char_draft(args()));
  assert(!existsSync(join(root,"draft.json")));
  rmSync(dir);
  const {outfitRev:previous}=await char_draft(args());
  writeFileSync(join(dir,previous+".json"),"{}");
  await assert.rejects(char_draft(args({previous})));
  assert.equal(await read(),undefined);
});

test("bake verifies all pins before dispatch and rejects incorrect worker pixels",async t=>{
  const {mount,args,root}=setup(t,true);
  const {outfitRev}=await mount().char_draft(args());
  const {rev,model,mask,uvHash}=args().payload;
  const pins={id:"hero",rev,model,mask,uvHash,outfitRev};
  const result=Buffer.alloc(2*2048*2048*4,255);
  let calls=0;
  const ctx={paths:{characters:root},blenderRun(name,{jpeg,params}){
    calls++;
    assert.equal(name,"bake_tint");
    assert.equal(jpeg.length,12);
    assert.equal(params.subarray(0,4).toString("hex"),"56c4d501");
    return result;
  }};
  for (const field of ["model","uvHash","mask","outfitRev"])
    await assert.rejects(bakeTint(ctx,{...pins,[field]:"0".repeat(64)}),/Stale/);
  assert.equal(calls,0);
  await assert.rejects(bakeTint(ctx,pins),/Tint mismatch/);
  result.set([86,196,213],result.length/2);
  const {glb,sha256}=await bakeTint(ctx,pins);
  assert.equal(sha256,hash("sha256",glb));
  assert.equal(layoutHash(glb),uvHash);
  const end=20+glb.readUInt32LE(12), doc=JSON.parse(glb.subarray(20,end));
  assert.equal(doc.images[0].mimeType,"image/png");
  assert.equal(glb.subarray(end+8+doc.bufferViews[2].byteOffset).toString("hex"),"01020304");
  assert.equal((await bakeTint(ctx,pins)).sha256,sha256);
});

for (const change of ["model","mask","outfit","generation"]) test("registration rejects a changed "+change,async t=>{
  const {pins,ctx,drafts,source,update,mount,args}=await registration(t);
  const glb=readFileSync(source);
  const jobs=openJobs(ctx,async()=>{
    if (change==="model") writeFileSync(source,"changed");
    if (change==="mask") update(2);
    if (change==="outfit") await mount().char_draft(args({previous:pins.outfitRev,jumper:"#e27696"}));
    if (change==="generation") ctx.generation="new";
    return {glb,sha256:pins.model};
  });
  try {
    const {record}=await jobs.start(pins).completion;
    assert.equal(record.reason,change==="generation"?"generation":"stale");
    assert(!existsSync(drafts));
  } finally { jobs.close(); }
});

for (const after of [false,true]) test("exit immediately "+(after?"after":"before")+" draft rename",async t=>{
  const {pins,ctx,drafts,source,update}=await registration(t);
  // Instrument only the child process at the real filesystem commit boundary.
  const program=`
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    import {openJobs} from "${new URL("../server/jobs.mjs",import.meta.url)}";
    const rename=fs.renameSync;
    fs.renameSync=(a,b)=>{
      if (b.endsWith(".json")) return rename(a,b);
      if (${after}) rename(a,b);
      process.exit(73);
    };
    syncBuiltinESMExports();
    const pins=${JSON.stringify(pins)};
    const jobs=openJobs({...${JSON.stringify(ctx)},sqlite:await import("node:sqlite"),isCurrent:()=>true},
      ()=>({glb:fs.readFileSync(${JSON.stringify(source)}),sha256:pins.model}));
    await jobs.start(pins).completion;
  `;
  const child=spawnSync(process.execPath,["--input-type=module","-e",program],{
    timeout:15000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot}});
  assert.equal(child.status,73,child.stderr.toString());
  const file=readdirSync(ctx.paths.jobs).find(name=>name.endsWith(".json"));
  const job=JSON.parse(readFileSync(join(ctx.paths.jobs,file)));
  assert.equal(job.state,"registering");
  assert.deepEqual(readdirSync(drafts),[after?job.revision:"."+job.id]);
  update(2); // A later edit must neither erase a commit nor promote staging.
  if (after) {
    const path=join(drafts,job.revision,"model.glb");
    writeFileSync(path,"damaged");
    assert.throws(()=>openJobs(ctx),/Invalid draft/);
    writeFileSync(path,readFileSync(source));
  }
  for (let i=0;i<2;i++) {
    const jobs=openJobs(ctx);
    try {
      const record=jobs.status(job.id);
      assert.equal(record.state,after?"done":"failed");
      assert.equal(record.revision,after?job.revision:undefined);
      assert.deepEqual(readdirSync(drafts),after?[job.revision]:[]);
    } finally { jobs.close(); }
  }
});

test("generation loss at final rename leaves no committed revision",async t=>{
  const {pins,ctx,drafts,source}=await registration(t);
  ctx.isCurrent=()=>!existsSync(drafts);
  const jobs=openJobs(ctx,()=>({glb:readFileSync(source),sha256:pins.model}));
  const {id,completion}=jobs.start(pins);
  try {
    await assert.rejects(completion,/Registration unavailable/);
    assert.deepEqual(readdirSync(drafts),["."+id]);
    assert.throws(()=>jobs.start(pins),/unavailable/);
  } finally { jobs.close(); }
  const next=openJobs({...ctx,generation:"next",isCurrent:()=>true});
  try {
    assert.equal(next.status(id).reason,"interrupted");
    assert.deepEqual(readdirSync(drafts),[]);
  } finally { next.close(); }
});

test("worker diagnostic stays out of job status and persisted records",async t=>{
  const {ctx,pins:{id,...params}}=await registration(t);
  const marker="synthetic-private-diagnostic";
  let calls=0;
  Object.assign(ctx,{recoverWorkers:async()=>{},canWrite:()=>true,jobActor:()=>JEN,
    trustedTint:()=>true,blenderRun(){calls++; throw Error(marker);}});
  ctx.localJobs=await startLocalJobs(ctx);
  try {
    const tools={};
    register({...ctx,mcp:{bind(name,fn){tools[name]=fn;}}});
    const job=await tools.char_job({id,action:"bake_tint",params});
    let record;
    for(let i=0;i<200;i++) {
      record=await tools.char_job_status({id:job.id});
      if (record.state!=="running") break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(calls,1);
    assert.equal(record.reason,"bake");
    const stored=readFileSync(join(ctx.paths.jobs,job.id+".json"),"utf8");
    assert.deepEqual(JSON.parse(stored),record);
    assert(!stored.includes(marker));
  } finally { ctx.localJobs.close(); }
});

test("review reopens pinned bytes and lineage across edits, lost acknowledgement and restart",async t=>{
  const {pins,ctx,source,drafts,mount,args,dir}=await registration(t);
  const glb=readFileSync(source), records=new Map();
  const owner=openJobs(ctx,()=>({glb,sha256:pins.model}));
  const {record}=await owner.start(pins,ASTRA).completion;
  owner.close();
  const {id,revision}=record;
  await mount().char_draft(args({previous:pins.outfitRev,jumper:"#98bf73"}));
  let appends=0, actor=JEN, trusted=true, appendedBy;
  ctx.paths.projectRoot=ctx.paths.characters;
  Object.assign(ctx,{recoverWorkers:async()=>{},canWrite:()=>true,jobActor:()=>actor,
    trustedTint:()=>trusted,blenderRun(){assert.fail("unexpected rebake");},
    registry:{records:()=>records,append(event,by){
      appendedBy=by;
      records.set(event.artId,event);
      appends++;
      throw Error("private lost acknowledgement");
    }}});
  async function reopen() {
    ctx.localJobs=await startLocalJobs(ctx);
    const api={},bind=(key,fn)=>{api[key]=fn;};
    register({...ctx,mcp:{bind}});
    register({...ctx,routes:{get(){},post:bind},auth:{checkRequest:()=>({ok:true})},readJson:r=>r.body});
    api.post=(route,body={id})=>api[route]({method:"POST",headers:{"x-pd-generation":"test"},body},new URLSearchParams());
    return api;
  }
  let api=await reopen();
  try {
    assert.equal(await api.post("job-model"),null);
    assert.equal(await api.post("job-review"),null);
    actor=ASTRA;
    trusted=false;
    assert.equal(await api.post("job-model"),null);
    trusted=true;
    assert.equal(await api.post("job-review",{id,revision}),null);
    assert.equal(appends,0);
    await assert.rejects(api.char_job_review({id}),{message:"Character job unavailable"});
    assert.equal(appends,1);
    // The registry append gets the requesting harness actor from the host, not from the job input.
    assert.deepEqual(appendedBy,ASTRA);
    await ctx.localJobs.shutdown();
    api=await reopen();
    const review=await api.char_job_review({id});
    assert.deepEqual(await api.post("job-review"),review);
    assert.deepEqual(await api.post("job-model"),glb);
    assert.equal((await api.post("job-preview")).profiles.length,3);
    assert.equal(review.lineage.inputs.outfitRev,pins.outfitRev);
    assert.equal(review.lineage.tints.jumper,"#56c4d5");
    assert.equal(review.lineage.outputs.glb,"sha256:"+record.outputHash);
    const event=records.get(review.artId);
    assert.equal(event.file.path,"hero/revs/.drafts/"+revision+"/model.glb");
    assert.equal(event.cost.actualUsd,0);
    assert.deepEqual(event.generator.params,review.lineage);
    assert(!JSON.stringify(review).includes(ctx.paths.characters));
    for (const path of [join(dir,pins.outfitRev+".json"),join(drafts,revision,"model.glb"),join(drafts,revision,"rev.json")]) {
      const bytes=readFileSync(path);
      writeFileSync(path,Buffer.concat([bytes,Buffer.from(" ")]));
      assert.equal(await api.post("job-review"),null);
      assert.equal(await api.post("job-model"),null);
      writeFileSync(path,bytes);
    }
    event.file.sha256="0".repeat(64);
    assert.equal(await api.post("job-review"),null);
    assert.equal(appends,1);
  } finally {ctx.localJobs.close();}
});

test("publish requires the exact reviewed snapshot and publishes only the frozen plan under a host approval id",async t=>{
  const {pins,ctx,source,root,drafts}=await registration(t);
  const glb=readFileSync(source), records=new Map();
  const owner=openJobs(ctx,()=>({glb,sha256:pins.model}));
  const {record}=await owner.start(pins,ASTRA).completion;
  owner.close();
  const target=join(root,"export"), other=join(root,"other");
  mkdirSync(target);
  mkdirSync(other);
  ctx.paths.projectRoot=root;
  ctx.paths.exportRoots={"web-three":target};
  let actor=ASTRA;
  // The host fence (ctx.contain): the project root stands in for the game dir.
  Object.assign(ctx,{config:{engine:"web"},contain:p=>!escapesDir(relative(root,p)),recoverWorkers:async()=>{},canWrite:()=>true,jobActor:()=>actor,
    trustedTint:()=>true,blenderRun(){},registry:{records:()=>records,append:e=>records.set(e.artId,e)}});
  ctx.localJobs=await startLocalJobs(ctx);
  try {
    const input={job:record.id,revision:record.revision}, id="apr_"+"1".repeat(24);
    const req={headers:{"x-pd-page-key":"synthetic"}};
    const plan=(fields={},host=ctx)=>planPublish(host,req,{...input,...fields});
    const refused={message:"Character publish unavailable"};
    assert.throws(()=>plan(),refused);
    ctx.config.enablePublish=true;
    assert.throws(()=>plan({profile:"unity"}),refused);
    assert.throws(()=>plan({revision:"r1-"+"0".repeat(64)}),refused);
    assert.throws(()=>plan({actor:"user"}),refused);
    // An approval never travels as a request field: the host keeps it.
    assert.throws(()=>plan({decision:"apr_"+"f".repeat(24)}),refused);
    const frozen=plan();
    assert.equal(frozen.outputSha256,"sha256:"+record.outputHash);
    assert.equal(frozen.outfitRev,pins.outfitRev);
    assert.equal(frozen.prevManifestHash,null);
    assert.equal(frozen.destination,"export");
    assert.equal(frozen.extrasSha256,null);
    assert(!JSON.stringify(frozen).includes("synthetic"));
    for (const approval of [undefined,null,"","apr_"+"F".repeat(24),"apr_"+"1".repeat(23)])
      await assert.rejects(publishTint(ctx,frozen,approval,req),refused);
    await assert.rejects(publishTint(ctx,{...frozen,action:"char_other"},id,req),refused);
    await assert.rejects(publishTint(ctx,{...frozen,outfitRev:"0".repeat(64)},id,req),{code:"PLAN_CHANGED",status:409});
    actor=JEN;
    await assert.rejects(publishTint(ctx,frozen,id,req),refused);
    actor=ASTRA;
    ctx.paths.exportRoots["web-three"]=other;
    await assert.rejects(publishTint(ctx,frozen,id,req),{code:"PLAN_CHANGED"});
    ctx.paths.exportRoots["web-three"]=target;
    const model=join(drafts,record.revision,"model.glb");
    writeFileSync(model,"substitution");
    await assert.rejects(publishTint(ctx,frozen,id,req),refused);
    writeFileSync(model,glb);
    const manifest=join(target,"manifest.json");
    writeFileSync(manifest,"{}");
    await assert.rejects(publishTint(ctx,frozen,id,req),{code:"MANIFEST_MOVED",status:409});
    rmSync(manifest);
    assert.deepEqual(readdirSync(target),[]);
    const result=await publishTint(ctx,frozen,id,req);
    assert.equal(result.status,"published");
    const binding=JSON.parse(readFileSync(manifest)).characters.hero;
    assert.equal(binding.approval,id);
    assert.equal(binding.files.default.sha256,record.outputHash);
    assert.deepEqual(readFileSync(join(target,binding.files.default.path)),glb);
    // The plan named "no manifest": once one exists the same plan never publishes again.
    const bytes=readFileSync(manifest);
    await assert.rejects(publishTint(ctx,frozen,"apr_"+"2".repeat(24),req),{code:"MANIFEST_MOVED"});
    assert.deepEqual(readFileSync(manifest),bytes);
    assert.equal(tintSnapshot({args:{character:"hero",revision:frozen.rev,outfitRev:frozen.outfitRev,
      output:frozen.outputSha256,format:frozen.format,expectedManifest:null},glb,decision:id}).manifest.characters.hero.approval,id);
  } finally { ctx.localJobs.close(); }
});

test("configured engine and explicit profile publish to separate approved roots",async t=>{
  const {ctx,root,input,source,manifest}=await publishFixture(t);
  try {
    ctx.config.engine="godot";
    const roots=ctx.paths.exportRoots;
    roots.godot4=join(root,"Game","characters");
    roots.unity=join(root,"Game","Assets","Characters");
    for (const path of [roots.godot4,roots.unity]) mkdirSync(path,{recursive:true});
    for (const [profile,fields,n] of [["godot4",{},1],["unity",{profile:"unity"},2]]) {
      const decision="apr_"+String(n).repeat(24);
      const result=await publishTint(ctx,planPublish(ctx,{},{...input,...fields}),decision);
      assert.equal(result.status,"published");
      const bytes=readFileSync(join(roots[profile],"manifest.json"));
      const {characters,prevHash}=JSON.parse(bytes);
      assert.equal(prevHash,null);
      assert.equal(characters.hero.approval,decision);
      assert.deepEqual(readFileSync(join(roots[profile],characters.hero.files.default.path)),readFileSync(source));
    }
    assert.equal(existsSync(manifest),false);
  } finally { ctx.localJobs.close(); }
});

test("publish survives interruption, refuses conflicting files and rolls back by revision",async t=>{
  const {pins,ctx,root,source}=await registration(t);
  const target=join(root,"export"), manifest=join(target,"manifest.json");
  mkdirSync(target);
  Object.assign(ctx.paths,{projectRoot:root,exportRoots:{"web-three":target}});
  const original=readFileSync(source), changed=Buffer.from(original);
  changed[changed.length-1]^=1;
  let glb=original;
  const owner=openJobs(ctx,()=>({glb,sha256:hash("sha256",glb)}));
  const create=async()=>{
    const {record}=await owner.start(pins,ASTRA).completion;
    return {job:record.id,revision:record.revision};
  };
  const first=await create();
  glb=changed;
  const second=await create();
  owner.close();
  const host=JSON.stringify(ctx);
  const request=(job,n)=>({...job,decision:"apr_"+String(n).padStart(24,"0")});
  const run=async(job,n)=>publishTint(ctx,planPublish(ctx,{},job),request(job,n).decision);
  const read=()=>JSON.parse(readFileSync(manifest));
  await publishHost(ctx);
  try {
    const outside=join(root,"outside");
    mkdirSync(outside);
    const folder=join(target,"hero");
    symlinkSync(outside,folder,"junction");
    assert.deepEqual((await inspectPublish(target)).conflicts,["hero"]);
    await assert.rejects(run(first,1));
    assert.deepEqual(readdirSync(outside),[]);
    rmSync(folder);
    const results=await Promise.allSettled([run(first,2),run(second,3)]);
    assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected"]);
    const prior=readFileSync(manifest);
    assert.equal(results[0].value.manifestHash,hash("sha256",prior));
    const oldPath=join(target,read().characters.hero.files.default.path);
    assert.deepEqual(readFileSync(oldPath),original);
    // The host revokes the checkout at the last check, with the new manifest staged beside the old.
    for (const invalid of [false,1,Promise.resolve(true)]) {
      let revoked=false;
      ctx.isCurrent=()=>{
        if (!readdirSync(target).some(name=>stagingName.test(name))) return true;
        revoked=true;
        return invalid;
      };
      await assert.rejects(run(first,4));
      assert(revoked);
      assert.deepEqual(readFileSync(manifest),prior);
      assert.deepEqual(readdirSync(target).sort(),["hero","manifest.json"]);
    }
    ctx.isCurrent=()=>true;
    ctx.localJobs.close();

    const newPath=join(folder,"hero."+hash("sha256",changed)+".glb");
    function interrupt(stage,n) {
      const program=`
      import fs from "node:fs";
      import {syncBuiltinESMExports} from "node:module";
      import {startLocalJobs} from "${new URL("../plugin.mjs",import.meta.url)}";
      import {planPublish,publishTint} from "${new URL("../server/publish.mjs",import.meta.url)}";
      ${publishHost}
      const ctx=${host};
      await publishHost(ctx);
      const link=fs.linkSync;
      fs.linkSync=(a,b)=>{
        link(a,b);
        if ("${stage}"==="linked" && b===${JSON.stringify(newPath)}) process.kill(process.pid,"SIGKILL");
      };
      const rename=fs.renameSync;
      fs.renameSync=(a,b)=>{
        if ("${stage}"==="rename" && b===${JSON.stringify(manifest)}) process.kill(process.pid,"SIGKILL");
        return rename(a,b);
      };
      syncBuiltinESMExports();
      await publishTint(ctx,planPublish(ctx,{},${JSON.stringify(second)}),${JSON.stringify(request(second,n).decision)});
      `;
      const child=spawnSync(process.execPath,["--input-type=module","-e",program],{
        timeout:15000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot}});
      assert(!child.error && (child.signal==="SIGKILL" || child.status===1),child.stderr.toString());
      assert.deepEqual(readFileSync(manifest),prior);
      assert.deepEqual(readFileSync(newPath),changed);
    }
    interrupt("linked",9);
    const linked=await inspectPublish(target);
    assert.deepEqual(linked.conflicts,[]);
    assert.equal(linked.temporary.length,1);
    assert.equal(linked.models.find(m=>m.approval===null).staging,linked.temporary[0]);
    assert.equal(linked.models.find(m=>m.approval).approval,request(first,2).decision);
    assert.equal(lstatSync(newPath).nlink,2);
    const tmp=join(folder,readdirSync(folder).find(name=>name.endsWith(".tmp")));
    const decoy=join(folder,".publish-00000000-0000-4000-8000-000000000000.tmp");
    writeFileSync(decoy,changed);
    await publishHost(ctx);
    const other=join(folder,".publish-unrelated.tmp");
    linkSync(newPath,other);
    assert.deepEqual((await inspectPublish(target)).conflicts,["hero/hero."+hash("sha256",changed)+".glb"]);
    await assert.rejects(run(second,10));
    assert.equal(lstatSync(tmp).nlink,3);
    unlinkSync(other);
    renameSync(tmp,other);
    await assert.rejects(run(second,11));
    assert.equal(lstatSync(other).nlink,2);
    renameSync(other,tmp);
    writeFileSync(newPath,original);
    await assert.rejects(run(second,12));
    assert.equal(lstatSync(tmp).nlink,2);
    writeFileSync(newPath,changed);
    ctx.localJobs.close();
    interrupt("rename",4);
    const staged=await inspectPublish(target);
    assert.equal(staged.temporary.length,2);
    assert.equal(staged.models.find(m=>m.approval===null).staging,null);
    assert.deepEqual(staged.missing,[]);
    assert.deepEqual(staged.conflicts,[]);
    assert.equal(existsSync(tmp),false);
    assert.equal(lstatSync(newPath).nlink,1);
    assert.deepEqual(readFileSync(decoy),changed);
    assert(readdirSync(target).some(name=>name.endsWith(".tmp")));
    await publishHost(ctx);
    writeFileSync(newPath,"changed");
    assert.equal((await inspectPublish(target)).conflicts.length,1);
    await assert.rejects(run(second,5));
    assert.equal(readFileSync(newPath,"utf8"),"changed");
    assert.deepEqual(readFileSync(manifest),prior);
    writeFileSync(newPath,changed);
    const next=await run(second,6);
    assert.equal(read().characters.hero.rev,second.revision);
    assert.equal(read().prevHash,"sha256:"+hash("sha256",prior));
    await run(first,7);
    assert.equal(read().prevHash,"sha256:"+next.manifestHash);
    assert.equal(read().characters.hero.rev,first.revision);
    assert.equal(read().characters.hero.approval,request(first,7).decision);
    assert.deepEqual(readFileSync(oldPath),original);
    assert.deepEqual(readFileSync(newPath),changed);
    // Simulate a competing manifest replacement after staging, before rename.
    const before=readdirSync(target);
    ctx.isCurrent=()=>{
      if (readdirSync(target).some(name=>!before.includes(name))) writeFileSync(manifest,prior);
      return true;
    };
    await assert.rejects(run(second,8));
    assert.deepEqual(readFileSync(manifest),prior);
    assert.deepEqual(readdirSync(target),before);
  } finally { ctx.localJobs.close(); }
});

test("POST publish binds only with the host's approvePublish and publishes only the plan it approved",async t=>{
  let server, jobs;
  t.after(()=>{ server?.close(); jobs?.close(); });
  const {ctx,input,manifest}=await publishFixture(t);
  jobs=ctx.localJobs;
  let actor=ASTRA, drop=false, answer=()=>({status:"needs_confirmation",requestId:"apr_"+"9".repeat(24)});
  const asked=[];
  const approvePublish=async(req,plan)=>{ asked.push(plan); return answer(plan,req); };
  function mount(host) {
    const api={}, bind=(name,fn)=>{api[name]=fn;};
    register({...host,mcp:{bind},canWrite:()=>true,jobActor:()=>actor});
    register({...host,routes:{get(){},post:bind},auth:{checkRequest:req=>({ok:req.headers.authorization==="fixture"})},
      canWrite:req=>req.headers.checkout==="mounted",jobActor:()=>actor,
      async readJson(req,limit) {
        let body="";
        for await (const chunk of req) {
          body+=chunk;
          if (Buffer.byteLength(body)>limit) throw Error();
        }
        return JSON.parse(body);
      }});
    return api;
  }
  assert(publishAction.destructive && !actions.includes(publishAction));
  for (const change of [{},{approvePublish:"yes"},{approvePublish,localJobs:null}]) {
    const disabled=mount({...ctx,...change});
    assert.equal(disabled.publish,undefined);
    assert.equal(disabled.char_publish,undefined);
  }
  const {publish,char_publish}=mount({...ctx,approvePublish});
  // The host registers char_publish itself; the package binds no MCP publish.
  assert.equal(char_publish,undefined);
  server=createServer(async (req,res)=>{
    const result=await publish(req,new URL(req.url,"http://localhost").searchParams);
    if (!result) return res.writeHead(403).end();
    if (drop) return res.destroy();
    res.end(JSON.stringify(result));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const post=(body,headers={},query="")=>fetch("http://127.0.0.1:"+server.address().port+"/publish"+query,{
    method:"POST",headers:{authorization:"fixture",checkout:"mounted","x-pd-generation":"test",...headers},
    body:JSON.stringify(body)
  });
  for (const headers of [{authorization:""},{checkout:"other"},{"x-pd-generation":"old"}])
    assert.equal((await post(input,headers)).status,403);
  assert.equal((await post(input,{},"?actor=user")).status,403);
  assert.equal((await post({...input,actor:"user"})).status,403);
  assert.equal((await post({...input,decision:"apr_"+"1".repeat(24)})).status,403);
  assert.equal(asked.length,0);
  const card=await (await post(input)).json();
  assert.deepEqual([card.status,card.code],[428,"NEEDS_CONFIRMATION"]);
  assert.equal(asked[0].prevManifestHash,null);
  answer=()=>({status:"refused",code:"APPROVAL_REJECTED"});
  assert.deepEqual((await (await post(input)).json()).code,"APPROVAL_REJECTED");
  // An approval for some other plan never publishes this one.
  answer=plan=>({status:"approved",approval:"apr_"+"2".repeat(24),plan:{...plan,outfitRev:"0".repeat(64)}});
  assert.equal((await (await post(input)).json()).code,"PLAN_CHANGED");
  actor=JEN;
  answer=plan=>({status:"approved",approval:"apr_"+"3".repeat(24),plan});
  assert.equal((await post(input)).status,403);
  actor=ASTRA;
  assert(!existsSync(manifest));
  drop=true;
  await assert.rejects(post(input),TypeError);
  drop=false;
  const bytes=readFileSync(manifest);
  assert.equal(JSON.parse(bytes).characters.hero.approval,"apr_"+"3".repeat(24));
  // A manifest that moves between the approval and the commit is refused.
  answer=plan=>{ writeFileSync(manifest,bytes.toString()+" "); return {status:"approved",approval:"apr_"+"4".repeat(24),plan}; };
  assert.equal((await (await post(input)).json()).code,"MANIFEST_MOVED");
  writeFileSync(manifest,bytes);
  answer=plan=>({status:"approved",approval:"apr_"+"5".repeat(24),plan});
  const result=await (await post(input)).json();
  assert.deepEqual(result,{status:"published",revision:input.revision,manifestHash:hash("sha256",readFileSync(manifest))});
  assert.equal(JSON.parse(readFileSync(manifest)).characters.hero.approval,"apr_"+"5".repeat(24));
});

test("offline inventory distinguishes an absent manifest from broken bindings",async t=>{
  const {root}=await registration(t);
  const target=join(root,"export");
  mkdirSync(target);
  const path="fox/fox."+hash("sha256","fixture")+".glb";
  mkdirSync(join(target,"fox"));
  writeFileSync(join(target,path),"fixture");
  writeFileSync(join(target,".publish-unrelated.tmp"),"ignored");
  const report=await inspectPublish(target);
  assert.deepEqual(report,{manifest:false,models:[{path,approval:null,staging:null}],
    assets:[],temporary:[],missing:[],conflicts:[]});
  const manifest=join(target,"manifest.json");
  const entry={rev:"r1-"+"1".repeat(64),outfitRev:"2".repeat(64),approval:"apr_"+"3".repeat(24),
    files:{default:{path,sha256:hash("sha256","fixture"),decoders:[]}},clips:[]};
  const data={schemaVersion:1,prevHash:null,characters:{fox:entry},items:{}};
  writeFileSync(manifest,JSON.stringify(data));
  await assert.rejects(inspectPublish(target),/Noncanonical/);
  writeFileSync(manifest,JSON.stringify(data,null,2)+"\n");
  unlinkSync(join(target,path));
  assert.deepEqual((await inspectPublish(target)).missing,[path]);
  const cli=join(import.meta.dirname,"../server/inspect-publish.mjs");
  const result=spawnSync(process.execPath,[cli,target],{encoding:"utf8"});
  assert.equal(result.status,1,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),await inspectPublish(target));
});

test("browser bone edits require separate rig trust and chain drafts require a pinned selection",async t=>{
  const {pins,ctx}=await registration(t);
  const {outfitRev,...input}=pins;
  const body={...input,edit:{op:"chain",parent:"Head",prefix:"Strand",count:4,base:[0,1,0],
    selection:"sel-00000000-0000-4000-8000-000000000001",digest:"a".repeat(64)}};
  let trusted=false;
  Object.assign(ctx,{recoverWorkers:async()=>{},canWrite:()=>true,jobActor:()=>PAGE,
    trustedTint:()=>true,trustedRig:row=>trusted && row.model===input.model,
    blenderRun(){assert.fail("no valid selection on disk");}});
  ctx.localJobs=await startLocalJobs(ctx);
  try {
    let submit;
    register({...ctx,auth:{checkRequest:()=>({ok:true})},readJson:r=>r.body,
      routes:{get(){},post(name,fn){if(name==="job-rig") submit=fn;}}});
    const start=body=>submit({method:"POST",headers:{"x-pd-generation":"test"},body},new URLSearchParams());
    assert.equal(await start(body),null);
    for(const edit of [{op:"reparent",from:"Missing",parent:"Head"},{op:"rename",from:"Head",to:"Other"},
        {op:"add",parent:"Head",name:"Anchor",points:[[0,1,0],[0,2,0]]},{op:"remove",from:"Anchor"}]) {
      trusted=false;
      assert.equal(await start({...body,edit}),null);
      trusted=true;
      assert.equal(await start({...body,edit,model:"0".repeat(64)}),null);
      assert.equal(await start({...body,edit:{...edit,extra:true}}),null);
      const job=await start({...body,edit});
      assert.deepEqual(job.params,{model:input.model,edit});
      const status=()=>ctx.localJobs.dispatch(ctx,{},"job-status",{id:job.id});
      while(status().state==="running") await new Promise(resolve=>setTimeout(resolve,5));
      assert.equal(status().state,"failed");
    }
    assert.equal(await start({...body,edit:{...body.edit,digest:""}}),null);
    const job=await start(body);
    assert.equal(job.action,"edit_rig");
    assert.deepEqual(job.actor,PAGE);
    assert.deepEqual(job.params,{model:input.model,edit:body.edit});
  } finally { await ctx.localJobs.shutdown(); }
});

test("a saved tint must be an art-direction swatch or Original, else 409",async t=>{
  const {mount,req,args,read}=setup(t);
  const q=new URLSearchParams();
  const {draft,char_draft}=mount(()=>true,{swatches:[{name:"sea",hex:"#2f6fb0"}]});
  const refused=await draft({...req,body:args()},q);
  assert.equal(refused?.status,409);
  assert.equal(refused?.code,"SWATCH_NOT_IN_ART_DIRECTION");
  assert.equal(refused?.ok,false);
  await assert.rejects(char_draft(args()),/SWATCH_NOT_IN_ART_DIRECTION/);
  assert.deepEqual(await read(),{previous:""});
  const saved=await draft({...req,body:args({jumper:"#2f6fb0"})},q);
  assert.match(saved?.outfitRev ?? "",/^[0-9a-f]{64}$/);
  const original=await char_draft(args({previous:saved.outfitRev,jumper:"#ffffff"}));
  assert.match(original.outfitRev,/^[0-9a-f]{64}$/);
  const bare=mount(()=>true,{swatches:undefined});
  assert.equal((await bare.draft({...req,body:args({previous:original.outfitRev,jumper:"#2f6fb0"})},q))?.status,409);
});

test("GET settings returns art-direction swatches and the auto-parts palette",async()=>{
  const {DEFAULT_PARTS_PALETTE}=await import("../client/segment.js");
  let read;
  const swatches=[{name:"sea",hex:"#2f6fb0"}], autoPartsPalette=[{part:"top",hex:"#112233"}];
  const ctx={paths:{characters:import.meta.dirname},config:{engine:"web"},swatches,settings:{jobs:false,autoPartsPalette},
    auth:{checkRequest:()=>({ok:true})},routes:{get(name,fn){if(name==="settings") read=fn;}}};
  register(ctx);
  const data=read({});
  assert.deepEqual(data.swatches,swatches);
  assert.deepEqual(data.autoPartsPalette,autoPartsPalette);
  assert.equal("jobs" in data,false);
  register({...ctx,jobs:{enabled:false,reason:"needs-node-22.13",blender:true,extra:"x"}});
  assert.deepEqual(read({}).jobs,{enabled:false,reason:"needs-node-22.13",blender:true});
  register({...ctx,swatches:undefined,settings:undefined});
  assert.deepEqual(read({}).swatches,[]);
  assert.deepEqual(read({}).autoPartsPalette,DEFAULT_PARTS_PALETTE);
  assert.equal(DEFAULT_PARTS_PALETTE.length,14);
});

test("POST settings is generation-fenced, write-guarded and validated",async()=>{
  let post;
  const writes=[];
  register({paths:{characters:import.meta.dirname},generation:"live",canWrite:r=>r.live,readJson:r=>r.body,
    auth:{checkRequest:()=>({ok:true})},writeSettings:patch=>(writes.push(patch),{jobs:false,...patch}),
    routes:{get(){},post(name,fn){if(name==="settings") post=fn;}}});
  assert.equal(typeof post,"function");
  const body={autoPartsPalette:[{part:"top",hex:"#112233"}]};
  const req=(change={})=>({method:"POST",live:true,headers:{"x-pd-generation":"live"},body,...change});
  const q=new URLSearchParams();
  assert.equal(await post(req({headers:{}}),q),null);
  assert.equal(await post(req({headers:{"x-pd-generation":"old"}}),q),null);
  assert.equal(await post(req({live:false}),q),null);
  for (const bad of [{autoPartsPalette:[{part:"top",hex:"red"}]},{autoPartsPalette:[{part:"cape",hex:"#112233"}]},{jobs:"yes"},{jobs:true,...body},{}])
    assert.equal(await post(req({body:bad}),q),null);
  assert.equal(writes.length,0);
  assert.deepEqual(await post(req(),q),{ok:true,jobs:false,...body});
  assert.deepEqual(writes,[body]);
  assert.deepEqual(await post(req({body:{jobs:true}}),q),{ok:true,jobs:true});
  assert.deepEqual(writes.at(-1),{jobs:true});
});
