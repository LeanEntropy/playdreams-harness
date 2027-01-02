// seg-1. Pure face-order operations on one indexed, skinned atlas.
const ids=["hair","head","top","hands","trousers","socks","boots"];
export const elements=ids.map((id,label)=>({id,label,name:id[0].toUpperCase()+id.slice(1)}));

function lab(r,g,b) {
  const linear=x=>x<=10.31475 ? x/3294.6 : ((x/255+.055)/1.055)**2.4;
  const f=x=>x>216/24389 ? Math.cbrt(x) : (841/108)*x+4/29;
  r=linear(r); g=linear(g); b=linear(b);
  const x=f((.4124564*r+.3575761*g+.1804375*b)/.95047);
  const y=f(.2126729*r+.7151522*g+.072175*b);
  const z=f((.0193339*r+.119192*g+.9503041*b)/1.08883);
  return [116*y-16,500*(x-y),200*(y-z)];
}
const delta=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);

// Deterministic farthest-first seeds, then Lloyd iterations in D65 Lab.
function cluster(colors) {
  const groups=new Uint8Array(colors.length), centers=[colors[0]];
  const nearest=new Float64Array(colors.length).fill(Infinity);
  while (centers.length<8) {
    let far=0;
    colors.forEach((c,i)=>{
      nearest[i]=Math.min(nearest[i],delta(c,centers.at(-1)));
      if (nearest[i]>nearest[far]) far=i;
    });
    if (!nearest[far]) break;
    centers.push(colors[far]);
  }
  for (let pass=0;pass<12;pass++) {
    const sums=centers.map(()=>[0,0,0,0]);
    let changed=false;
    colors.forEach((c,i)=>{
      let best=Infinity, k=0;
      centers.forEach((center,j)=>{
        const d=delta(c,center);
        if (d<best) { best=d; k=j; }
      });
      if (groups[i]!==k) changed=true;
      groups[i]=k;
      for (let j=0;j<3;j++) sums[k][j]+=c[j];
      sums[k][3]++;
    });
    sums.forEach(([x,y,z,n],k)=>{ if (n) centers[k]=[x/n,y/n,z/n]; });
    if (!changed) break;
  }
  return {groups,centers};
}

// Only opposite, two-incident edges. Never quantize positions or change vertex IDs.
export function adjacency({positions,indices,uv},visitEdge) {
  const keys=new Map(), edges=new Map();
  const vertex=Array.from({length:positions.length/3},(_,i)=>{
    const key=positions[3*i]+","+positions[3*i+1]+","+positions[3*i+2];
    if (!keys.has(key)) keys.set(key,keys.size);
    return keys.get(key);
  });
  const graph=Array.from({length:indices.length/3},()=>[]);
  const same=(i,j)=>uv[2*i]===uv[2*j] && uv[2*i+1]===uv[2*j+1];
  graph.forEach((_,face)=>{
    for (let k=0;k<3;k++) {
      const i=indices[3*face+k], j=indices[3*face+(k+1)%3];
      const a=vertex[i], b=vertex[j];
      if (a===b) continue;
      const key=Math.min(a,b)*vertex.length+Math.max(a,b);
      if (!edges.has(key)) edges.set(key,[]);
      edges.get(key).push({face,i,j});
    }
  });
  for (const edge of edges.values()) {
    visitEdge?.(edge,vertex);
    if (edge.length!==2) continue;
    const [a,b]=edge;
    if (a.face===b.face || vertex[a.i]!==vertex[b.j]) continue;
    const seam=!same(a.i,b.j)||!same(a.j,b.i);
    graph[a.face].push({face:b.face,seam});
    graph[b.face].push({face:a.face,seam});
  }
  return graph;
}

export function flood(graph,groups,start) {
  const faces=new Set([start]);
  for (const i of faces) for (const {face} of graph[i])
    if (groups[face]===groups[start]) faces.add(face);
  return [...faces];
}

// Priors for a clothed biped. Anatomy constrains likely regions, colour chooses the cut.
function prior(name) {
  if (/curl|tie|hair/i.test(name)) return [0];
  if (/head|facial|eye/i.test(name)) return [0,1];
  if (/neck/i.test(name)) return [1,2];
  if (/hand|finger|thumb|index|mid|pinky|ring/i.test(name)) return [3];
  if (/foot|toe/i.test(name)) return [6];
  if (/calf|shin|lowerleg/i.test(name)) return [4,5,6];
  if (/thigh|knee|leg/i.test(name)) return [4];
  if (/hip|pelvis|waist/i.test(name)) return [2,4];
  if (/spine|arm|elbow|clavicle|shoulder|chest/i.test(name)) return [2];
  return [];
}
// seg-1 colour priors, two samples per element. Projects replace them in Settings.
export const DEFAULT_PARTS_PALETTE=Object.freeze([
  ["hair","#6f2f11"],["hair","#97481e"],["head","#dc8f62"],["head","#b26844"],
  ["top","#ddb991"],["top","#9d7a53"],["hands","#da8656"],["hands","#a8552d"],
  ["trousers","#6d5d39"],["trousers","#4e4529"],["socks","#b25121"],["socks","#984118"],
  ["boots","#6e4526"],["boots","#492e19"]
].map(([part,hex])=>Object.freeze({part,hex})));
function palettePriors(palette) {
  return ids.map(id=>palette.filter(row=>row.part===id && /^#[0-9a-f]{6}$/.test(row.hex))
    .map(({hex})=>lab(...[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)))));
}

