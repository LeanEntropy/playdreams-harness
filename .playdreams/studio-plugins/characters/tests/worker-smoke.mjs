import assert from "node:assert/strict";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { hash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { recoverWorkers, windowsRunner } from "../harness-patch/windows-runner.mjs";

// Opt-in only. Exercise the real launcher with a disposable probe instead of a bake.
const exe=process.argv[2];
assert(process.platform==="win32" && isAbsolute(exe) && existsSync(exe));
const jobs=makeTempDir("worker-test-");
const id=randomUUID().replaceAll("-","");
const root=join(await recoverWorkers(jobs),id), stage=join(root,"stage");
const {SystemRoot,USERPROFILE,LOCALAPPDATA,APPDATA,ProgramData,SystemDrive}=process.env;
const profile=join(LOCALAPPDATA,"Packages","PD.Tint."+id);
assert(!existsSync(profile));
mkdirSync(stage,{recursive:true});
for (const file of ["ready","parent-only.txt"]) writeFileSync(join(root,file),"");
copyFileSync(join(import.meta.dirname,"../blender/check_worker.py"),join(stage,"check_worker.py"));
writeFileSync(join(stage,"bake_tint.py"),`
import os, time, ctypes as c
from pathlib import Path
# Request a single reservation with commit larger than the job limit. Never touch pages.
alloc = c.WinDLL("kernel32", use_last_error=True).VirtualAlloc
alloc.restype = c.c_void_p
if alloc(None, c.c_size_t(3 << 30), 0x3000, 4):
    raise RuntimeError("Over-limit allocation succeeded")
Path("probe").write_text(str(os.getpid()) + " " + str(c.get_last_error()))
time.sleep(60)
`);
const shell=join(SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
const args=
  ["-NoProfile","-NonInteractive","-Command",
   "$ErrorActionPreference='Stop'; Add-Type -Path $env:SOURCE; [TintWorker]::Run($env:EXE,$env:STAGE)"];
const options={cwd:root,windowsHide:true,stdio:["ignore","ignore","inherit"],
    env:{SystemRoot,USERPROFILE,LOCALAPPDATA,APPDATA,ProgramData,SystemDrive,windir:SystemRoot,
      TEMP:root,TMP:root,EXE:exe,STAGE:stage,SOURCE:join(import.meta.dirname,"../harness-patch/TintWorker.cs")}};
const launcher=spawn(shell,args,options);
const closed=once(launcher,"close");
try {
  const probe=join(stage,"probe");
  for(let i=0;i<300 && !existsSync(probe) && launcher.exitCode===null;i++) await delay(100);
  const [pid,error]=readFileSync(probe,"utf8").split(" ").map(Number);
  console.log({pid,error});
  assert([8,1455,1816].includes(error));
  assert(existsSync(profile));
  await assert.rejects(recoverWorkers(jobs));
  assert(existsSync(profile) && existsSync(probe));
  assert.equal(launcher.exitCode,null);
  launcher.kill();
  await closed;
  for(let i=0;i<50;i++) {
    try { process.kill(pid,0); } catch { break; }
    await delay(100);
  }
  assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
  assert(existsSync(profile));
  await recoverWorkers(jobs);
  assert(!existsSync(profile) && !existsSync(root));
  const run=windowsRunner(join(jobs,"absent.exe"),jobs);
  await assert.rejects(run("bake_tint",{jpeg:Buffer.alloc(1),params:Buffer.alloc(524291)}));
  assert.deepEqual(readdirSync(join(jobs,"tint-work")),[]);
  console.log("Live lease, launcher death, profile recovery and missing executable passed");
  // Only the disposable worker terminates itself. Never select a process by name or PID.
  const sandbox=join(jobs,"probe-plugin");
  for (const folder of ["harness-patch","blender"]) mkdirSync(join(sandbox,folder),{recursive:true});
  for (const name of ["harness-patch/windows-runner.mjs","harness-patch/TintWorker.cs","blender/check_worker.py"])
    copyFileSync(join(import.meta.dirname,"..",name),join(sandbox,name));
  const script="import ctypes as c\nc.windll.kernel32.TerminateProcess(c.c_void_p(-1), 99)\n";
  writeFileSync(join(sandbox,"blender/bake_tint.py"),script);
  const sha256={};
  for (const name of ["blender/check_worker.py","blender/bake_tint.py"])
    sha256[name]=hash("sha256",readFileSync(join(sandbox,name)));
  writeFileSync(join(sandbox,"plugin.json"),JSON.stringify({sha256}));
  const loader=await import(pathToFileURL(join(sandbox,"harness-patch/windows-runner.mjs")));
  await assert.rejects(loader.windowsRunner(exe,jobs)("bake_tint",{jpeg:Buffer.alloc(1),params:Buffer.alloc(524291)}),
    {code:"BLENDER_EXIT",message:"Blender exited"});
  assert.deepEqual(readdirSync(join(jobs,"tint-work")),[]);
  console.log("Terminated Blender reported and cleaned up");
  const oversized='with (nested / "big").open("wb") as f: f.truncate(64 << 20)';
  for (const [limit,action,finish] of [
    ["byte",oversized,"time.sleep(60)"],
    ["entry",'for i in range(257): (nested / str(i)).touch()',"time.sleep(60)"],
    ["byte",oversized,"os._exit(0)"]
  ]) {
    mkdirSync(stage,{recursive:true});
    for (const file of ["ready","parent-only.txt"]) writeFileSync(join(root,file),"");
    copyFileSync(join(import.meta.dirname,"../blender/check_worker.py"),join(stage,"check_worker.py"));
    writeFileSync(join(stage,"bake_tint.py"),`
import os, time
from pathlib import Path
nested = Path("nested")
nested.mkdir()
${action}
${finish}
`);
    const result=spawnSync(shell,args,{...options,stdio:"pipe",encoding:"utf8",timeout:30000});
    assert.ifError(result.error);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,new RegExp("Worker\\s+"+limit+"\\s+limit\\s+exceeded"));
    assert(!existsSync(profile));
    await recoverWorkers(jobs);
    assert(!existsSync(root));
    console.log("Worker "+limit+" limit and cleanup passed with "+finish);
  }
} finally {
  if (!launcher.killed && launcher.exitCode===null) launcher.kill();
  await closed;
  await recoverWorkers(jobs);
  rmSync(jobs,{recursive:true,force:true,maxRetries:5});
}
