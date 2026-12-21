import { test } from "node:test";
import assert from "node:assert/strict";
import { pickRing, dragRotation, applyTyped, axisAngleQuat, ringAxis, beginRotation } from "../client/rotate-core.js";

const D = Math.PI/180;
const near = (a,b,eps=1e-6,msg) => a.forEach((v,i)=>assert(Math.abs(v-b[i])<=eps,`${msg??""} [${a}] vs [${b}]`));
// Same rotation either sign of the quaternion.
const sameRot = (a,b,eps=1e-6) => { const s=Math.sign(a[3]*b[3]+a[0]*b[0]+a[1]*b[1]+a[2]*b[2])||1; near(a,b.map(v=>v*s),eps); };
const qa = (axis,deg) => { const h=deg*D/2, s=Math.sin(h); return [axis[0]*s,axis[1]*s,axis[2]*s,Math.cos(h)]; };
// A camera at `eye` looking at the origin; ray through a point on the plane through the origin.
const rayTo = (eye,p) => { const d=p.map((v,i)=>v-eye[i]), l=Math.hypot(...d); return { origin:eye, dir:d.map(v=>v/l) }; };
const gizmoFrom = (eye,extra={}) => { const l=Math.hypot(...eye); return { center:[0,0,0], radius:1, viewDir:eye.map(v=>-v/l), ...extra }; };

test("each ring, the view ring and the trackball are picked from a known ray", () => {
  // Oblique camera so all three axis rings show their front halves.
  const eye=[6,5,7], g=gizmoFrom(eye);
  const n=g.viewDir.map(v=>-v); // toward the camera
  // Front-most point of each axis ring: the circle point closest to the camera.
  const front = a => { const p=n.map((v,i)=>v-a[i]*(n[0]*a[0]+n[1]*a[1]+n[2]*a[2])), l=Math.hypot(...p); return p.map(v=>v/l); };
  assert.equal(pickRing(rayTo(eye,front([1,0,0])),g),"x");
  assert.equal(pickRing(rayTo(eye,front([0,1,0])),g),"y");
  assert.equal(pickRing(rayTo(eye,front([0,0,1])),g),"z");
  // View ring: radius 1.2 in the plane facing the camera, away from every axis ring.
  const u=[n[1],-n[0],0].map(v=>v/Math.hypot(n[0],n[1]));
  assert.equal(pickRing({ origin:u.map((v,i)=>v*1.2+n[i]*5), dir:g.viewDir },g),"view");
  // Trackball: straight through the centre misses every ring.
  assert.equal(pickRing(rayTo(eye,[0,0,0]),g),"trackball");
  // Far outside: nothing.
  assert.equal(pickRing({ origin:[5,0,0].map((v,i)=>v+eye[i]), dir:g.viewDir },g),null);
  // Back halves are hidden: a ray onto the far side of the X ring does not pick X.
  const back=front([1,0,0]).map(v=>-v), r=rayTo(eye,back);
  assert.notEqual(pickRing(r,g),"x");
});

test("a 90 degree drag on the X ring gives the expected quaternion", () => {
  const eye=[5,0,0], g=gizmoFrom(eye); // looking down -X: the X ring faces the camera
  const res=dragRotation({ ring:"x", start:rayTo(eye,[0,1,0]), current:rayTo(eye,[0,0,1]), gizmo:g, space:"global" });
  assert(Math.abs(res.angleDeg-90)<1e-6, String(res.angleDeg));
  near(res.axis,[1,0,0]);
  sameRot(res.quat,qa([1,0,0],90));
  // Edge-on view of the X ring (camera on +Z) still rotates about X, following the pointer.
  const e2=[0,0,5], g2=gizmoFrom(e2);
  const r2=dragRotation({ ring:"x", start:rayTo(e2,[0,1,0]), current:rayTo(e2,[-1,0,0]), gizmo:g2, space:"global" });
  assert(Math.abs(Math.abs(r2.angleDeg)-90)<1e-6, String(r2.angleDeg));
  sameRot(r2.quat,qa([1,0,0],r2.angleDeg));
});

test("Ctrl snaps to 5 degree steps; Shift scales by 0.1", () => {
  const eye=[0,0,5], g=gizmoFrom(eye), c=[Math.cos(37*D),Math.sin(37*D),0];
  const base={ ring:"z", start:rayTo(eye,[1,0,0]), current:rayTo(eye,c), gizmo:g, space:"global" };
  assert(Math.abs(dragRotation(base).angleDeg-37)<1e-6);
  assert.equal(dragRotation({ ...base, snapDeg:5 }).angleDeg,35);
  assert(Math.abs(dragRotation({ ...base, precise:true }).angleDeg-3.7)<1e-6);
  sameRot(dragRotation({ ...base, snapDeg:5 }).quat,qa([0,0,1],35));
});

