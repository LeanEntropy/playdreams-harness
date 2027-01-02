import { execFile } from "node:child_process";
import { hash, readJson } from "../server/node-compat.mjs";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, readFile, writeFile, rm, lstat } from "node:fs/promises";
import { join, isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
const manifest = readJson("plugin.json");
const here = fileURLToPath(new URL(".", import.meta.url));

let busy = false;
const launch = promisify(execFile);
function invoke(root,blender) {
  const {SystemRoot,USERPROFILE,LOCALAPPDATA,APPDATA,ProgramData} = process.env;
  return launch(join(SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile","-NonInteractive","-Command",
      "$ErrorActionPreference='Stop'; Add-Type -Path $env:SOURCE; "+
      (blender ? "try { [TintWorker]::Run($env:EXE,$env:STAGE) } catch { if ($_.Exception.GetBaseException().Message -match '^Worker exit [0-9]+$') { exit 71 }; throw }" : "[TintWorker]::Recover($env:TINT_ROOT)")],
    {cwd:root,env:{PD_PARENT_ONLY:'synthetic',SystemRoot,USERPROFILE,LOCALAPPDATA,APPDATA,ProgramData,
      windir:SystemRoot,SystemDrive:process.env.SystemDrive,TEMP:root,TMP:root,TINT_ROOT:root,
      SOURCE:join(here,"TintWorker.cs"),EXE:blender,STAGE:join(root,"stage")},
      windowsHide:true,timeout:blender ? 100000 : 15000,maxBuffer:8192});
}

async function directory(path) {
  if (!(await lstat(path)).isDirectory() || relative(path,await realpath(path)))
    throw Error("Unsafe worker directory");
}
async function discard(root,recover) {
  await directory(root);
  if (recover) await invoke(root);
  await rm(root,{recursive:true,force:true,maxRetries:5});
}

// Caller holds the private jobs directory's exclusive host lock throughout.
export async function recoverWorkers(jobs) {
  if (!isAbsolute(jobs)) throw Error("Absolute jobs directory required");
  await directory(jobs);
  const scratch=join(jobs,"tint-work");
  await mkdir(scratch,{recursive:true});
  await directory(scratch);
  for (const id of await readdir(scratch)) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw Error("Unexpected worker entry");
    await discard(join(scratch,id),true);
  }
  return scratch;
}

export function windowsRunner(blender,jobs) {
  return async function blenderRun(name,{jpeg,params,glb,signal}) {
    const render=name==="render", fbx=name==="export_fbx";
    const split=name==="split_parts", rig=name==="edit_rig";
    if ((split || rig) && (!Buffer.isBuffer(params) || !params.length || params.length>16*1024*1024)) throw Error(rig?"Invalid rig request":"Invalid split request");
    if (render || fbx || split || rig) {
      if (!Buffer.isBuffer(glb) || glb.length>32*1024*1024 || glb.toString("ascii",0,4)!=="glTF")
        throw Error(fbx?"Invalid FBX request":"Invalid GLB request");
    } else if (name !== "bake_tint" || !Buffer.isBuffer(jpeg) || !jpeg.length || jpeg.length > 16*1024*1024 ||
        !Buffer.isBuffer(params) || params.length !== 524291) throw new Error("Invalid bake request");
    signal?.throwIfAborted();
    if (process.platform !== "win32" || !isAbsolute(blender)) throw new Error("Windows Blender required");
    if (busy) throw new Error("Worker busy");
    busy = true;
    let root, launched=false;
    try {
      const path=join(await recoverWorkers(jobs),randomUUID().replaceAll("-",""));
      await mkdir(path);
      root=path;
      const dir=join(root,"stage");
      await mkdir(dir);
      await writeFile(join(root,"parent-only.txt"),"synthetic canary");
      for (const file of ["check_worker.py",...(rig ? ["edit_rig.py"] : split ? ["split_parts.py","face_identity.py"] : [render?"render.py":fbx?"export_fbx.py":"bake_tint.py"])]) {
        const script = await readFile(join(here,"../blender",file));
        if (hash("sha256",script)!==manifest.sha256["blender/"+file]) throw new Error("Worker changed");
        await writeFile(join(dir,file),script);
      }
      if (rig) await writeFile(join(dir,"edit.json"),params);
      if (split) await writeFile(join(dir,"parts.json"),params);
      if (render || fbx || split || rig) await writeFile(join(dir,"model.glb"),glb);
      else {
        await writeFile(join(dir,"atlas.jpg"),jpeg);
        await writeFile(join(dir,"tint.bin"),params);
      }
      await writeFile(join(root,"ready"),"",{flag:"wx"});
      signal?.throwIfAborted();
      const cancel = () => { writeFile(join(root,"cancel"),"").catch(()=>{}); };
      signal?.addEventListener("abort",cancel,{once:true});
      try {
        launched=true;
        await invoke(root,blender);
        launched=false;
      } catch (error) {
        if (error.code===71) throw Object.assign(Error("Blender exited"),{code:"BLENDER_EXIT"});
        throw error;
      } finally {
        signal?.removeEventListener("abort",cancel);
        signal?.throwIfAborted();
      }
      const file = join(dir,render?"result.png":split || rig?"result.glb":fbx?"result.fbx":"result.bin");
      const stat = await lstat(file);
      if (!stat.isFile() || stat.nlink!==1 || (render || fbx || split || rig ? stat.size<27 || stat.size>64*1024*1024 : stat.size!==33554432)) throw new Error("Invalid worker output");
      const result = await readFile(file);
      signal?.throwIfAborted();
      return result;
    } finally {
      try { if (root) await discard(root,launched); }
      finally { busy=false; }
    }
  };
}
