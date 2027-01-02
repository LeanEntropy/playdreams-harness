import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { directory, readManifest, stagingName } from "./publish.mjs";
import { decodeManifest } from "./manifest.mjs";

async function digest(path) {
  const hash=createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Offline only. The operator must stop writers before inspecting the export.
export async function inspectPublish(root) {
  root=directory(root);
  const bytes=readManifest(root);
  const current=new Map(), named=new Map();
  if (bytes!==null) {
    const manifest=decodeManifest(bytes);
    for (const entry of Object.values(manifest.characters)) {
      current.set(entry.files.default.path,entry.approval);
      for (const ref of [...(entry.faceClips ?? []),...(entry.eyeAtlas ? [entry.eyeAtlas] : [])])
        named.set(ref.path,ref.sha256);
    }
    for (const item of Object.values(manifest.items)) named.set(item.path,item.sha256);
  }
  const models=[], temporary=[], conflicts=[], assets=[], missing=[];
  const stat=path=>lstatSync(join(root,path),{bigint:true});
  function staging(path) {
    const file=stat(path);
    if (!file.isFile()) conflicts.push(path);
    else {
      temporary.push(path);
      return file;
    }
  }
  for (const id of readdirSync(root).sort()) {
    if (stagingName.test(id)) { staging(id); continue; }
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
    const dir=stat(id);
    if (dir.isSymbolicLink()) { conflicts.push(id); continue; }
    if (!dir.isDirectory()) continue;
    const names=readdirSync(join(root,id)).sort();
    const pairs=new Map();
    for (const name of names.filter(name=>stagingName.test(name))) {
      const path=id+"/"+name;
      const file=staging(path);
      if (file?.nlink===2n && file.ino) pairs.set(file.dev+":"+file.ino,path);
    }
    for (const name of names) {
      const match=/^([a-z][a-z0-9-]{0,47})[.]([a-f0-9]{64})[.]glb$/.exec(name);
      if (match?.[1]!==id) continue;
      const path=id+"/"+name, file=stat(path);
      const approval=current.get(path) ?? null;
      current.delete(path);
      const sibling=file.nlink===2n ? pairs.get(file.dev+":"+file.ino) : null;
      if (!file.isFile() || (file.nlink!==1n && !sibling) ||
          await digest(join(root,path))!==match[2]) {
        conflicts.push(path);
        continue;
      }
      models.push({path,approval,staging:sibling});
    }
  }
  // v2: item GLBs, face clips and the eye atlas. A digest-named item GLB is checked even when unlisted.
  const items=lstatSync(join(root,"items"),{throwIfNoEntry:false});
  if (items?.isDirectory() && !items.isSymbolicLink()) {
    for (const name of readdirSync(join(root,"items")).sort()) {
      const match=/^[a-z][a-z0-9-]{0,47}[.]([a-f0-9]{64})[.]glb$/.exec(name);
      if (match && !named.has("items/"+name)) named.set("items/"+name,match[1]);
    }
  }
  for (const [path,sha256] of [...named].sort(([a],[b])=>a<b ? -1 : 1)) {
    const file=lstatSync(join(root,path),{throwIfNoEntry:false,bigint:true});
    if (!file) { missing.push(path); continue; }
    if (!file.isFile() || file.nlink!==1n || await digest(join(root,path))!==sha256) conflicts.push(path);
    else assets.push(path);
  }
  return {manifest:bytes!==null,models,assets,temporary,conflicts,
    missing:[...current.keys(),...missing].sort()};
}

if (import.meta.main) {
  try {
    if (process.argv.length!==3) throw Error();
    const report=await inspectPublish(process.argv[2]);
    console.log(JSON.stringify(report,null,2));
    if (report.conflicts.length || report.missing.length) process.exitCode=1;
  } catch {
    console.error("Cannot inspect export. Check the absolute directory, file access and canonical manifest.");
    process.exitCode=2;
  }
}
