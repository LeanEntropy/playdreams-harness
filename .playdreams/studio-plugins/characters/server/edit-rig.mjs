import { centreline,strandInterior } from "../client/centreline.js";
import { hash, readJson } from "./node-compat.mjs";
export { centreline };
import { isDeepStrictEqual } from "node:util";
import { rigSettings } from "./rig-map.mjs";
import { revisionBytes } from "./library.mjs";
import { inspectExport } from "./inspect.mjs";

import { join } from "node:path";
import { read, safe } from "./draft-files.mjs";
import { topology } from "./topology.mjs";
import { region, stale } from "./selections.mjs";
import { matches } from "./schema.mjs";
const selection = readJson("schemas/selection.json");

const end=b=>20+b.readUInt32LE(12);
const document=b=>JSON.parse(b.subarray(20,end(b)));

function check(ok) { if (!ok) throw Error("Invalid chain"); }
const diff=(a,b)=>a.map((x,i)=>x-b[i]);
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);

// Project onto the closest segment, then blend between adjacent bone centres.
export function strandWeights(vertex,points) {
  let best=Infinity,along;
  for(let i=0;i<points.length-1;i++) {
    const axis=diff(points[i+1],points[i]),v=diff(vertex,points[i]);
    const t=Math.min(1,Math.max(0,dot(v,axis)/dot(axis,axis)));
    const d=diff(v,axis.map(x=>x*t));
    if(dot(d,d)<best) { best=dot(d,d); along=i+t; }
  }
  const u=Math.max(0,Math.min(points.length-2,along-0.5));
  const left=Math.floor(u),t=u-left;
  return [left,Math.fround(t*t*(3-2*t))];
}

// Walk selected edges only. Weld UV copies so a seam cannot interrupt the fade.
export function strandFade(positions,indices,faces,interior,width) {
  const nodes=new Map(),vertices=new Map(),pending=new Set();
  function node(id) {
    if(vertices.has(id)) return vertices.get(id);
    const p=Array.from(positions.subarray(3*id,3*id+3)),key=p.join();
    if(!nodes.has(key)) nodes.set(key,{p,d:width,edges:new Map()});
    const n=nodes.get(key);
    vertices.set(id,n);
    if(!interior.has(id)) { n.d=0; pending.add(n); }
    return n;
  }
  for(const f of faces) for(let k=0;k<3;k++) {
    const a=node(indices[3*f+k]),b=node(indices[3*f+(k+1)%3]);
    const length=Math.hypot(...diff(a.p,b.p));
    a.edges.set(b,length);
    b.edges.set(a,length);
  }
  // Revisit a vertex whenever another path shortens its distance to the cut.
  for(const a of pending) {
    pending.delete(a);
    for(const [b,length] of a.edges) if(a.d+length<b.d) {
      b.d=a.d+length;
      pending.add(b);
    }
  }
  return id=>vertices.get(id).d/width;
}

// Independently reconstruct the only allowed byte changes before checking the worker.
export function transfer(doc,src,rows,count) {
  const first=doc.skins[0].joints.length;
  const attrs=doc.meshes[0].primitives[0].attributes;
  check(doc.meshes.length===1 && doc.meshes[0].primitives.length===1 && attrs.JOINTS_1===undefined);
  const j=doc.accessors[attrs.JOINTS_0],w=doc.accessors[attrs.WEIGHTS_0];
  const width=j.componentType===5121?1:2;
  check(first+count<=2**(8*width) && w.componentType===5126);
  const offset=a=>{
    const view=doc.bufferViews[a.bufferView];
    check(!view.byteStride && !a.sparse && !a.min && !a.max);
    return (view.byteOffset??0)+(a.byteOffset??0);
  };
  const jo=offset(j),wo=offset(w),expected=Buffer.from(src);
  for(const [id,left,t,fade=1] of rows) {
    check(id>=0 && id<j.count && left>=0 && left<count && t>=0 && t<=1 && (!t || left+1<count));
    check(fade>0 && fade<=1);
    const pairs=[[first+left,(1-t)*fade],[first+left+1,t*fade]];
    if(fade<1) for(let k=4*id;k<4*id+4;k++)
      pairs.push([src.readUIntLE(jo+k*width,width),src.readFloatLE(wo+k*4)*(1-fade)]);
    const kept=pairs.sort((a,b)=>b[1]-a[1]).slice(0,4);
    const total=kept.reduce((sum,p)=>sum+p[1],0);
    for(let k=0;k<4;k++) {
      const [joint,weight]=kept[k]??[0,0];
      expected.writeUIntLE(weight?joint:0,jo+(4*id+k)*width,width);
      expected.writeFloatLE(weight/total,wo+(4*id+k)*4);
    }
  }
  return expected;
}

