import { weights, rigReport } from "./rig.mjs";
// Restricted local preview profile. No external, compressed geometry or sparse resources.
const check = ok => { if (!ok) throw new Error("Unsupported GLB"); };
const uint = n => Number.isSafeInteger(n) && n >= 0;
const at = (items,i) => { check(uint(i) && i < items.length); return items[i]; };

function pixels(bytes,mime) {
  const size = (w,h) => {
    check(w > 0 && h > 0 && w <= 4096 && h <= 4096);
    return {width:w,height:h,area:w*h};
  };
  if (mime === "image/png") {
    check(bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a" &&
      bytes.readUInt32BE(8) === 13 && bytes.toString("latin1",12,16) === "IHDR");
    return size(bytes.readUInt32BE(16),bytes.readUInt32BE(20));
  }
  check(mime === "image/jpeg" && bytes.readUInt16BE(0) === 0xffd8);
  for (let i=2; i<bytes.length;) {
    check(bytes[i++] === 255);
    const marker = bytes[i++];
    const length = bytes.readUInt16BE(i);
    check(length >= 2 && i+length <= bytes.length);
    if (marker === 192 || marker === 194) {
      check(length >= 8);
      return size(bytes.readUInt16BE(i+5),bytes.readUInt16BE(i+3));
    }
    check(marker >= 224 && marker <= 239 || [196,219,221,254].includes(marker));
    i += length;
  }
  throw new Error("Missing JPEG dimensions");
}

function resources(g,bin) {
  check(g.bufferViews.length <= 8192 && g.accessors.length <= 8192);
  let total = 0;
  const views = g.bufferViews.map(v => {
    const start = v.byteOffset ?? 0;
    check(v.buffer === 0 && uint(start) && uint(v.byteLength) && v.byteLength > 0 &&
      start+v.byteLength <= bin.length && v.byteStride === undefined);
    check((total += v.byteLength) <= 64*1024*1024);
    return bin.subarray(start,start+v.byteLength);
  });
  check((g.textures ?? []).length <= 16 && (g.images ?? []).length <= 16);
  let area = 0;
  for (const image of g.images ?? []) {
    image.size = pixels(at(views,image.bufferView),image.mimeType);
    check((area += image.size.area) <= 16777216);
  }
  area = 0;
  for (const t of g.textures ?? []) check((area += at(g.images,t.source).size.area) <= 16777216);
  let elements = 0;
  return g.accessors.map(a => {
    const width = new Map([["SCALAR",1],["VEC2",2],["VEC3",3],["VEC4",4],["MAT4",16]]).get(a.type);
    const Type = new Map([[5121,Uint8Array],[5123,Uint16Array],[5125,Uint32Array],[5126,Float32Array]]).get(a.componentType);
    const b = at(views,a.bufferView), offset = a.byteOffset ?? 0;
    check(width && Type && !a.sparse && uint(offset) && uint(a.count) && a.count > 0);
    const n = width*a.count;
    check((elements += n) <= 16000000 && offset+n*Type.BYTES_PER_ELEMENT <= b.length);
    const values = new Type(b.buffer,b.byteOffset+offset,n);
    if (Type === Float32Array) check(values.every(Number.isFinite));
    return values;
  });
}

function hierarchy(g,data) {
  check(g.nodes.length <= 2048 && g.scenes.length === 1);
  const seen = new Set();
  function visit(i,depth) {
    check(depth <= 128 && !seen.has(i));
    seen.add(i);
    for (const child of at(g.nodes,i).children ?? []) visit(child,depth+1);
  }
  for (const root of g.scenes[0].nodes) visit(root,0);
  check(seen.size === g.nodes.length);
  let samples = 0;
  for (const clip of g.animations ?? []) {
    for (const channel of clip.channels) {
      const s = at(clip.samplers,channel.sampler);
      const input = at(g.accessors,s.input), output = at(g.accessors,s.output);
      const node=at(g.nodes,channel.target.node);
      if (channel.target.path==="weights") {
        const mesh=at(g.meshes,node.mesh), width=mesh.extras?.targetNames?.length;
        check(width>0 && width<=128 && mesh.primitives.length>0 &&
          mesh.primitives.every(p=>p.targets?.length===width) &&
          ["STEP","LINEAR"].includes(s.interpolation ?? "LINEAR") &&
          input.type==="SCALAR" && input.componentType===5126 &&
          output.type==="SCALAR" && output.componentType===5126 &&
          output.count===input.count*width && (samples+=output.count)<=2000000 &&
          data[s.input].every((t,i,a)=>t>=0 && (!i || t>a[i-1])));
        continue;
      }
      check(["translation","rotation","scale"].includes(channel.target.path) &&
        ["STEP","LINEAR"].includes(s.interpolation ?? "LINEAR") &&
        input.type === "SCALAR" && output.type === (channel.target.path === "rotation" ? "VEC4" : "VEC3") &&
        input.count === output.count && (samples += input.count) <= 2000000);
    }
  }
}

export function inspectGlb(bytes,report) {
  return inspect(bytes,report,false);
}

export function inspectExport(bytes) {
  const report={};
  const facts=inspect(bytes,report,true);
  return {...facts,...report};
}

