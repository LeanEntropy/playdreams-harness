function check(ok) { if (!ok) throw Error("Invalid chain"); }
const diff=(a,b)=>a.map((x,i)=>x-b[i]);
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);

// Slice the strand along its base-to-tip direction. Average cross sections
// and retain the full projected length even at the two end caps.
export function centreline(vertices,base,count) {
  const delta=vertices.map(p=>diff(p,base));
  const axis=delta.reduce((a,b)=>dot(a,a)>dot(b,b)?a:b);
  const length=Math.hypot(...axis);
  check(length>0.001*count);
  const unit=axis.map(x=>x/length);
  const start=delta.reduce((min,d)=>Math.min(min,dot(d,unit)),length);
  const span=length-start;
  check(span>0.001*count);
  const slices=Array.from({length:count+1},()=>[]);
  for (const d of delta) {
    const offset=dot(d,unit);
    const i=Math.max(0,Math.min(count,Math.round((offset-start)*count/span)));
    slices[i].push(d.map((x,j)=>x-unit[j]*offset));
  }
  return slices.map((slice,i)=>{
    check(slice.length);
    return base.map((x,j)=>x+unit[j]*(start+span*i/count)+slice.reduce((s,v)=>s+v[j],0)/slice.length);
  });
}

// Leave the entire cut fixed, including duplicate positions at UV seams.
export function strandInterior(positions,indices,faces) {
  const selected=new Uint8Array(indices.length/3),ids=new Set(),outside=new Set();
  const key=v=>positions.subarray(3*v,3*v+3).join();
  for(const f of faces) selected[f]=1;
  for(let i=0;i<indices.length;i++) {
    const v=indices[i];
    if(selected[Math.floor(i/3)]) ids.add(v);
    else outside.add(key(v));
  }
  for(const v of ids) if(outside.has(key(v))) ids.delete(v);
  return ids;
}
