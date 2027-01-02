import assert from "node:assert/strict";
import { geometry } from "../server/inspect.mjs";
import { fixture } from "./builders.mjs";

// Offline experiment for a single indexed, pre-morph skin with dedicated views.
// Keep the original node and joint indices stable. Face avoids shadowing bone Head.
export function splitHead(bytes) {
  const {g,data}=geometry(bytes);
  const node=g.nodes.find(n=>n.mesh===0), source=g.nodes.indexOf(node);
  assert.equal(g.meshes.length,1);
  assert.equal(g.meshes[0].primitives.length,1);
  const [p]=g.meshes[0].primitives;
  assert(!p.targets && !g.animations?.some(a=>a.channels.some(c=>c.target.node===source)));
  const {joints}=g.skins[node.skin];
  const family=new Set(joints.filter(i=>g.nodes[i].name==="Head"));
  assert.equal(family.size,1);
  for (const i of family) for (const child of g.nodes[i].children??[]) family.add(child);
  const {POSITION,JOINTS_0,WEIGHTS_0}=p.attributes;
  assert(data[WEIGHTS_0] instanceof Float32Array && p.attributes.JOINTS_1===undefined);
  const influence=new Float64Array(data[POSITION].length/3);
  for (let k=0;k<data[JOINTS_0].length;k++)
    if (family.has(joints[data[JOINTS_0][k]])) influence[k>>2]+=data[WEIGHTS_0][k];

  const parts=[0,1].map(()=>({vertices:new Map(),indices:[],faces:[]}));
  const indices=data[p.indices];
  for (let i=0;i<indices.length;i+=3) {
    const tri=indices.subarray(i,i+3);
    const part=parts[Number(tri.reduce((sum,v)=>sum+influence[v],0)>=1.5)];
    part.faces.push(i/3);
    for (const v of tri) {
      if (!part.vertices.has(v)) part.vertices.set(v,part.vertices.size);
      part.indices.push(part.vertices.get(v));
    }
  }
  assert(parts.every(part=>part.faces.length));
  const bin=bytes.subarray(28+bytes.readUInt32LE(12));
  const chunks=g.bufferViews.map(v=>bin.subarray(v.byteOffset??0,(v.byteOffset??0)+v.byteLength));
  const original=structuredClone(g.accessors);
  for (const [side,{vertices,indices}] of parts.entries()) {
    function compact(id,index=false) {
      const a={...original[id]}, view={...g.bufferViews[a.bufferView]};
      assert(!a.byteOffset && view.byteLength===data[id].byteLength);
      const width=data[id].length/a.count;
      a.count=index?indices.length:vertices.size;
      const values=new data[id].constructor(a.count*width);
      if (index) values.set(indices);
      else for (const [from,to] of vertices)
        values.set(data[id].subarray(from*width,(from+1)*width),to*width);
      if (a.min || a.max) {
        a.min=Array(width).fill(Infinity);
        a.max=Array(width).fill(-Infinity);
        values.forEach((x,i)=>{
          const k=i%width;
          a.min[k]=Math.min(a.min[k],x);
          a.max[k]=Math.max(a.max[k],x);
        });
      }
      if (side) {
        a.bufferView=g.bufferViews.length;
        id=g.accessors.length;
      }
      g.accessors[id]=a;
      g.bufferViews[a.bufferView]=view;
      chunks[a.bufferView]=Buffer.from(values.buffer);
      return id;
    }
    const attributes=Object.fromEntries(Object.entries(p.attributes).map(([k,id])=>[k,compact(id)]));
    const primitive={...p,attributes,indices:compact(p.indices,true)};
    if (!side) g.meshes[0].primitives=[primitive];
    else g.meshes.push({name:"Face",primitives:[primitive]});
  }
  // Only unwrap a static identity scene root. Leave the skeleton hierarchy intact.
  const parent=g.nodes.findIndex(n=>n.children?.includes(source));
  const roots=g.scenes[0].nodes;
  if (parent!==-1) {
    const wrapper=g.nodes[parent];
    assert(roots.includes(parent) && !["translation","rotation","scale","matrix"].some(k=>k in wrapper));
    assert(!g.animations?.some(a=>a.channels.some(c=>c.target.node===parent)));
    wrapper.children=wrapper.children.filter(i=>i!==source);
    if (!wrapper.children.length) delete wrapper.children;
    roots.push(source);
  }
  roots.push(g.nodes.push({...node,name:"Face",mesh:1})-1);
  for (const image of g.images??[]) delete image.size;
  let offset=0;
  const binary=Buffer.concat(chunks.flatMap((chunk,i)=>{
    Object.assign(g.bufferViews[i],{byteOffset:offset,byteLength:chunk.length});
    const pad=Buffer.alloc((-chunk.length)&3);
    offset+=chunk.length+pad.length;
    return [chunk,pad];
  }));
  g.buffers[0].byteLength=binary.length;
  // Lock all coincident copies too, including vertices duplicated at UV seams.
  const position=v=>data[POSITION].subarray(3*v,3*v+3).join(",");
  const body=new Set(Array.from(parts[0].vertices.keys(),position));
  const seam=[];
  for (const [v,local] of parts[1].vertices) if (body.has(position(v))) seam.push(local);
  return {glb:fixture(g,binary),parts,seam};
}