test("local and global differ on a rotated parent", () => {
  const eye=[4,3,5];
  const parent=qa([0,0,1],90);
  const g=gizmoFrom(eye,{ orientation:parent });
  near(ringAxis("x",g,"global"),[1,0,0]);
  near(ringAxis("x",g,"local"),[0,1,0]);
  const args={ ring:"x", start:rayTo(eye,[0,0.6,0.8]), current:rayTo(eye,[0.3,0.2,0.9]), gizmo:g };
  const gl=dragRotation({ ...args, space:"global" }), lo=dragRotation({ ...args, space:"local" });
  near(gl.axis,[1,0,0]); near(lo.axis,[0,1,0]);
  assert.notDeepEqual(gl.quat.map(v=>v.toFixed(6)),lo.quat.map(v=>v.toFixed(6)));
  // pickRing follows the gizmo's space: in local the "x" ring lies where global "y" does.
  const loc={ ...g, space:"local" }, front=[0,0,0];
  const n=eye.map(v=>v/Math.hypot(...eye)), a=[0,1,0];
  const p=n.map((v,i)=>v-a[i]*n[1]), l=Math.hypot(...p);
  p.forEach((v,i)=>{ front[i]=v/l; });
  assert.equal(pickRing(rayTo(eye,front),loc),"x");
  assert.equal(pickRing(rayTo(eye,front),g),"y");
});

test("a session previews in the parent frame and cancel restores exactly", () => {
  const start=[0.1234567890123,-0.4,0.3,Math.sqrt(1-0.1234567890123**2-0.16-0.09)];
  const parent=qa([0,0,1],90);
  const s=beginRotation(start,parent);
  const out=[0,0,0,1];
  // Rotating about world X under a parent turned 90 degrees about Z is rotating about local -Y.
  s.apply(qa([1,0,0],30),out);
  const pinv=[-parent[0],-parent[1],-parent[2],parent[3]];
  const mul=(a,b)=>[a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];
  sameRot(out,mul(mul(mul(pinv,qa([1,0,0],30)),parent),start));
  for (let i=1;i<50;i++) s.apply(qa([Math.sin(i),Math.cos(i),0.3].map((v,_,a)=>v/Math.hypot(...a)),i*7.3),out);
  assert.deepEqual(s.cancel(out),start);
  assert.notEqual(s.cancel(),start,"cancel hands back a copy, never the caller's array");
  start[0]=9;
  assert.notEqual(s.cancel()[0],9,"the session keeps its own copy of the start");
});

test("typed angles", () => {
  assert.deepEqual(applyTyped({},"-45"),{ angleDeg:-45 });
  assert.deepEqual(applyTyped({},"12.5"),{ angleDeg:12.5 });
  assert.deepEqual(applyTyped({}," 90 "),{ angleDeg:90 });
  for (const bad of ["","-","abc","1e999","4-5","Infinity","NaN","1..2"]) assert.equal(applyTyped({},bad),null,bad);
  sameRot(axisAngleQuat([0,1,0],-45),qa([0,1,0],-45));
});

test("pointer moves reuse the caller's output", () => {
  const eye=[0,0,5], g=gizmoFrom(eye), out={ axis:[0,0,0], angleDeg:0, quat:[0,0,0,1] };
  const params={ ring:"z", start:rayTo(eye,[1,0,0]), current:rayTo(eye,[0,1,0]), gizmo:g, space:"global", out };
  assert.equal(dragRotation(params),out);
  const axis=out.axis, quat=out.quat;
  params.current=rayTo(eye,[-1,0.01,0]);
  dragRotation(params);
  assert.equal(out.axis,axis); assert.equal(out.quat,quat);
  assert(Math.abs(out.angleDeg-179.427)<0.01, String(out.angleDeg));
  // The trackball rolls the front of the sphere with the pointer.
  const tb=dragRotation({ ring:"trackball", start:rayTo(eye,[0,0,0]), current:rayTo(eye,[0.5,0,0]), gizmo:g, space:"global" });
  near(tb.axis,[0,1,0]); assert(Math.abs(tb.angleDeg-0.5/D)<1e-6);
});
