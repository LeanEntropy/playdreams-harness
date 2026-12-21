import { geometry } from "./inspect.mjs";
import { layoutHash } from "./regions.mjs";
import { atlas } from "./bake.mjs";
import { suggest } from "./segment.mjs";

// Same restricted input and isolated decoder as the legacy tint job.
export async function suggestAtlas(ctx,bytes,signal) {
  const uvHash=layoutHash(bytes), {jpeg}=atlas(bytes);
  const mesh=atlasMesh(bytes);
  const result=await ctx.blenderRun("bake_tint",{jpeg,params:Buffer.alloc(524291),signal});
  if (!Buffer.isBuffer(result) || result.length!==33554432) throw Error("Invalid atlas decode");
  return {uvHash,mesh,...suggest(mesh,result.subarray(0,result.length/2),2048)};
}

export function atlasMesh(bytes) {
  const {g,data}=geometry(bytes);
  const nodes=g.nodes.filter(n=>n.mesh!==undefined);
  if (nodes.length!==1 || nodes[0].skin===undefined) throw Error("Expected one skinned draw");
  const p=g.meshes[0].primitives[0], a=p.attributes;
  const bones=g.skins[nodes[0].skin].joints.map(j=>g.nodes[j].name??"");
  const skin=[];
  for (let i=0;a["JOINTS_"+i]!==undefined;i++) {
    const joints=data[a["JOINTS_"+i]],weights=data[a["WEIGHTS_"+i]];
    skin.push({joints,weights,scale:weights instanceof Float32Array ? 1 : 2**(weights.BYTES_PER_ELEMENT*8)-1});
  }
  const mesh={indices:data[p.indices],positions:data[a.POSITION],uv:data[a.TEXCOORD_0],bones,skin};
  return mesh;
}

// Rasterize both classes with a half-open edge rule. Never tint disputed texels.
// Grow both classes into empty gutter space simultaneously for each padding ring.
function footprints({indices,uv},labels,label,size,visit) {
  if (labels.length*3!==indices.length || !uv.every(x=>x>=0 && x<=1)) throw Error("Invalid atlas map");
  const pixels=new Uint8Array(size*size);
  const point=i=>[uv[2*i]*size,uv[2*i+1]*size];
  const cross=([x,y],[u,v],a,b)=>(u-x)*(b-y)-(v-y)*(a-x);
  const inside=(a,b,x,y)=>{
    const d=cross(a,b,x,y);
    return d>0 || (d===0 && (a[1]<b[1] || (a[1]===b[1] && a[0]<b[0])));
  };
  let budget=64*size*size;
  labels.forEach((code,i)=>{
    let a=point(indices[3*i]),b=point(indices[3*i+1]),c=point(indices[3*i+2]);
    const area=cross(a,b,...c);
    if (!area) return;
    if (area<0) [b,c]=[c,b];
    const low=k=>Math.floor(Math.min(a[k],b[k],c[k]));
    const high=k=>Math.ceil(Math.max(a[k],b[k],c[k]));
    const x0=low(0),x1=high(0),y0=low(1),y1=high(1);
    budget-=(x1-x0)*(y1-y0);
    if (budget<0) throw Error("Excessive UV coverage");
    for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++)
      if (inside(a,b,x+.5,y+.5)&&inside(b,c,x+.5,y+.5)&&inside(c,a,x+.5,y+.5))
      {
        pixels[y*size+x]|=code===label ? 1 : 2;
        visit?.(i,y*size+x);
      }
  });
  return pixels;
}

export function tintMask(mesh,labels,label,size=2048,padding=4) {
  const pixels=footprints(mesh,labels,label,size);
  let overlaps=0;
  for (const p of pixels) if (p===3) overlaps++;
  for (let r=0;r<padding;r++) {
    const old=pixels.slice();
    for (let i=0;i<pixels.length;i++) if (!old[i])
      pixels[i]=old[i-size]|old[i+size]|(i%size ? old[i-1] : 0)|((i+1)%size ? old[i+1] : 0);
  }
  const bits=Buffer.alloc(Math.ceil(pixels.length/8));
  let texels=0;
  pixels.forEach((p,i)=>{ if (p===1) { bits[i>>3]|=1<<(i&7); texels++; } });
  return {bits,texels,overlaps};
}

export function diagnose(mesh,labels,top,hands,faces,bits,size=2048) {
  const vertices=new Set(), handVertices=new Set();
  const fingers=mesh.bones.map(name=>/thumb|index|middle|mid[0-9]|ring|pinky|little|finger/i.test(name));
  labels.forEach((code,i)=>{
    if (code!==top && code!==hands) return;
    const set=code===top?vertices:handVertices;
    for (let k=0;k<3;k++) set.add(mesh.indices[3*i+k]);
  });
  let weighted=0,shared=0,peak=0;
  for (const v of vertices) {
    if (handVertices.has(v)) shared++;
    let sum=0;
    for (const {weights,joints,scale} of mesh.skin) for (let j=v*4;j<v*4+4;j++)
      if (fingers[joints[j]]) sum+=weights[j]/scale;
    if (sum>0) weighted++;
    peak=Math.max(peak,sum);
  }
  const masked=p=>bits[p>>3]&(1<<(p&7));
  const missed=new Set();
  const pixels=footprints(mesh,labels,top,size,(i,p)=>{
    if (labels[i]===top && !masked(p)) missed.add(i);
  });
  let overlap=0,uncovered=0,spill=0,total=0;
  pixels.forEach((code,p)=>{
    if (code===3) overlap++;
    if (code===1) {
      total++;
      if (!masked(p)) uncovered++;
    }
    if (code===2 && masked(p)) spill++;
  });
  return {weighted,shared,peak,vertices:vertices.size,total,uncovered,spill,overlap,
    missed:missed.size,selectedMissing:faces.filter(i=>labels[i]!==top).length,
    selectedMissed:faces.filter(i=>missed.has(i)).length};
}
