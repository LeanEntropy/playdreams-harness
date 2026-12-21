import { items, loadouts, sockets } from "../items.mjs";
import { hash, readJson } from "../node-compat.mjs";
import { revisionBytes } from "../library.mjs";
import { inspectExport } from "../inspect.mjs";
import { matches } from "../schema.mjs";
const schema = readJson("schemas/hand-manifest.json");

const sha=b=>hash("sha256",b);
const json=x=>Buffer.from(JSON.stringify(x));

function addSocket(bytes,socket,node) {
  const end=20+bytes.readUInt32LE(12);
  const g=JSON.parse(bytes.subarray(20,end));
  if (g.nodes.some(n=>n.name===node)) throw Error("Socket name collision");
  const parent=g.nodes.find(n=>n.name===socket.bone);
  (parent.children??=[]).push(g.nodes.length);
  g.nodes.push({name:node,translation:socket.pos,rotation:socket.quat,scale:socket.scale});
  const data=json(g);
  const padding=Buffer.alloc((4-data.length%4)%4,32);
  const output=Buffer.concat([bytes.subarray(0,20),data,padding,bytes.subarray(end)]);
  output.writeUInt32LE(output.length,8);
  output.writeUInt32LE(data.length+padding.length,12);
  return output;
}

// Offline only. The tint publisher cannot approve or install this draft format.
export async function buildHands(paths,{id,rev,sha256,socketSetSha,loadoutRevs,itemBudget}) {
  const model=await revisionBytes(paths.characters,id,rev);
  const set=await sockets(paths.characters,id,rev,sha256);
  if (model.sha!==sha256 || !set || set.socketSetSha!==socketSetSha) throw Error("Stale socket");
  const saved=await loadouts(paths,id,rev,sha256);
  if (!saved || !Array.isArray(loadoutRevs) || !loadoutRevs.length) throw Error("Unverified hand records");
  const files=new Map();
  function file(prefix,ext,bytes) {
    const sha256=sha(bytes),path=prefix+"."+sha256+"."+ext;
    files.set(path,bytes);
    return {path,sha256};
  }
  const [socket]=set.sockets,node="socket_"+socket.name;
  const glb=addSocket(model.bytes,socket,node);
  const entry={rev,rigHash:set.rigHash,socketSetSha,clips:inspectExport(glb).clips,
    files:{default:{...file(id+"/"+id,"glb",glb),decoders:[]}},
    sockets:{[socket.name]:{node,bone:socket.bone}},loadouts:Object.create(null)};
  const manifest={schemaVersion:1,draft:true,characters:{[id]:entry},items:{}}, credits=[];
  for (const pin of loadoutRevs) {
    const selected=saved.loadouts.find(row=>row.loadoutRev===pin);
    if (!selected || selected.socketSetSha!==socketSetSha || Object.hasOwn(entry.loadouts,selected.name))
      throw Error("Missing or ambiguous loadout");
    const {loadoutRev,...row}=selected;
    // Ship the stored bytes, so a legacy row keeps the revision it was saved under.
    const ref=file(id+"/loadout","json",selected.stored ?? json(row));
    if ("sha256:"+ref.sha256!==loadoutRev) throw Error("Changed loadout");
    entry.loadouts[row.name]={rev:loadoutRev,...ref};
    const itemId=row.items[0]?.item;
    if (!row.items.length || Object.hasOwn(manifest.items,itemId)) continue;
    const found=(await items())?.items.find(item=>item.id===itemId);
    if (!found) throw Error("Unverified item provenance");
    const {glb:encoded,...meta}=found;
    const itemRev=row.items[0].itemRev;
    if (meta.licence!=="CC0-1.0" || !meta.source || "sha256:"+sha(json(meta))!==itemRev)
      throw Error("Unverified item provenance");
    const bytes=Buffer.from(encoded,"base64");
    const {triangles,draws}=inspectExport(bytes);
    for (const [key,value] of Object.entries({triangles,draws,bytes:bytes.length}))
      if (!Number.isSafeInteger(itemBudget?.[key]) || value>itemBudget[key]) throw Error("Item budget: "+key);
    manifest.items[itemId]={rev:itemRev,licence:meta.licence,source:meta.source,
      files:{default:{...file("items/"+itemId,"glb",bytes),decoders:[]}}};
    credits.push(meta.name+" ("+meta.licence+") - "+meta.source+"\n");
  }
  if (credits.length) files.set("credits.txt",Buffer.from(credits.join("")));
  if (!matches(schema,manifest)) throw Error("Invalid hand manifest");
  files.set("manifest.json",json(manifest));
  return files;
}