export function suggest(mesh,rgba,size,palette=DEFAULT_PARTS_PALETTE) {
  const swatches=palettePriors(palette);
  const {indices,uv,skin,bones}=mesh;
  if (rgba.length!==size*size*4 || !uv.every(x=>x>=0 && x<=1)) throw Error("Expected one unit atlas");
  const graph=adjacency(mesh), priors=bones.map(prior);
  const unary=[], colors=graph.map((_,i)=>{
    const scores=new Float64Array(ids.length), rgb=[0,0,0];
    const v=indices.subarray(3*i,3*i+3);
    for (const j of v) {
      for (const {joints,weights,scale} of skin) for (let k=4*j;k<4*j+4;k++)
        for (const label of priors[joints[k]]) scores[label]+=4*weights[k]/(3*scale);
      // Three interior quadrature points, avoiding texels across UV borders.
      const pixel=d=>Math.min(size-1,Math.floor(size*(3*uv[2*j+d]+
        uv[2*v[0]+d]+uv[2*v[1]+d]+uv[2*v[2]+d])/6));
      const pos=4*(pixel(1)*size+pixel(0));
      for (let k=0;k<3;k++) rgb[k]+=rgba[pos+k]/3;
    }
    unary.push(scores);
    return lab(...rgb);
  });
  const {groups,centers}=cluster(colors);
  const labels=new Uint8Array(graph.length), confidence=new Float32Array(graph.length);
  graph.forEach((edges,i)=>{
    const color=colors[i].map((x,k)=>.72*x+.28*centers[groups[i]][k]);
    swatches.forEach((palette,k)=>{
      unary[i][k]-=palette.length ? Math.min(3.5,Math.min(...palette.map(c=>delta(c,color)))/9) : 3.5;
    });
    for (const edge of edges)
      edge.weight=(edge.seam?.84:.85)*Math.exp(-delta(colors[i],colors[edge.face])/15);
  });
  // Iterated conditional modes, starting with unary labels. Alternate traversal order.
  for (let pass=0;pass<=10;pass++) {
    let changes=0;
    for (let f=0;f<graph.length;f++) {
      const i=pass%2 ? graph.length-1-f : f;
      const scores=unary[i].slice();
      if (pass) for (const {face,weight} of graph[i]) scores[labels[face]]+=weight;
      const max=Math.max(...scores), winner=scores.indexOf(max);
      scores[winner]=-Infinity;
      confidence[i]=1-Math.exp(-(max-Math.max(...scores))/2);
      if (labels[i]!==winner) changes++;
      labels[i]=winner;
    }
    if (pass && !changes) break;
  }
  const summary=elements.map(({id,label})=>{
    let count=0,sum=0;
    labels.forEach((k,i)=>{ if (k===label) { count++; sum+=confidence[i]; } });
    return {id,count,confidence:count ? sum/count : null};
  });
  const cream=colors.map(c=>swatches[ids.indexOf("top")].some(sample=>delta(sample,c)<=10));
  return {cream,labels,confidence,summary,graph,groups,elements:structuredClone(elements),
    suggestedBy:{version:"seg-1",colorClusters:centers.length,weights:true,uvIslands:"tiebreak"}};
}

// Accepted labels use stable element IDs, even after a palette reorder.
export function agreement(suggestion,accepted) {
  const {graph,labels,elements}=suggestion;
  if (accepted.labels.length!==graph.length) throw Error("Face count mismatch");
  const names=new Map(accepted.elements.map(e=>[e.label,e.id]));
  const predicted=Array.from(labels,k=>elements[k].id);
  const truth=Array.from(accepted.labels,k=>names.get(k));
  const counts=new Map();
  let matches=0;
  truth.forEach((id,i)=>{
    if (!id) throw Error("Unknown accepted label");
    if (!counts.has(id)) counts.set(id,{id,total:0,correct:0});
    const row=counts.get(id);
    row.total++;
    if (predicted[i]===id) { row.correct++; matches++; }
  });
  // Multi-source BFS from both sides of every accepted cut.
  const rings=new Int32Array(graph.length).fill(-1), queue=[];
  const boundary=(map,i)=>graph[i].some(({face})=>map[face]!==map[i]);
  graph.forEach((_,i)=>{ if (boundary(truth,i)) { rings[i]=0; queue.push(i); } });
  for (const i of queue) for (const {face} of graph[i]) if (rings[face]<0) {
    rings[face]=rings[i]+1;
    queue.push(face);
  }
  let total=0,exact=0,unreachable=0,sum=0;
  graph.forEach((_,i)=>{
    if (!boundary(predicted,i)) return;
    total++;
    if (!rings[i]) exact++;
    if (rings[i]<0) unreachable++; else sum+=rings[i];
  });
  return {accuracy:matches/graph.length,perElement:[...counts.values()].map(r=>({...r,accuracy:r.correct/r.total})),
    boundary:{accepted:queue.filter(i=>!rings[i]).length,predicted:total,exact,unreachable,
      meanRings:total>unreachable ? sum/(total-unreachable) : null}};
}