// Read each one-ring from the original streams. Coincident UV copies share a ring.
// Traverse exact bind-space edges across UV splits. Point contacts alone
// must never transmit a group's joint mask to another surface.
function filterGroups(indices,faces,key,groups,count) {
  const edges=new Map(),byFace=new Map(),byVertex=new Map(),visited=new Set();
  for(const face of faces) {
    const tri=indices.subarray(face*3,face*3+3);
    byFace.set(face,Array.from(tri,(v,i)=>{
      const edge=[key(v),key(tri[(i+1)%3])].sort().join("|");
      if(!edges.has(edge)) edges.set(edge,[]);
      const list=edges.get(edge);
      list.push(face);
      return list;
    }));
  }
  for(const {seed,keep} of groups) {
    if(!byFace.has(seed) || visited.has(seed) || keep.some(j=>j>=count)) throw Error("Invalid filter group");
    const mask=new Set(keep),queue=[seed];
    visited.add(seed);
    for(const face of queue) {
      for(const v of indices.subarray(face*3,face*3+3)) {
        if(byVertex.has(v) && byVertex.get(v)!==mask) throw Error("Groups share a vertex index");
        byVertex.set(v,mask);
      }
      for(const adjacent of byFace.get(face)) {
        if(adjacent.length>2) throw Error("Ambiguous contact edge");
        for(const next of adjacent) if(!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
  }
  return byVertex;
}

export function weightRows(doc,src,{positions,indices},faces,edit) {
  const attrs=doc.meshes[0].primitives[0].attributes,skin=doc.skins[0];
  check(doc.meshes.length===1 && doc.meshes[0].primitives.length===1 && attrs.JOINTS_1===undefined);
  const j=doc.accessors[attrs.JOINTS_0],w=doc.accessors[attrs.WEIGHTS_0];
  check(w.componentType===5126 && j.count===w.count && j.count*3===positions.length);
  const width=j.componentType===5121?1:2;
  function start(a) {
    const view=doc.bufferViews[a.bufferView];
    check(!view.byteStride && !a.sparse && !a.min && !a.max);
    return (view.byteOffset??0)+(a.byteOffset??0);
  }
  const jo=start(j),wo=start(w),binary=Buffer.from(src),rows=[];
  const interior=strandInterior(positions,indices,faces);
  if(!interior.size) throw Error("Selection has no interior");
  const target=skin.joints.map(i=>doc.nodes[i].name);
  const slot=target.indexOf(edit.bone);
  if(edit.op==="paint") check(slot>=0 && target.lastIndexOf(edit.bone)===slot && edit.strength>0 && edit.strength<=1);
  const key=id=>positions.subarray(id*3,id*3+3).join();
  const masks=edit.op==="filter"?filterGroups(indices,faces,key,edit.groups,target.length):null;
  const [floor,fade,ceiling]=edit.band??[];
  if(masks && !(floor<fade && fade<ceiling)) throw Error("Invalid filter band");
  const rings=new Map();
  if(edit.op==="smooth") for(const f of faces) {
    const tri=indices.subarray(f*3,f*3+3);
    for(const id of tri) if(interior.has(id)) {
      const p=key(id);
      if(!rings.has(p)) rings.set(p,new Set());
      for(const v of tri) rings.get(p).add(v);
    }
  }
  for(const id of interior) {
    const sums=new Map();
    const add=(joint,value)=>sums.set(joint,(sums.get(joint)??0)+value);
    const strength=edit.strength??0;
    for(const v of rings.get(key(id))??[id]) {
      for(let k=v*4;k<v*4+4;k++) add(src.readUIntLE(jo+k*width,width),src.readFloatLE(wo+k*4)*(1-strength));
    }
    if(masks) {
      const mask=masks.get(id),y=positions[3*id+1];
      if(!mask || y<=floor || y>=ceiling) continue;
      let allowed=0,removed=0;
      for(const [joint,w] of sums) {
        if(mask.has(joint)) allowed+=w;
        else removed+=w;
      }
      if(!removed) continue;
      if(!allowed) throw Error("Filter would remove all influences");
      const t=Math.min(1,(ceiling-y)/(ceiling-fade));
      for(const [joint,w] of sums) sums.set(joint,w*(1-t)+(mask.has(joint)?w/allowed*t:0));
    }
    if(strength) add(slot,strength);
    const kept=[...sums].filter(p=>p[1]>0).sort((a,b)=>b[1]-a[1] || a[0]-b[0]).slice(0,4);
    const total=kept.reduce((sum,p)=>sum+p[1],0);
    if(!(total>0)) throw Error("Zero weight");
    rows.push([id,kept]);
    for(let i=0;i<4;i++) {
      const [joint,value]=kept[i]??[0,0],k=id*4+i;
      binary.writeUIntLE(joint,jo+k*width,width);
      binary.writeFloatLE(value/total,wo+k*4);
    }
  }
  if(masks && !rows.length) throw Error("Filter has no effect");
  return {binary,rows};
}

function plan(root,id,rev,bytes,edit) {
  const dir=join(root,id,"selections");
  safe(dir);
  const raw=read(join(dir,edit.selection+".json"),32*1024*1024);
  check(hash("sha256",raw)===edit.digest);
  const record=JSON.parse(raw),topo=topology(bytes);
  check(matches(selection,record) && record.id===edit.selection && !stale(record,rev,topo));
  const tris=Buffer.from(record.faces[0].tris,"base64");
  check(tris.length%4===0);
  const faces=Array.from({length:tris.length/4},(_,i)=>tris.readUInt32LE(i*4));
  const selected=region(topo,faces);
  check(isDeepStrictEqual(selected.vertices,record.vertices));
  if(edit.op!=="chain") return {primitive:topo.primitives[0],faces};
  const ids=Buffer.from(selected.vertices[0].ids,"base64"),{positions}=topo.primitives[0];
  const vertices=Array.from({length:ids.length/4},(_,i)=>{
    const k=3*ids.readUInt32LE(i*4);
    return Array.from(positions.subarray(k,k+3));
  });
  const points=edit.points??centreline(vertices,edit.base,edit.count);
  check(points.length===edit.count+1 && points.every((p,i)=>Math.hypot(...p)<1000 &&
    (!i || Math.hypot(...diff(p,points[i-1]))>0.001)));
  if(!edit.reweight) return {...edit,points};
  const interior=strandInterior(positions,topo.primitives[0].indices,faces);
  check(interior.size);
  const length=points.slice(1).reduce((sum,p,i)=>sum+Math.hypot(...diff(p,points[i])),0);
  const fade=strandFade(positions,topo.primitives[0].indices,faces,interior,length*0.32);
  const rows=Array.from(interior,id=>[id,...strandWeights(Array.from(positions.subarray(id*3,id*3+3)),points),fade(id)]);
  return {...edit,points,rows};
}

function verifyChain(doc,actual,src,out,parent,{name,prefix,count,points,rows}) {
  const skin=doc.skins[0],old=doc.accessors[skin.inverseBindMatrices];
  const start=doc.bufferViews[old.bufferView].byteOffset??0;
  const size=64*skin.joints.length;
  check(out.length===src.length+size+64*count && src.equals(out.subarray(0,src.length)) &&
    src.subarray(start+(old.byteOffset??0),start+(old.byteOffset??0)+size).equals(out.subarray(src.length,src.length+size)));
  const bufferView=doc.bufferViews.push({buffer:0,byteOffset:src.length,byteLength:size+64*count})-1;
  skin.inverseBindMatrices=doc.accessors.push({bufferView,type:"MAT4",componentType:5126,count:skin.joints.length+count})-1;
  doc.buffers[0].byteLength=out.length;
  for (let i=0;i<count;i++) {
    const index=doc.nodes.length,{translation,rotation}=actual.nodes[index];
    check(translation?.length===3 && rotation?.length===4 && Math.abs(Math.hypot(...rotation)-1)<1e-5);
    const m=Array.from({length:16},(_,j)=>out.readFloatLE(src.length+size+64*i+4*j));
    const d=diff(points[i+1],points[i]);
    for (let j=0;j<3;j++) {
      check(Math.abs(dot([m[j],m[4+j],m[8+j]],points[i])+m[12+j])<1e-5);
      check(Math.abs(m[4*j+1]-d[j]/Math.hypot(...d))<1e-5);
    }
    (parent.children??=[]).push(index);
    skin.joints.push(index);
    parent={name:name??prefix+(i+1),translation,rotation};
    doc.nodes.push(parent);
  }
  if(rows) liftMesh(doc);
  check(isDeepStrictEqual(doc,actual));
}

function liftMesh(doc) {
  if (doc.scenes.length===1) {
    const roots=doc.scenes[0].nodes;
    const animated=new Set((doc.animations??[]).flatMap(a=>a.channels.map(c=>c.target.node)));
    for (const index of [...roots]) {
      const wrapper=doc.nodes[index];
      if (animated.has(index) || Object.keys(wrapper).some(k=>k!=="name" && k!=="children")) continue;
      const children=wrapper.children??[];
      const i=children.findIndex(child=>doc.nodes[child].skin!==undefined);
      if (children.length>1 && i>=0) roots.push(...children.splice(i,1));
    }
  }
}

// Compact node references, the joint palette and inverse binds independently of Blender.
export function removeLeaf(doc,src,node) {
  const skin=doc.skins[0],index=doc.nodes.indexOf(node),slot=skin.joints.indexOf(index);
  check(slot>=0 && skin.joints.length>1 && !node.children?.length && !doc.extensionsUsed?.length &&
    node.mesh===undefined && node.camera===undefined && node.skin===undefined &&
    doc.nodes.some(n=>n.children?.includes(index)));
  const remap=i=>{ check(i!==index); return i>index?i-1:i; };
  doc.nodes.splice(index,1);
  for(const n of doc.nodes) if(n.children) {
    n.children=n.children.filter(i=>i!==index).map(remap);
    if(!n.children.length) delete n.children;
  }
  for(const scene of doc.scenes) if(scene.nodes) scene.nodes=scene.nodes.map(remap);
  for(const a of doc.animations??[]) for(const {target} of a.channels) target.node=remap(target.node);
  if(skin.skeleton!==undefined) skin.skeleton=remap(skin.skeleton);
  skin.joints.splice(slot,1);
  skin.joints=skin.joints.map(remap);
  const out=Buffer.from(src);
  function offset(a) {
    const view=doc.bufferViews[a.bufferView];
    check(!view.byteStride && !a.sparse && !a.min && !a.max);
    return (view.byteOffset??0)+(a.byteOffset??0);
  }
  check(doc.meshes.length===1 && doc.meshes[0].primitives.length===1);
  const attrs=doc.meshes[0].primitives[0].attributes;
  check(attrs.JOINTS_1===undefined);
  const j=doc.accessors[attrs.JOINTS_0],width=j.componentType===5121?1:2;
  const start=offset(j);
  for(let k=0;k<j.count*4;k++) {
    const p=start+k*width,value=src.readUIntLE(p,width);
    check(value!==slot);
    if(value>slot) out.writeUIntLE(value-1,p,width);
  }
  const bind=doc.accessors[skin.inverseBindMatrices],base=offset(bind);
  check(bind.count===skin.joints.length+1 && bind.type==="MAT4" && bind.componentType===5126);
  src.copy(out,base+slot*64,base+(slot+1)*64,base+bind.count*64);
  bind.count--;
  return out;
}

// Change local frames without changing the bind palette or any shared animation data.
function product([x,y,z,w],[a,b,c,d]) {
  return [w*a+x*d+y*c-z*b,w*b+y*d+z*a-x*c,w*c+z*d+x*b-y*a,w*d-x*a-y*b-z*c];
}
const inverse=([x,y,z,w])=>[-x,-y,-z,w];
const rotate=(q,v)=>product(product(q,[...v,0]),inverse(q)).slice(0,3);
const unit=q=>q.map(x=>x/Math.hypot(...q));
const identity=[0,0,0,1],zero=[0,0,0];

export function reparent(doc,src,node,name) {
  const {nodes}=doc,{joints,skeleton}=doc.skins[0],index=nodes.indexOf(node);
  const parents=new Map();
  nodes.forEach((n,i)=>{
    for(const child of n.children??[]) {
      check(nodes[child] && !parents.has(child));
      parents.set(child,i);
    }
  });
  const old=parents.get(index),next=nodes.findIndex(n=>n.name===name);
  check(joints.includes(index) && index!==skeleton && joints.includes(old) && joints.includes(next) &&
    old!==next && nodes.filter(n=>n.name===name).length===1);
  function path(i) {
    const ids=[];
    while(i!==undefined) {
      check(!ids.includes(i) && i!==index);
      ids.push(i);
      i=parents.get(i);
    }
    return ids;
  }
  const a=path(old),b=path(next);
  check(a.at(-1)===b.at(-1));
  while(a.length && a.at(-1)===b.at(-1)) { a.pop(); b.pop(); }
  let q=identity,t=zero;
  for(const i of [...a,...b.reverse()]) {
    const n=nodes[i],r=unit(n.rotation??identity),p=n.translation??zero;
    check(!n.matrix && (n.scale??[]).every(x=>Math.abs(x-1)<2e-5));
    if(a.includes(i)) {
      t=rotate(r,t).map((x,k)=>x+p[k]);
      q=product(r,q);
    } else {
      t=rotate(inverse(r),diff(t,p));
      q=product(inverse(r),q);
    }
  }
  const translation=v=>rotate(q,v).map((x,i)=>x+t[i]);
  const rotation=v=>unit(product(q,v));
  check(!node.matrix);
  const rest={translation:translation(node.translation??zero),rotation:rotation(node.rotation??identity)};
  Object.assign(node,rest);
  nodes[old].children=nodes[old].children.filter(i=>i!==index);
  if(!nodes[old].children.length) delete nodes[old].children;
  (nodes[next].children??=[]).push(index);
  return rewriteTracks(doc,src,index,rest,translation,rotation);
}

// Swing local +Y to the requested direction by the shortest arc in bind space.
export function restJoint(doc,src,node,[head,tail]) {
  const skin=doc.skins[0],index=doc.nodes.indexOf(node),slot=skin.joints.indexOf(index);
  check(slot>=0 && !node.matrix && index!==skin.skeleton &&
    skin.joints.some(i=>doc.nodes[i].children?.includes(index)) &&
    (node.scale??[]).every(x=>Math.abs(x-1)<2e-5) &&
    Math.hypot(...head)<1000 && Math.hypot(...tail)<1000 && Math.hypot(...diff(tail,head))>0.001);
  const acc=doc.accessors[skin.inverseBindMatrices],view=doc.bufferViews[acc.bufferView];
  check(acc.type==="MAT4" && acc.componentType===5126 && acc.count===skin.joints.length &&
    !view.byteStride && !acc.sparse && !acc.min && !acc.max);
  const offset=(view.byteOffset??0)+(acc.byteOffset??0)+64*slot;
  const cols=Array.from({length:4},(_,i)=>zero.map((_,k)=>src.readFloatLE(offset+16*i+4*k)));
  for(let i=0;i<3;i++) for(let j=0;j<=i;j++)
    check(Math.abs(dot(cols[i],cols[j])-Number(i===j))<1e-4);
  const local=p=>cols[3].map((x,k)=>x+dot(p,cols.slice(0,3).map(c=>c[k])));
  const shift=local(head),[x,y,z]=unit(diff(local(tail),shift));
  const swing=y < -1+1e-12?[1,0,0,0]:unit([z,0,-x,1+y]);
  const delta=rotate(unit(node.rotation??identity),shift);
  const translation=v=>v.map((n,k)=>n+delta[k]);
  const rotation=v=>unit(product(v,swing));
  const rest={translation:translation(node.translation??zero),rotation:rotation(node.rotation??identity)};
  Object.assign(node,rest);
  const out=Buffer.from(src),bind=[];
  cols[3]=diff(cols[3],shift);
  for(const [i,c] of cols.entries()) {
    const column=[...rotate(inverse(swing),c),Number(i===3)];
    bind.push(...column);
    column.forEach((v,k)=>out.writeFloatLE(v,offset+16*i+4*k));
  }
  const frame=rewriteTracks(doc,out,index,rest,translation,rotation);
  // Undo the new parent frame once, at each direct child. Deeper locals stay intact.
  const children=[];
  const position=v=>rotate(inverse(swing),diff(v,shift));
  const orientation=v=>unit(product(inverse(swing),v));
  for(const child of node.children??[]) {
    const n=doc.nodes[child];
    check(skin.joints.includes(child) && !n.matrix);
    const localRest={translation:position(n.translation??zero),rotation:orientation(n.rotation??identity)};
    Object.assign(n,localRest);
    children.push({index:child,rest:localRest});
    const result=rewriteTracks(doc,frame.binary,child,localRest,position,orientation);
    frame.binary=result.binary;
    frame.tracks.push(...result.tracks);
  }
  return {...frame,bind,children};
}

function rewriteTracks(doc,src,index,rest,translation,rotation) {
  const tracks=[],chunks=[src];
  let offset=src.length;
  for(const [clip,anim] of (doc.animations??[]).entries()) for(const channel of anim.channels) {
    const {target,sampler}=channel;
    if(target.node!==index || target.path==="scale") continue;
    const s=anim.samplers[sampler],acc=doc.accessors[s.output],view=doc.bufferViews[acc.bufferView];
    const pos=target.path==="translation",size=pos?3:4;
    check((pos || target.path==="rotation") && ["STEP","LINEAR"].includes(s.interpolation??"LINEAR") &&
      anim.channels.filter(c=>c.sampler===sampler).length===1 && !acc.sparse && !view.byteStride &&
      acc.componentType===5126 && acc.type==="VEC"+size);
    const start=(view.byteOffset??0)+(acc.byteOffset??0),values=[];
    for(let i=0;i<acc.count;i++) {
      const row=Array.from({length:size},(_,k)=>src.readFloatLE(start+4*(size*i+k)));
      values.push(...(pos?translation:rotation)(row));
    }
    const chunk=Buffer.from(Float32Array.from(values).buffer);
    const bufferView=doc.bufferViews.push({buffer:0,byteOffset:offset,byteLength:chunk.length})-1;
    s.output=doc.accessors.push({bufferView,type:acc.type,componentType:5126,count:acc.count})-1;
    tracks.push({clip,sampler,values});
    chunks.push(chunk);
    offset+=chunk.length;
  }
  doc.buffers[0].byteLength=offset;
  liftMesh(doc);
  return {rest,tracks,binary:Buffer.concat(chunks)};
}

// Independently check the new track and require every original stream to survive.
export function verifyNod(doc,actual,src,out,node) {
  check(out.length===src.length+120 && src.equals(out.subarray(0,src.length)));
  const first=doc.accessors.length;
  for(const [type,offset,byteLength] of [["SCALAR",0,24],["VEC4",24,96]]) {
    const bufferView=doc.bufferViews.push({buffer:0,byteOffset:src.length+offset,byteLength})-1;
    doc.accessors.push({bufferView,type,componentType:5126,count:6,...(offset?{}:{min:[0],max:[1]})});
  }
  doc.buffers[0].byteLength=out.length;
  (doc.animations??=[]).push({name:"Nod-v1",samplers:[{input:first,output:first+1}],
    channels:[{sampler:0,target:{node,path:"rotation"}}]});
  check(isDeepStrictEqual(actual,doc));
  let world=identity;
  for(let i=node;i>=0;i=doc.nodes.findIndex(n=>n.children?.includes(i))) {
    const n=doc.nodes[i];
    check(!n.matrix && (n.scale??[]).every(s=>Math.abs(s-1)<1e-4));
    world=product(unit(n.rotation??identity),world);
  }
  const axis=rotate(inverse(world),[1,0,0]);
  const rest=unit(doc.nodes[node].rotation??identity);
  for(const [i,t] of [0,.16,.38,.5,.78,1].entries()) {
    check(out.readFloatLE(src.length+i*4)===Math.fround(t));
    const a=[0,-.04,.31,.32,-.035,0][i]/2;
    const q=product(rest,[...axis.map(x=>x*Math.sin(a)),Math.cos(a)]);
    check(q.every((x,k)=>Math.abs(x-out.readFloatLE(src.length+24+i*16+k*4))<2e-6));
  }
}

export async function computeRig(ctx,{id,rev,model,edit},signal) {
  const {bytes,sha}=await revisionBytes(ctx.paths.characters,id,rev);
  if (model!==sha) throw Error("Stale model");
  const {weights,skinned}=inspectExport(bytes);
  const expected=document(bytes),chain=edit.op==="chain",add=edit.op==="add",remove=edit.op==="remove";
  const brush=["paint","normalize","smooth","filter"].includes(edit.op);
  if (skinned!==1 || expected.skins.length!==1 || weights.unweighted || weights.overFour ||
      (weights.notNormalized && edit.op!=="normalize") || (!brush && edit.op!=="retarget" && !chain && !add && !remove && edit.op!=="rename" && edit.op!=="reparent" && edit.op!=="rest")) throw Error("Unsupported rig");
  if(edit.op==="retarget") {
    const map=await rigSettings(ctx.paths.characters,id,rev);
    check(map.mapSha===edit.mapSha && !map.quadruped &&
      map.humanoid.find(b=>b.slot==="Head")?.node===edit.node &&
      expected.skins[0].joints.includes(edit.node) && !expected.animations?.some(a=>a.name===edit.clip));
    const glb=await ctx.blenderRun("edit_rig",{glb:bytes,params:Buffer.from(JSON.stringify(edit)),signal});
    verifyNod(expected,document(glb),bytes.subarray(end(bytes)+8),glb.subarray(end(glb)+8),edit.node);
    inspectExport(glb);
    return {glb,sha256:hash("sha256",glb)};
  }
  const matches=expected.nodes.filter(n=>n.name===(chain||add?edit.parent:edit.from));
  const names=chain?Array.from({length:edit.count},(_,i)=>edit.prefix+(i+1)):remove||edit.op==="rest"||edit.op==="reparent"?[]:[add?edit.name:edit.to];
  if (!brush && (matches.length!==1 || !expected.skins[0].joints.includes(expected.nodes.indexOf(matches[0])) ||
      expected.nodes.some(n=>names.includes(n.name)))) throw Error("Missing or ambiguous bone");
  const params=chain?plan(ctx.paths.characters,id,rev,bytes,edit):{...edit};
  const src=bytes.subarray(end(bytes)+8);
  if(add) {
    check(edit.points.every(p=>Math.hypot(...p)<1000) && Math.hypot(...diff(...edit.points))>0.001);
  }
  let binary=remove?removeLeaf(expected,src,matches[0]):src;
  if(brush) {
    const {primitive,faces}=plan(ctx.paths.characters,id,rev,bytes,edit);
    const output=weightRows(expected,src,primitive,faces,edit);
    binary=output.binary;
    Object.assign(params,{rows:output.rows,reweight:true});
    liftMesh(expected);
  }
  if(edit.op==="rest") {
    const {binary:output,...frame}=restJoint(expected,src,matches[0],edit.points);
    binary=output;
    Object.assign(params,frame);
  }
  if(edit.op==="reparent") {
    const move=reparent(expected,src,matches[0],edit.parent);
    binary=move.binary;
    Object.assign(params,{rest:move.rest,tracks:move.tracks});
  }
  const glb=await ctx.blenderRun("edit_rig",{glb:bytes,params:Buffer.from(JSON.stringify(params)),signal});
  const {weights:result}=inspectExport(glb);
  check(!result.unweighted && !result.overFour && !result.notNormalized);
  if (chain || add) verifyChain(expected,document(glb),params.rows?transfer(expected,src,params.rows,edit.count):src,glb.subarray(end(glb)+8),matches[0],add?{...params,count:1}:params);
  else {
    if(edit.op==="rename") matches[0].name=edit.to;
    if (!isDeepStrictEqual(expected,document(glb)) || !binary.equals(glb.subarray(end(glb)+8)))
      throw Error("Unexpected rig changes");
  }
  return {glb,sha256:hash("sha256",glb)};
}
