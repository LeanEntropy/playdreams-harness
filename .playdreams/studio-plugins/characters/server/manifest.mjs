import { matches } from "./schema.mjs";
import { hash, readJson } from "./node-compat.mjs";
import { inspectExport } from "./inspect.mjs";
const schema = readJson("schemas/manifest.json");

const sha=bytes=>hash("sha256",bytes);
const pathFor=(id,digest)=>id+"/"+id+"."+digest+".glb";
const limit=1024*1024;
const reserved=/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor|prototype)$/;
// v2 fields of a character entry. A v1 manifest carries none of them and no items.
const V2=["sockets","loadouts","defaultLoadout","springs","faceClips","eyeAtlas","headOffset","extensions"];
export const assetPaths={item:(id,d)=>"items/"+id+"."+d+".glb",
  face:(id,d)=>id+"/face."+d+".json",eyes:(id,d)=>id+"/eyes."+d+".png"};

function checkEntry(id,entry,items) {
  const sockets=entry.sockets ?? {}, loadouts=entry.loadouts ?? {};
  for (const [name,loadout] of Object.entries(loadouts)) {
    const used=new Set();
    for (const {socket,item,itemRev} of loadout.items) {
      if (!Object.hasOwn(sockets,socket) || used.has(socket)) throw Error("Unknown socket in loadout "+name);
      used.add(socket);
      if (!Object.hasOwn(items,item) || items[item].rev!==itemRev) throw Error("Unknown item in loadout "+name);
    }
  }
  if (entry.defaultLoadout!==undefined && !Object.hasOwn(loadouts,entry.defaultLoadout))
    throw Error("Unknown default loadout");
  const names=new Set();
  for (const clip of entry.faceClips ?? []) {
    if (names.has(clip.name) || clip.path!==assetPaths.face(id,clip.sha256)) throw Error("Invalid face clip");
    names.add(clip.name);
  }
  if (entry.eyeAtlas && entry.eyeAtlas.path!==assetPaths.eyes(id,entry.eyeAtlas.sha256))
    throw Error("Invalid eye atlas");
  if (entry.headOffset && !names.has(entry.headOffset.take) && !entry.clips.includes(entry.headOffset.take))
    throw Error("Unknown head offset take");
}

export function encodeManifest(manifest) {
  if (!matches(schema,manifest) || !Object.keys(manifest.characters).length)
    throw Error("Invalid manifest");
  const v2=manifest.schemaVersion===2;
  for (const [id,item] of Object.entries(manifest.items)) {
    if (!v2 || reserved.test(id) || item.path!==assetPaths.item(id,item.sha256)) throw Error("Invalid item path");
  }
  for (const [id,entry] of Object.entries(manifest.characters)) {
    const file=entry.files.default;
    if (reserved.test(id) || (v2 && id==="items") ||
        file.path!==pathFor(id,file.sha256)) throw Error("Invalid character path");
    if (!v2 && V2.some(key=>Object.hasOwn(entry,key))) throw Error("Invalid manifest");
    checkEntry(id,entry,manifest.items);
  }
  const bytes=Buffer.from(JSON.stringify(manifest,null,2)+"\n");
  if (bytes.length>limit) {
    const using=Object.entries(manifest.characters).filter(([,entry])=>entry.extensions)
      .map(([id,entry])=>id+" ("+Object.keys(entry.extensions).join(", ")+")");
    throw Object.assign(Error(`The manifest would be ${bytes.length.toLocaleString("en-US")} bytes. The limit is ${limit.toLocaleString("en-US")}.`+
      (using.length ? " Extension settings in it: "+using.slice(0,20).join(", ")+(using.length>20 ? ` and ${using.length-20} more` : "")+"." : "")),
      {code:"MANIFEST_TOO_LARGE",status:409});
  }
  return bytes;
}

// Every bone an entry names must exist in its GLB. Node names come from inspection, never a guess.
export function checkBones(entry,facts) {
  const bones=new Set(facts.tree.map(joint=>joint.name));
  const named=[...Object.values(entry.sockets ?? {}).map(s=>s.bone),
    ...(entry.springs ?? []).flatMap(s=>[...s.chain,...s.colliders.map(c=>c.bone)]),
    ...(entry.headOffset ? [entry.headOffset.joint] : [])];
  for (const bone of named) if (!bones.has(bone)) throw Error("Unknown bone");
}

// v2 additions from the reviewed payload. Bytes travel in the snapshot, digests in the manifest.
function addExtras(id,entry,extras,items,glbs,assets) {
  if (!extras) return;
  for (const key of ["sockets","loadouts","defaultLoadout","springs","headOffset"])
    if (extras[key]!==undefined) entry[key]=structuredClone(extras[key]);
  // Only the values travel. The label and the list text are for the person who approves.
  if (extras.extensions) entry.extensions=Object.fromEntries(Object.entries(extras.extensions)
    .map(([key,{values}])=>[key,{values:{...values}}]));
  for (const {id:itemId,rev,license,glb} of extras.items ?? []) {
    const bytes=Buffer.from(glb), digest=sha(bytes);
    inspectExport(bytes);
    items[itemId]={rev,path:assetPaths.item(itemId,digest),sha256:digest,license:{...license}};
    glbs.set(digest,bytes);
  }
  if (extras.faceClips) entry.faceClips=extras.faceClips.map(({name,dur,bytes})=>{
    const data=Buffer.from(bytes), digest=sha(data), clip=JSON.parse(data.toString("utf8"));
    if (clip?.name!==name || clip.dur!==dur) throw Error("Face clip mismatch");
    assets.set(digest,data);
    return {name,dur,path:assetPaths.face(id,digest),sha256:digest};
  });
  if (extras.eyeAtlas) {
    const data=Buffer.from(extras.eyeAtlas.bytes), digest=sha(data);
    if (data.subarray(0,8).toString("hex")!=="89504e470d0a1a0a") throw Error("Eye atlas must be PNG");
    assets.set(digest,data);
    entry.eyeAtlas={path:assetPaths.eyes(id,digest),sha256:digest};
  }
}

// Called inside the approval callback with the previous bytes read under lock.
// Preserve other bindings. Only the replacement GLB, its items and face files need staging.
export function tintSnapshot({args,decision,glb,extras},previous=null) {
  const digest=sha(glb);
  if (args.output!=="sha256:"+digest || args.format!=="uncompressed-v1" ||
      (previous===null ? null : sha(previous))!==args.expectedManifest)
    throw Error("Snapshot mismatch");
  const prior=previous===null ? {characters:{},items:{}} : decodeManifest(previous);
  const id=args.character;
  const file={path:pathFor(id,digest),sha256:digest,decoders:[]};
  const facts=inspectExport(glb);
  const entry={rev:args.revision,outfitRev:args.outfitRev,approval:decision,
    files:{default:file},clips:facts.clips};
  const items={...prior.items}, glbs=new Map([[digest,Buffer.from(glb)]]), assets=new Map();
  addExtras(id,entry,extras,items,glbs,assets);
  checkBones(entry,facts);
  const manifest={schemaVersion:2,prevHash:previous===null ? null : "sha256:"+args.expectedManifest,
    characters:{...prior.characters,[id]:entry},items};
  encodeManifest(manifest);
  return {manifest,character:id,glbs,assets};
}

export function decodeManifest(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length>limit) throw Error("Invalid manifest");
  const manifest=JSON.parse(bytes.toString("utf8"));
  if (!encodeManifest(manifest).equals(bytes)) throw Error("Noncanonical manifest");
  return manifest;
}
