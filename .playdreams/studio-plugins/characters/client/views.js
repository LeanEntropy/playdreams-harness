// Which way a character faces and where the camera stands for a named view. Plain numbers only.
// Angle a+front puts the camera at (sin, 0, -cos): front 0 is a model that looks along -Z.
const ANGLES = {front:0,"three-quarter":Math.PI/4,left:-Math.PI/2,right:Math.PI/2,back:Math.PI};

/** 0 (-Z), Math.PI (+Z) or ±Math.PI/2 (±X), from the stronger horizontal axis of an offset. */
export function frontAngle({toe,foot,head,centre,height}) {
  // Feet point where the body does, so a short offset is enough. A head can just lean.
  for (const [a,b,least] of [[toe,foot,.02],[head,centre,.08]]) {
    if (!a || !b) continue;
    const x = a[0]-b[0], z = a[2]-b[2];
    if (Math.max(Math.abs(x),Math.abs(z))<height*least) continue;
    if (Math.abs(x)>Math.abs(z)) return x>0 ? Math.PI/2 : -Math.PI/2;
    return z>0 ? Math.PI : 0;
  }
  return 0;
}

/** `joints` are {name, parent, position} in the rest pose, with the parent's name. */
export function findFront(joints,centre,height) {
  const feet = new Map(joints.filter(j=>/foot|ankle/i.test(j.name)).map(j=>[j.name,j]));
  const toes = joints.filter(j=>/toe/i.test(j.name) && feet.has(j.parent));
  const mean = list=>list.length ? [0,1,2].map(i=>list.reduce((sum,j)=>sum+j.position[i],0)/list.length) : undefined;
  const heads = joints.filter(j=>/(?:^|[:_]|mixamorig)head$/i.test(j.name));
  return frontAngle({toe:mean(toes),foot:mean(toes.map(j=>feet.get(j.parent))),
    head:heads.length===1 ? heads[0].position : undefined,centre,height});
}

export function viewDirection(name,front) {
  const angle = ANGLES[name]+front;
  return [Math.sin(angle),0,-Math.cos(angle)];
}

/** The named view a camera offset [x, y, z] stands in, or undefined once it has been turned away. */
export function namedView([x,y,z],front) {
  const length = Math.hypot(x,y,z);
  return Object.keys(ANGLES).find(name=>{
    const [a,,b] = viewDirection(name,front);
    return Math.hypot(x/length-a,y/length,z/length-b)<.002; // about a tenth of a degree
  });
}

/** How wide and deep a box [x, y, z] looks from an angle. */
export function viewExtent([x,,z],angle) {
  const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle));
  return {width:cos*x+sin*z,depth:sin*x+cos*z};
}

/** Metres from the box centre that show all of it, with a little air around it. */
export function fitDistance({size,angle,pitch=0,fov,aspect,margin=1.15}) {
  const {width,depth} = viewExtent(size,angle), sin = Math.sin(Math.abs(pitch)), cos = Math.cos(pitch);
  const tall = size[1]*cos+depth*sin, near = depth*cos+size[1]*sin;
  return near/2+margin/2*Math.max(width/aspect,tall)/Math.tan(fov*Math.PI/360);
}

/** Where the camera stands to show the model itself: `distance` from a target `lift` above its centre.
 *  A slanted view of a long body fills the picture better than its box does.
 *  `rest` and `moving` are lists of [x, y, z, x, y, z, ...] from the centre (framing.js), `direction` is
 *  the way to the camera, `top` and `bottom` are the shares of the picture's height that a caption and
 *  buttons cover. The model at rest stays between them. Its clips only stay in the picture, and one
 *  that travels far does not make the model small. */
export function fitPoints({rest,moving=[],direction:[x,y,z],fov,aspect,top=0,bottom=0}) {
  const flat = Math.hypot(x,z), tan = Math.tan(fov*Math.PI/360)/1.03; // 1.03: a little air
  /** What one list asks for: a distance for its width, and the limits its height sets to the target. */
  function limits(points,over,under) {
    const found = {width:0,high:-Infinity,low:Infinity,over,under};
    for (let i=0; i<points.length; i+=3) {
      const [a,b,c] = [points[i],points[i+1],points[i+2]];
      const near = a*x+b*y+c*z, side = Math.abs(a*z-c*x)/flat, up = b*flat-(a*x+c*z)/flat*y;
      found.width = Math.max(found.width,near+side/aspect/tan);
      found.high = Math.max(found.high,up+near*tan*over);
      found.low = Math.min(found.low,up-near*tan*under);
    }
    return found;
  }
  const still = limits(rest,1-2*top,1-2*bottom), all = [still,limits(moving,1,1)];
  const height = (a,b)=>(a.high-b.low)/tan/(a.over+b.under);
  const least = Math.max(still.width,height(still,still));
  const distance = Math.max(least,Math.min(least*1.6,Math.max(...all.flatMap(a=>[a.width,...all.map(b=>height(a,b))]))));
  // The target may lie between these two. Best is the middle of the free part.
  const from = a=>a.high-distance*tan*a.over, to = a=>a.low+distance*tan*a.under;
  let lift = (from(still)+to(still))/2;
  for (const a of all.toReversed()) lift = Math.max(from(a),Math.min(to(a),lift));
  // `lift` so far is along the picture. The same camera, with a target straight above the centre:
  return {distance:distance-lift*y/flat,lift:lift/flat};
}
