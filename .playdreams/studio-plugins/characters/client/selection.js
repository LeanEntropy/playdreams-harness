export function ring(graph,faces,grow) {
  const next=new Set(faces);
  for (const i of faces) for (const {face} of graph[i]) if (!faces.has(face)) {
    if (grow) next.add(face);
    else next.delete(i);
  }
  return next;
}

// Shortest paths along adjacent triangle centres in bind space.
export function brush(graph,centres,start,radius,visible) {
  const distance=new Map([[start,0]]), queue=[start];
  for (const i of queue) for (const {face} of graph[i]) {
    if (!visible.has(face)) continue;
    const d=distance.get(i)+centres[i].distanceTo(centres[face]);
    if (d<=radius && d<(distance.get(face)??Infinity)) {
      distance.set(face,d);
      queue.push(face);
    }
  }
  return distance.keys();
}

export function inside(points,x,y) {
  let hit=false;
  for (let i=0,j=points.length-1;i<points.length;j=i++) {
    const [a,b]=points[i], [c,d]=points[j];
    if ((b>y)!==(d>y) && x<a+(c-a)*(y-b)/(d-b)) hit=!hit;
  }
  return hit;
}

// Scan only the polygon interior. Render-target pixels start at bottom left.
export function lasso(points,w,h,pick) {
  const faces=new Set();
  for (let y=0;y<h;y++) {
    const cuts=[];
    for (let i=0,j=points.length-1;i<points.length;j=i++) {
      const [a,b]=points[i], [c,d]=points[j];
      if ((b>y+.5)!==(d>y+.5)) cuts.push(a+(c-a)*(y+.5-b)/(d-b));
    }
    cuts.sort((a,b)=>a-b);
    for (let i=0;i<cuts.length;i+=2)
      for (let x=Math.max(0,Math.ceil(cuts[i]-.5));x<w && x+.5<cuts[i+1];x++) {
        const face=pick(x,y);
        if (face>=0) faces.add(face);
      }
  }
  return faces;
}