export function checkSplit(bytes) {
  const result=splitHead(bytes);
  const {g,data}=geometry(bytes), out=geometry(result.glb);
  assert.deepEqual(out.g.skins,g.skins);
  assert.deepEqual(out.g.animations,g.animations);
  assert.equal(out.g.nodes.at(-1).skin,g.nodes.find(n=>n.mesh===0).skin);
  const [p]=g.meshes[0].primitives;
  const changed=new Set([...Object.values(p.attributes),p.indices]);
  data.forEach((values,i)=>{ if (!changed.has(i)) assert.deepEqual(out.data[i],values); });
  const seen=new Set();
  for (const [side,{vertices,faces}] of result.parts.entries()) {
    const q=out.g.meshes[side].primitives[0];
    assert.equal(q.material,p.material);
    for (const [key,id] of Object.entries(p.attributes)) {
      const width=data[id].length/g.accessors[id].count;
      const dest=out.data[q.attributes[key]];
      for (const [v,local] of vertices) for (let k=0;k<width;k++)
        assert.equal(dest[local*width+k],data[id][v*width+k]);
    }
    const source=[...vertices.keys()];
    assert.equal(out.data[q.indices].length,faces.length*3);
    faces.forEach((face,i)=>{
      seen.add(face);
      for (let k=0;k<3;k++)
        assert.equal(source[out.data[q.indices][3*i+k]],data[p.indices][3*face+k]);
    });
  }
  assert.equal(seen.size,data[p.indices].length/3);
  return result;
}

// Bind-space landmarks measured on legacy Hope facing -Z. Anatomical left is -X.
// Work from positions alone so every UV copy receives the same displacement.
export function mouthDelta(positions,seam,side,smile) {
  const delta=new Float32Array(positions.length);
  for(let i=0;i<positions.length;i+=3) {
    const x=side*(positions[i]+.001);
    const r2=((x-.030)/.030)**2+((positions[i+1]-1.385)/.031)**2+
      ((positions[i+2]+.153)/.038)**2;
    if(r2>=1) continue;
    const w=(1-r2)**2;
    delta[i]=side*(smile ? .003 : .001)*w;
    delta[i+1]=(smile ? .007 : -.008)*w;
  }
  for(const v of seam) delta.fill(0,3*v,3*v+3);
  return delta;
}


export function upperDelta(positions,seam,name) {
  const inner=name==="browInnerUp",down=name.startsWith("browDown");
  const cheek=name.startsWith("cheekSquint"),side=name.endsWith("Left")?-1:1;
  const delta=new Float32Array(positions.length);
  for(let i=0;i<positions.length;i+=3) {
    // Millimetres around the painted brow arch and the lower rim of the eye.
    const x=positions[i]*1000+1,y=positions[i+1]*1000,z=positions[i+2]*1000;
    const u=inner?Math.abs(x):side*x;
    const dx=inner?(u-18)/25:down?(u-24)/24:cheek?(u-43)/31:(u-44)/23;
    const dy=cheek?(y-1422)/22:(y-1464-.18*(u-20))/19;
    const dz=cheek?(z+150)/26:(z+163-.34*(u-20))/21;
    const w=Math.max(0,1-dx*dx-dy*dy-dz*dz)**2;
    if(!w) continue;
    delta[i+1]=w*(down?-.004:cheek ? .004 : .006);
    if(cheek) delta[i+2]=-w*.002;
  }
  for(const v of seam) delta.fill(0,3*v,3*v+3);
  return delta;
}

export function mouthStudy({glb,seam},expressions=false) {
  const {g,data}=geometry(glb);
  // geometry annotates images with inspection-only dimensions.
  for(const image of g.images??[]) delete image.size;
  const face=g.meshes[1],p=face.primitives[0];
  const positions=data[p.attributes.POSITION];
  const chunks=[glb.subarray(28+glb.readUInt32LE(12))];
  function add(values,width,bounds={}) {
    const byteOffset=g.buffers[0].byteLength;
    const bufferView=g.bufferViews.push({buffer:0,byteOffset,byteLength:values.byteLength,
      ...(width===3?{target:34962}:{})})-1;
    chunks.push(Buffer.from(values.buffer));
    g.buffers[0].byteLength+=values.byteLength;
    return g.accessors.push({bufferView,componentType:5126,count:values.length/width,
      type:width===3?"VEC3":"SCALAR",...bounds})-1;
  }
  const targetNames=["mouthSmileLeft","mouthSmileRight","mouthFrownLeft","mouthFrownRight"];
  if(expressions) targetNames.push("browInnerUp","browDownLeft","browDownRight",
    "browOuterUpLeft","browOuterUpRight","cheekSquintLeft","cheekSquintRight");
  face.extras={targetNames};
  face.weights=targetNames.map(()=>0);
  p.targets=targetNames.map((name,i)=>{
    const d=i>=4?upperDelta(positions,seam,name):mouthDelta(positions,seam,i%2?1:-1,i<2);
    assert(d.some(Boolean),name);
    const bound=fn=>[0,1,2].map(k=>fn(...d.filter((_,j)=>j%3===k)));
    return {POSITION:add(d,3,{min:bound(Math.min),max:bound(Math.max)})};
  });
  const input=add(new Float32Array([0,.5,1,1.5,2]),1,{min:[0],max:[2]});
  const poses=expressions ? [
    [1,0,0,0, 0,0,0,1,0,1,0],
    [1,1,0,0, 1,0,0,1,1,1,1],
    [0,0,1,1, 0,1,1,0,0,0,0]
  ] : [[1,0,0,0],[1,1,0,0],[0,0,1,1]];
  const output=add(new Float32Array([face.weights,...poses,face.weights].flat()),1);
  g.animations.push({name:expressions?"ExpressionStudy":"MouthStudy",samplers:[{input,output,interpolation:"LINEAR"}],
    channels:[{sampler:0,target:{node:g.nodes.length-1,path:"weights"}}]});
  return fixture(g,Buffer.concat(chunks));
}
