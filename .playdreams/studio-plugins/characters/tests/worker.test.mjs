import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recoverWorkers, windowsRunner } from "../harness-patch/windows-runner.mjs";

test("worker rejects unknown scripts and malformed inputs before launch",async()=>{
  const run = windowsRunner("relative");
  const jpeg = Buffer.alloc(1), params = Buffer.alloc(524291);
  await assert.rejects(run("export_fbx",{glb:jpeg}),/Invalid FBX/);
  await assert.rejects(run("lantern",{jpeg,params}),/Invalid bake/);
  for (const request of [{jpeg,params:params.subarray(1)},{jpeg:Buffer.alloc(0),params},
    {jpeg:Buffer.alloc(16777217),params},{jpeg:"file",params}])
    await assert.rejects(run("bake_tint",request),/Invalid bake/);
  await assert.rejects(run("bake_tint",{jpeg,params}),/Windows Blender required/);
  await assert.rejects(run("bake_tint",{jpeg,params,signal:AbortSignal.abort()}),{name:"AbortError"});
});

function workspace(t) {
  const jobs=makeTempDir("worker-recovery-");
  t.after(()=>rmSync(jobs,{recursive:true,force:true,maxRetries:3}));
  return jobs;
}

test("Windows stage scan accepts inclusive limits and rejects overflow and junctions",
  {skip:process.platform!=="win32"},t=>{
  const root=workspace(t), outside=workspace(t);
  const nested=(name,depth)=>join(root,name,...Array(depth).fill("d"));
  // Eight directories, 248 files and exactly 64 MiB split across two levels.
  for (const name of ["exact","bytes","entries","depth"]) {
    const leaf=nested(name,name==="depth"?9:8);
    mkdirSync(leaf,{recursive:true});
    if (name==="depth") continue;
    writeFileSync(join(root,name,"input"),"x");
    const output=join(leaf,"output");
    writeFileSync(output,"");
    truncateSync(output,(64<<20)-(name==="bytes"?0:1));
    const count=name==="entries"?247:246;
    for (let i=0;i<count;i++) writeFileSync(join(leaf,String(i)),"");
  }
  writeFileSync(join(outside,"marker"),"keep");
  mkdirSync(nested("child",1),{recursive:true});
  symlinkSync(outside,join(nested("child",1),"redirect"),"junction");
  symlinkSync(outside,join(root,"redirect"),"junction");

  // Invoke the shipped scanner without creating an AppContainer or starting Blender.
  const {SystemRoot,SystemDrive}=process.env;
  const result=execFileSync(join(SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile","-NonInteractive","-Command",`
      $ErrorActionPreference='Stop'
      Add-Type -Path $env:SOURCE
      $scan=[TintWorker].GetMethod('CheckStage',[Reflection.BindingFlags]'Static,NonPublic')
      foreach ($name in 'exact','bytes','entries','depth','child','redirect') {
        try { $scan.Invoke($null,@([IO.Path]::Combine($env:STAGE,$name))); 'ok' }
        catch { $_.Exception.GetBaseException().Message }
      }`],
    {windowsHide:true,encoding:"utf8",timeout:15000,env:{SystemRoot,SystemDrive,windir:SystemRoot,
      TEMP:root,TMP:root,STAGE:root,SOURCE:join(import.meta.dirname,"../harness-patch/TintWorker.cs")}});
  assert.deepEqual(result.trim().split(/\r?\n/),["ok","Worker byte limit exceeded",
    "Worker entry limit exceeded","Unsafe worker directory","Unsafe worker entry","Unsafe worker directory"]);
  assert.equal(readFileSync(join(outside,"marker"),"utf8"),"keep");
});

test("scratch recovery refuses unknown entries and preserves unrelated data",async t=>{
  const jobs=workspace(t);
  const scratch=await recoverWorkers(jobs);
  const file=join(scratch,"other");
  writeFileSync(file,"keep");
  await assert.rejects(recoverWorkers(jobs),/Unexpected worker entry/);
  assert.equal(readFileSync(file,"utf8"),"keep");
  await assert.rejects(recoverWorkers("relative"),/Absolute jobs/);
});

test("scratch recovery refuses redirected roots and worker directories",async t=>{
  for (const nested of [false,true]) {
    const jobs=workspace(t), outside=workspace(t);
    const path=nested ? join(await recoverWorkers(jobs),"a".repeat(32)) : join(jobs,"tint-work");
    symlinkSync(outside,path,"junction");
    writeFileSync(join(outside,"ready"),"keep");
    await assert.rejects(recoverWorkers(jobs),/Unsafe worker directory/);
    assert.equal(readFileSync(join(outside,"ready"),"utf8"),"keep");
  }
});

test("a blocked scratch path fails before launch and can be retried",async t=>{
  const jobs=workspace(t), scratch=join(jobs,"tint-work");
  writeFileSync(scratch,"keep");
  await assert.rejects(recoverWorkers(jobs),{code:"EEXIST"});
  assert.equal(readFileSync(scratch,"utf8"),"keep");
  rmSync(scratch);
  assert.equal(await recoverWorkers(jobs),scratch);
});
