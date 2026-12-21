import { mkdirSync } from "node:fs";
import { hash, readJson } from "./node-compat.mjs";
import { join } from "node:path";
import { safe,read,install } from "./draft-files.mjs";
import { revisionBytes } from "./library.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/rig-map.json");

export function checkMap(report,map) {
  if (!matches(schema,map) || map.rigHash!==report.digest ||
      ["humanoid","quadruped"].some(key=>map[key]?.length!==report[key]?.length ||
        map[key]?.some(({slot},i)=>slot!==report[key][i].slot))) return false;
  const joints=new Set(report.tree.map(b=>b.node));
  const mapped=(map.quadruped??map.humanoid).map(b=>b.node).filter(n=>n!==null);
  return [mapped,map.allowed].every(list=>list.length===new Set(list).size && list.every(n=>joints.has(n)));
}

export function defaults(report) {
  return {rigHash:report.digest,humanoid:report.humanoid,
    ...(report.quadruped?{quadruped:report.quadruped}:{}),allowed:report.rigProfile==="tripo-biped" ?
    report.tree.filter(b=>["Tie","Curl"].includes(b.name)).map(b=>b.node) : []};
}

export async function rigSettings(root,id,rev,edit,canWrite) {
  const report=await revisionBytes(root,id,rev,true);
  const dir=join(root,id,"maps"), file=report.digest.slice(7)+".json";
  let map=defaults(report), mapSha=null;
  try {
    safe(dir);
    const bytes=read(join(dir,file),65536);
    map=JSON.parse(bytes);
    // Before 0.100.0 quadruped saves held only helper preferences.
    if (report.quadruped && map.quadruped===undefined) map.quadruped=report.quadruped;
    if (!checkMap(report,map)) throw Error("Invalid rig map");
    mapSha=hash("sha256",bytes);
  } catch (err) { if (err.code!=="ENOENT") throw err; }
  if (edit!==undefined) {
    if (!edit || edit.previous!==mapSha || !checkMap(report,edit.map) || canWrite()!==true) return null;
    const bytes=Buffer.from(JSON.stringify(edit.map));
    mkdirSync(dir,{recursive:true});
    safe(dir);
    install(dir,file,bytes,false);
    map=edit.map;
    mapSha=hash("sha256",bytes);
  }
  const allowed=new Set(map.allowed);
  return {...report,...map,mapSha,unusedWarnings:report.tree.filter(b=>!b.weighted && !allowed.has(b.node)).map(b=>b.node)};
}
