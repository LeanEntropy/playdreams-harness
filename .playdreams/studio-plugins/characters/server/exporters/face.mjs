import { matches } from "../schema.mjs";
import { hash, readJson } from "../node-compat.mjs";
import { eyeAtlasDriver, layerPose, samplePose, visemes } from "../../client/face.js";
import { inspectExport } from "../inspect.mjs";
import { savedFace } from "../poses.mjs";
const offsetSchema = readJson("schemas/head-offset.json");
const atlasSchema = readJson("schemas/eye-atlas.json");

// Offline draft only. Keep the exact source and take pins alongside the result.
export async function buildFace(ctx,query) {
  const {bytes,clip,keys}=await savedFace(ctx,query);
  const {glb,headOffsetOmitted}=draft(bytes,{clip,keys});
  const atlas=Object.keys(keys[0].weights).length===0;
  const supported=atlas?{eyeBlinkLeft:0,eyeBlinkRight:0}:keys[0].weights;
  const omitted=names=>[...new Set(names)].filter(n=>!Object.hasOwn(supported,n)).sort();
  return {glb,sha256:hash("sha256",glb),model:query.get("sha"),clip:query.get("clip"),
    ...(atlas?{playback:"eye-atlas"}:{}),
    omittedChannels:{
      blinks:omitted(clip.blinks.length?["eyeBlinkLeft","eyeBlinkRight"]:[]),
      visemes:omitted(clip.visemes.flatMap(([,name])=>Object.keys(visemes[name]))),
      capture:omitted(clip.capture?.channels??[])
    },
    headOffsetOmitted};
}

export function bakeFace(bytes,take) {
  return draft(bytes,take).glb;
}

// A glTF rotation channel would replace the animated joint's local pose.
function bindOffset(g,meshNode,clip,keys,count) {
  if (!keys.some(k=>Object.values(k.head).some(Boolean))) return false;
  const joints=g.skins?.[meshNode.skin]?.joints??[];
  const candidates=joints.filter(i=>/(?:^|[:_]|mixamorig)head$/i.test(g.nodes[i].name));
  if (candidates.length!==1) return true;
  if (g.extras!==undefined && (!g.extras || typeof g.extras!=="object" || Array.isArray(g.extras)
      || Object.hasOwn(g.extras,"headOffset"))) throw Error("Cannot append head offset");
  const frames=Array.from({length:count},(_,i)=>{
    const {nod,turn,tilt}=samplePose(keys,i/clip.fps).head;
    const [x,y,z]=[nod,turn,tilt].map(d=>d*Math.PI/360);
    const [a,b,c]=[x,y,z].map(Math.sin),[u,v,w]=[x,y,z].map(Math.cos);
    // Local YXZ, xyzw.
    return [a*v*w+u*b*c,u*b*w-a*v*c,u*v*c-a*b*w,u*v*w+a*b*c];
  });
  const track={version:1,node:candidates[0],name:clip.name,dur:clip.dur,fps:clip.fps,frames};
  if (!matches(offsetSchema,track)) throw Error("Invalid head offset");
  (g.extras??={}).headOffset=track;
  return false;
}

function draft(bytes,{clip,keys}) {
  const facts=inspectExport(bytes);
  if (facts.clips.includes(clip.name)) throw Error("Animation name already used");
  const end=20+bytes.readUInt32LE(12),g=JSON.parse(bytes.subarray(20,end));
  const names=Object.keys(keys[0].weights);
  const cues={capture:clip.capture,visemes:clip.visemes.map(([time,name])=>({time,name})),
    blinks:clip.blinks.map(time=>({time}))};
  const count=clip.dur*clip.fps+1;
  if (!names.length && !facts.morphs.length) {
    const bound=g.nodes.filter(n=>n.extras?.eyeAtlas);
    const [head]=bound,mesh=g.meshes[head?.mesh];
    if (bound.length!==1 || mesh?.primitives.length!==1) throw Error("Expected one atlas head");
    const primitive=mesh.primitives[0];
    const map=g.materials?.[primitive.material]?.pbrMetallicRoughness?.baseColorTexture;
    const size=facts.textures[map?.index];
    if (!size || primitive.attributes["TEXCOORD_"+(map.texCoord??0)]===undefined)
      throw Error("Missing atlas base colour or UVs");
    const atlas=head.extras.eyeAtlas;
    if (atlas.playback) throw Error("Atlas already has a take");
    const driver=eyeAtlasDriver(atlas.cutoff,()=>{});
    const frames=Array.from({length:count},(_,i)=>{
      const time=i/clip.fps;
      return driver.seek(samplePose(keys,time),cues,time);
    });
    atlas.playback={version:1,name:clip.name,dur:clip.dur,fps:clip.fps,frames};
    if (!matches(atlasSchema,atlas) || [atlas.left,atlas.right].some(mask=>mask.some(row=>row[0]>=size.area)))
      throw Error("Invalid atlas masks or playback");
    const headOffsetOmitted=bindOffset(g,head,clip,keys,count);
    return {glb:encode(bytes,g,bytes.subarray(end+8)),headOffsetOmitted};
  }
  const heads=g.nodes.flatMap((node,i)=>{
    const mesh=g.meshes[node.mesh],targets=mesh?.extras?.targetNames;
    return mesh?.primitives[0]?.targets && targets.some(n=>names.includes(n))
      ? [{node:i,targets,defaults:node.weights??mesh.weights??[]}] : [];
  });
  if (heads.length!==1 || !names.every(n=>heads[0].targets.includes(n)))
    throw Error("Expected one head with the saved morph names");
  const {node,targets,defaults}=heads[0];
  const times=Buffer.alloc(count*4),values=Buffer.alloc(count*targets.length*4);
  for (let i=0;i<count;i++) {
    const time=i/clip.fps;
    times.writeFloatLE(time,i*4);
    const {weights}=layerPose(samplePose(keys,time),cues,time);
    targets.forEach((name,j)=>values.writeFloatLE(
      Object.hasOwn(weights,name)?weights[name]:defaults[j]??0,(i*targets.length+j)*4));
  }

  // Append aligned scalar streams without re-encoding any existing accessors.
  const bin=bytes.subarray(end+8);
  let offset=bin.length;
  function scalar(data,bounds={}) {
    const bufferView=g.bufferViews.push({buffer:0,byteOffset:offset,byteLength:data.length})-1;
    offset+=data.length;
    return g.accessors.push({bufferView,componentType:5126,count:data.length/4,type:"SCALAR",...bounds})-1;
  }
  const input=scalar(times,{min:[0],max:[clip.dur]}),output=scalar(values);
  (g.animations??=[]).push({name:clip.name,samplers:[{input,output,interpolation:"LINEAR"}],
    channels:[{sampler:0,target:{node,path:"weights"}}]});
  g.buffers[0].byteLength=offset;
  const headOffsetOmitted=bindOffset(g,g.nodes[node],clip,keys,count);
  return {glb:encode(bytes,g,bin,times,values),headOffsetOmitted};
}

function encode(bytes,g,...streams) {
  const offset=streams.reduce((sum,b)=>sum+b.length,0);
  const json=Buffer.from(JSON.stringify(g)),length=Math.ceil(json.length/4)*4;
  const header=Buffer.alloc(28+length,32);
  bytes.copy(header,0,0,20);
  header.writeUInt32LE(header.length+offset,8);
  header.writeUInt32LE(length,12);
  header.set(json,20);
  header.writeUInt32LE(offset,20+length);
  header.writeUInt32LE(0x004e4942,24+length);
  const glb=Buffer.concat([header,...streams]);
  inspectExport(glb);
  return glb;
}
