// Blender-style rotation gizmo maths. Pure: no three.js, no DOM, testable under Node.
// Vectors are [x,y,z], quaternions [x,y,z,w]. A ray is { origin, dir } with a unit dir.
// gizmo: { center, radius, viewDir (unit, camera -> centre), orientation? (world quat of the
//   target, used for local space), space? ("global" default), tolerance? (default radius*0.08) }.
// Rings: X red, Y green, Z blue (front halves only, as Blender draws them), a white view ring at
// VIEW_RING x radius facing the camera, and an inner trackball sphere.
// Pointer moves allocate nothing: scratch lives here and dragRotation fills params.out when given.
export const VIEW_RING = 1.2;
export const RING_COLORS = { x:0xff3352, y:0x8bdc00, z:0x2890ff, view:0xffffff, trackball:0xffffff };
const SAMPLES = 96, COS = new Float64Array(SAMPLES), SIN = new Float64Array(SAMPLES);
for (let i=0;i<SAMPLES;i++) { COS[i]=Math.cos(i*2*Math.PI/SAMPLES); SIN[i]=Math.sin(i*2*Math.PI/SAMPLES); }
const BASIS = { x:[1,0,0], y:[0,1,0], z:[0,0,1] };
const A=[0,0,0], U=[0,0,0], W=[0,0,0], P=[0,0,0], H0=[0,0,0], H1=[0,0,0], N=[0,0,0], Q=[0,0,0,1];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function cross(a,b,o) { const x=a[1]*b[2]-a[2]*b[1], y=a[2]*b[0]-a[0]*b[2], z=a[0]*b[1]-a[1]*b[0]; o[0]=x; o[1]=y; o[2]=z; return o; }
function norm(v) { const l=Math.hypot(v[0],v[1],v[2]); if (l>0) { v[0]/=l; v[1]/=l; v[2]/=l; } return v; }
// Rotate v by unit quaternion q into o (o may be v).
function rotate(q,v,o) {
  const [x,y,z,w]=q, tx=2*(y*v[2]-z*v[1]), ty=2*(z*v[0]-x*v[2]), tz=2*(x*v[1]-y*v[0]);
  o[0]=v[0]+w*tx+y*tz-z*ty; o[1]=v[1]+w*ty+z*tx-x*tz; o[2]=v[2]+w*tz+x*ty-y*tx; return o;
}
// Hamilton product a*b into o (o may alias a or b).
function mul(a,b,o) {
  const x=a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1], y=a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0];
  const z=a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3], w=a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2];
  o[0]=x; o[1]=y; o[2]=z; o[3]=w; return o;
}
export function axisAngleQuat(axis,deg,out=[0,0,0,1]) {
  const h=deg*Math.PI/360, s=Math.sin(h);
  out[0]=axis[0]*s; out[1]=axis[1]*s; out[2]=axis[2]*s; out[3]=Math.cos(h); return out;
}
// World-space axis of an axis ring; space "local" turns it by gizmo.orientation.
export function ringAxis(ring,gizmo,space=gizmo.space??"global",out=[0,0,0]) {
  const b=BASIS[ring];
  if (!b) throw new Error("not an axis ring: "+ring);
  out[0]=b[0]; out[1]=b[1]; out[2]=b[2];
  return space==="local" && gizmo.orientation ? rotate(gizmo.orientation,out,out) : out;
}
// Ray hit on the plane through the centre with normal n, relative to the centre. False if parallel.
function hitPlane(ray,c,n,o) {
  const d=dot(ray.dir,n);
  if (Math.abs(d)<1e-9) return false;
  const t=((c[0]-ray.origin[0])*n[0]+(c[1]-ray.origin[1])*n[1]+(c[2]-ray.origin[2])*n[2])/d;
  for (let i=0;i<3;i++) o[i]=ray.origin[i]+ray.dir[i]*t-c[i];
  return true;
}
export function pickRing(ray,gizmo) {
  const c=gizmo.center, r=gizmo.radius, tol=gizmo.tolerance??r*0.08, v=gizmo.viewDir;
  let best=null, bestDist=tol, bestFacing=-1;
  for (const ring of ["x","y","z"]) {
    ringAxis(ring,gizmo,undefined,A);
    const facing=Math.abs(dot(A,v)), tie=1e-6*r; // where rings cross, the one facing the camera wins
    // U, W span the ring plane.
    cross(A,Math.abs(A[0])<0.9?BASIS.x:BASIS.y,U); norm(U); cross(A,U,W);
    for (let i=0;i<SAMPLES;i++) {
      for (let k=0;k<3;k++) P[k]=(U[k]*COS[i]+W[k]*SIN[i])*r;
      if (dot(P,v)>1e-9*r) continue; // back half: hidden
      for (let k=0;k<3;k++) P[k]+=c[k]-ray.origin[k];
      const t=dot(P,ray.dir);
      const dist=Math.hypot(P[0]-ray.dir[0]*t,P[1]-ray.dir[1]*t,P[2]-ray.dir[2]*t);
      if (dist<bestDist-tie || (dist<=bestDist+tie && dist<=tol && facing>bestFacing)) { bestDist=dist; best=ring; bestFacing=facing; }
    }
  }
  if (best) return best;
  if (!hitPlane(ray,c,v,H0)) return null;
  const d=Math.hypot(H0[0],H0[1],H0[2]);
  if (Math.abs(d-r*VIEW_RING)<=tol) return "view";
  return d<r-tol ? "trackball" : null;
}
// Signed angle (radians) from a to b about the unit axis n, both measured in the plane normal to n.
const angleAbout = (a,b,n) => Math.atan2(dot(cross(a,b,N),n),dot(a,b));
export function dragRotation({ ring, start, current, gizmo, space=gizmo.space??"global", snapDeg, precise, out }) {
  out??={ axis:[0,0,0], angleDeg:0, quat:[0,0,0,1] };
  const c=gizmo.center, v=gizmo.viewDir, axis=out.axis;
  // T points from the centre toward the camera.
  const T=U; T[0]=-v[0]; T[1]=-v[1]; T[2]=-v[2];
  let rad=0;
  if (ring==="trackball") {
    hitPlane(start,c,T,H0); hitPlane(current,c,T,H1);
    for (let k=0;k<3;k++) H1[k]-=H0[k];
    const len=Math.hypot(H1[0],H1[1],H1[2]);
    if (len>0) { cross(T,H1,axis); norm(axis); rad=len/gizmo.radius; } else { axis[0]=1; axis[1]=0; axis[2]=0; }
  } else if (ring==="view") {
    axis[0]=T[0]; axis[1]=T[1]; axis[2]=T[2];
    hitPlane(start,c,T,H0); hitPlane(current,c,T,H1); rad=angleAbout(H0,H1,T);
  } else {
    ringAxis(ring,gizmo,space,axis);
    const facing=dot(axis,T);
    if (Math.abs(facing)>=0.25 && hitPlane(start,c,axis,H0) && hitPlane(current,c,axis,H1)) rad=angleAbout(H0,H1,axis);
    else { // edge-on: follow the pointer's angle around the centre on screen
      hitPlane(start,c,T,H0); hitPlane(current,c,T,H1); rad=angleAbout(H0,H1,T)*(facing<0?-1:1);
    }
  }
  let deg=rad*180/Math.PI;
  if (precise) deg*=0.1;
  if (snapDeg>0) deg=Math.round(deg/snapDeg)*snapDeg+0;
  out.angleDeg=deg;
  axisAngleQuat(axis,deg,out.quat);
  return out;
}
// Typed angle input ("-45", "12.5"). state is the live drag; null keeps the pointer's angle.
export function applyTyped(state,text) {
  const s=String(text??"").trim();
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const angleDeg=Number(s);
  return Number.isFinite(angleDeg) ? { angleDeg } : null;
}
// One drag. apply(delta) turns the start local rotation by a world-space delta under the parent's
// world rotation: local' = parent^-1 * delta * parent * start. cancel() hands back the exact start.
export function beginRotation(startLocal,parentWorld=[0,0,0,1]) {
  const start=[...startLocal], parent=[...parentWorld], inv=[-parent[0],-parent[1],-parent[2],parent[3]];
  return {
    apply(delta,out=[0,0,0,1]) { mul(inv,delta,Q); mul(Q,parent,Q); return mul(Q,start,out); },
    cancel(out=[0,0,0,1]) { out[0]=start[0]; out[1]=start[1]; out[2]=start[2]; out[3]=start[3]; return out; },
  };
}
