import { buildFace } from "./face.mjs";
import { hash } from "../node-compat.mjs";
import { buildRig } from "./rig.mjs";
import { buildHands } from "./hands.mjs";
import { checkBones, encodeManifest } from "../manifest.mjs";
import { inspectExport } from "../inspect.mjs";

// Every staged byte is named by digest in the manifest: the character GLB, the item GLBs its
// loadouts use (v2) and its face clips and eye atlas (v2). Paths are relative and pattern-checked.
function check({manifest,character,glbs,assets=new Map()}) {
  const bytes=encodeManifest(manifest);
  if (!Object.hasOwn(manifest.characters,character)) throw Error("Missing character");
  const entry=manifest.characters[character];
  const file=entry.files.default;
  const glb=glbs.get(file.sha256);
  const items=Object.values(manifest.items);
  const used=new Set(Object.values(entry.loadouts ?? {}).flatMap(l=>l.items.map(row=>manifest.items[row.item].sha256)));
  const out=new Map([[file.path,glb]]);
  for (const [digest,bytes] of glbs) {
    if (!Buffer.isBuffer(bytes) || hash("sha256",bytes)!==digest) throw Error("Missing or changed GLB");
    if (digest===file.sha256) continue;
    const item=items.find(row=>row.sha256===digest);
    if (!item) throw Error("Unlisted GLB");
    inspectExport(bytes);
    out.set(item.path,bytes);
  }
  if (!Buffer.isBuffer(glb) || [...used].some(digest=>!glbs.has(digest))) throw Error("Missing or changed GLB");
  const refs=[...(entry.faceClips ?? []),...(entry.eyeAtlas ? [entry.eyeAtlas] : [])];
  if (assets.size!==new Set(refs.map(ref=>ref.sha256)).size) throw Error("Unlisted face file");
  for (const ref of refs) {
    const data=assets.get(ref.sha256);
    if (!Buffer.isBuffer(data) || hash("sha256",data)!==ref.sha256) throw Error("Missing or changed face file");
    out.set(ref.path,data);
  }
  const facts=inspectExport(glb);
  if (JSON.stringify(facts.clips)!==JSON.stringify(entry.clips)) throw Error("Clip mismatch");
  checkBones(entry,facts);
  return {bytes,file,glb,facts,out};
}

export function glbExporter({importHint, influenceLimit}={}) {
  return {
    buildHands, buildRig, buildFace,
    async preview(snapshot) {
      return this.checklist(check(snapshot).facts);
    },
    checklist(facts) {
      const names=facts.tree.map(joint=>joint.name);
      const results=[{severity:"info",message:
        facts.maxInfluences+" max influences, "+facts.morphs.length+" morphs, textures: "+
        (facts.formats.join(", ") || "none")}];
      if (new Set(names).size!==names.length)
        results.push({severity:"warning",message:"Duplicate bone names"});
      else results.push({severity:"info",message:names.length ? names.length+" unique bone names" : "No bones"});
      if (importHint) results.push({severity:"info",message:importHint});
      if (influenceLimit && facts.maxInfluences>influenceLimit)
        results.push({severity:"warning",message:
          "Default skin quality keeps only "+influenceLimit+" influences per vertex"});
      return results;
    },
    async build(snapshot) {
      const {bytes,out}=check(snapshot);
      return new Map([...[...out].map(([path,data])=>[path,Buffer.from(data)]),["manifest.json",bytes]]);
    }
  };
}
