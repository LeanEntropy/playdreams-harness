import { join } from "node:path";
import { hash, readJson } from "./node-compat.mjs";
import { install, read, safe } from "./draft-files.mjs";
import { matches } from "./schema.mjs";
const envelope = readJson("schemas/spring-rev.json");
const settingsSchema = readJson("schemas/spring.json");

export const springSchema={...envelope,properties:{...envelope.properties,settings:settingsSchema}};
const digest=body=>"r2-"+hash("sha256",JSON.stringify(body));
function check(value) { if (!value) throw Error("Invalid spring revision"); }

// Called only after verifying the actor's weighted rig and its immutable GLB.
export function springRevision(dir,rev,rig,settings) {
  const edit=rev.inputs.edit;
  if (edit.op!=="chain" || !edit.reweight || !edit.points) {
    check(settings===undefined);
    return;
  }
  safe(dir);
  const pointer=rev.id+".spring";
  let record;
  if (settings!==undefined) {
    const body={parent:rev.id,glb:rev.outputs.glb,createdAt:new Date().toISOString(),settings};
    record={id:digest(body),...body};
  } else {
    let id;
    try { id=read(join(dir,pointer),67).toString(); }
    catch(e) { if(e.code==="ENOENT") return; throw e; }
    check(matches(springSchema.properties.id,id));
    record=JSON.parse(read(join(dir,id+".json"),16384));
    check(record.id===id);
  }
  check(matches(springSchema,record));
  const {id,...body}=record;
  check(digest(body)===id && body.parent===rev.id && body.glb===rev.outputs.glb);
  const {joints,lengths,colliders=[]}=body.settings;
  check(joints.length===edit.count && lengths.length===edit.count);
  const bone=name=>{
    const found=rig.tree.filter(b=>b.name===name);
    check(found.length===1);
    return found[0];
  };
  let parent=bone(edit.parent);
  joints.forEach((name,i)=>{
    const joint=bone(name);
    const length=Math.hypot(...edit.points[i+1].map((x,k)=>x-edit.points[i][k]));
    check(name===edit.prefix+(i+1) && joint.parent===parent.node && Math.abs(length-lengths[i])<1e-8);
    parent=joint;
  });
  for (const c of colliders) bone(c.bone);
  if (settings!==undefined) {
    install(dir,id+".json",Buffer.from(JSON.stringify(record)),true,16384);
    install(dir,pointer,Buffer.from(id),false);
  }
  return record;
}