export function geometry(bytes) {
  const result={};
  inspect(bytes,null,false,result);
  return result;
}

function inspect(bytes,report,exporting,geometry) {
  check(bytes.length <= 32*1024*1024);
  const word = offset => bytes.readUInt32LE(offset);
  check(word(0) === 0x46546c67 && word(4) === 2 && word(8) === bytes.length);
  const end = 20 + word(12);
  check(word(16) === 0x4e4f534a && end <= 2 ** 21 && end % 4 === 0);
  check(word(end + 4) === 0x004e4942 && end + 8 + word(end) === bytes.length);
  const g = JSON.parse(bytes.toString("utf8", 20, end), (key,value) => {
    check(!["uri","extensions","__proto__","constructor","prototype"].includes(key));
    return value;
  });
  check(uint(g.buffers[0].byteLength));
  check(g.asset.version === "2.0" && g.buffers.length === 1 &&
    g.buffers[0].byteLength <= word(end) && word(end) - g.buffers[0].byteLength < 4);
  check(!g.extensionsUsed?.length && !g.extensionsRequired?.length);
  check((g.animations ?? []).length <= 256 && g.meshes.length <= 512 && (g.skins ?? []).length <= 128);
  const data = resources(g,bytes.subarray(end+8,end+8+g.buffers[0].byteLength));
  hierarchy(g,data);
  if (exporting) {
    const parents=new Map();
    g.nodes.forEach((node,i)=>{
      for (const child of node.children ?? []) parents.set(child,i);
    });
    for (const skin of g.skins ?? []) {
      if (skin.skeleton===undefined) continue;
      at(g.nodes,skin.skeleton);
      check(skin.joints.length<=512);
      for (let joint of skin.joints) {
        while (joint!==skin.skeleton && parents.has(joint)) joint=parents.get(joint);
        check(joint===skin.skeleton);
      }
    }
  }
  const count = (index, type) => {
    const a = at(g.accessors,index);
    check(a.type === type && Number.isSafeInteger(a.count) && a.count > 0);
    return a.count;
  };
  let triangles = 0, vertices = 0, morphVertices = 0;
  const joints = new Set();
  let meshes = 0, skinned = 0, draws = 0;
  const decoded = weights(g,data);
  const materials = new Set();
  for (const node of g.nodes) {
    if (node.mesh === undefined) continue;
    meshes++;
    if (node.skin !== undefined) {
      skinned++;
      const skin = at(g.skins,node.skin);
      check(skin.joints.length > 0 && skin.joints.length <= 512 && new Set(skin.joints).size === skin.joints.length);
      for (const joint of skin.joints) {
        check(Number.isInteger(joint) && !!g.nodes[joint]);
        joints.add(joint);
      }
    }
    for (const p of at(g.meshes,node.mesh).primitives) {
      check((p.mode ?? 4) === 4);
      const positions = count(p.attributes.POSITION, "VEC3");
      const corners = p.indices === undefined ? positions : count(p.indices, "SCALAR");
      check(corners % 3 === 0);
      if (p.targets) {
        const names=g.meshes[node.mesh].extras?.targetNames;
        check(Array.isArray(names) && Array.isArray(p.targets) &&
          names.length===p.targets.length && names.length>0 && names.length<=128 &&
          names.every(name=>typeof name==="string" && name.length>0 && name.length<=80) &&
          new Set(names).size===names.length);
        check((morphVertices+=positions*names.length)<=4000000);
        for (const defaults of [node.weights,g.meshes[node.mesh].weights])
          if (defaults!==undefined) check(Array.isArray(defaults) && defaults.length===names.length && defaults.every(Number.isFinite));
        for (const target of p.targets) {
          check(Object.keys(target).length===1 && count(target.POSITION,"VEC3")===positions &&
            g.accessors[target.POSITION].componentType===5126);
        }
      }
      check(vertices+positions <= 1000000 && triangles+corners/3 <= 1000000);
      if (p.indices !== undefined) check(!(data[p.indices] instanceof Float32Array) &&
        data[p.indices].every(i => i < positions));
      draws++;
      materials.add(p.material);
      for (const index of Object.values(p.attributes)) check(at(g.accessors,index).count === positions);
      decoded.scan(p.attributes,positions,g.skins?.[node.skin]);
      vertices += positions;
      triangles += corners / 3;
    }
  }
  check(triangles > 0 && joints.size <= 512);
  const clips = (g.animations ?? []).map((a,i) => String(a.name ?? i + 1).slice(0,80));
  check(clips.length <= 256);
  const textures = (g.textures ?? []).map(t => g.images[t.source].size);
  if (report) Object.assign(report,rigReport(g,joints,decoded));
  if (exporting) {
    report.morphs=g.meshes.flatMap(mesh=>mesh.primitives[0]?.targets ? mesh.extras.targetNames : []);
    report.formats=[...new Set((g.images ?? []).map(image=>image.mimeType))];
  }
  if (geometry) Object.assign(geometry,{g,data});
  const {maxInfluences} = decoded.counts;
  return { meshes, skinned, draws, materials:materials.size, maxInfluences, textures, vertices, triangles, joints:joints.size, clips, bytes:bytes.length };
}
