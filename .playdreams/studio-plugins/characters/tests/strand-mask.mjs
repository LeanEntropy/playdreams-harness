// Disposable Hope diagnostic. Follow the hair surface from its lowest Curl
// vertex up to the tie plane, welding exact UV splits for connectivity.
export function strandFaces({positions,indices},curl) {
  const key=v=>positions.subarray(v*3,v*3+3).join();
  const byPoint=new Map();
  let seed;
  for(let i=0;i<indices.length;i+=3) {
    const tri=indices.subarray(i,i+3);
    if(!tri.every(v=>positions[v*3+1]<=1.4057 && positions[v*3+2]>.05)) continue;
    for(const v of tri) {
      const k=key(v);
      if(!byPoint.has(k)) byPoint.set(k,[]);
      byPoint.get(k).push(i);
      if(curl(v) && (seed===undefined || positions[v*3+1]<positions[seed*3+1])) seed=v;
    }
  }
  if(seed===undefined) throw Error("Missing Curl");
  const queue=new Set([key(seed)]),faces=new Set();
  for(const k of queue) for(const i of byPoint.get(k)) {
    faces.add(i/3);
    for(const v of indices.subarray(i,i+3)) queue.add(key(v));
  }
  return [...faces].sort((a,b)=>a-b);
}
