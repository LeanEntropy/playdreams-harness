import { verifiedRig } from "../registration.mjs";
import { readJson } from "../node-compat.mjs";
import { springRevision, springSchema } from "../springs.mjs";
import { inspectExport } from "../inspect.mjs";
import { matches } from "../schema.mjs";
import { rigSettings } from "../rig-map.mjs";
const manifest = readJson("schemas/rig-manifest.json");

const schema={...manifest,$defs:{...manifest.$defs,spring:springSchema}};

// Blender can reorder nodes. Only unique joint names survive as a bridge
// between the checked workspace map and the baked skeleton.
async function savedHumanoid(root,id,rev,tree) {
  const source=await rigSettings(root,id,rev.parent);
  if (source.digest!==rev.inputs.glb) throw Error("Changed rig source");
  if (!source.mapSha || !source.humanoid.length) return {};
  const humanoid=source.humanoid.map(({slot,node})=>{
    if (node===null) return {slot,node:null,name:null};
    const {name}=source.tree.find(joint=>joint.node===node);
    const targets=tree.filter(joint=>joint.name===name);
    if (name==="#"+node || source.tree.filter(joint=>joint.name===name).length!==1 || targets.length!==1)
      throw Error("Cannot resolve humanoid slot "+slot);
    return {slot,node:targets[0].node,name};
  });
  return {humanoid,sourceMapSha256:source.mapSha};
}

// Host-only draft. Pin the exact spring revision seen in review, even if
// someone has since saved another child of the same weighted mesh.
export async function buildRig(paths,job,springId) {
  const {glb,rev,dir}=verifiedRig(paths.characters,job);
  const facts=inspectExport(glb);
  const weightsOnly=["paint","smooth","normalize","filter"].includes(rev.inputs.edit.op);
  const spring=weightsOnly ? null : springRevision(dir,rev,facts);
  if (weightsOnly ? springId!==undefined : !spring || spring.id!==springId)
    throw Error("Missing or stale spring revision");
  const id=job.char,sha256=job.outputHash,path=id+"/"+id+"."+sha256+".glb";
  const entry={rev:rev.id,spring,clips:facts.clips,files:{default:{path,sha256,decoders:[]}}};
  Object.assign(entry,await savedHumanoid(paths.characters,id,rev,facts.tree));
  const draft={schemaVersion:1,draft:true,characters:{[id]:entry},items:{}};
  if (!matches(schema,draft)) throw Error("Invalid rig manifest");
  return new Map([[path,glb],["manifest.json",Buffer.from(JSON.stringify(draft))]]);
}
