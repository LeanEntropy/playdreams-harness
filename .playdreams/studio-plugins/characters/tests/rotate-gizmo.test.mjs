// The gizmo view against a minimal three.js stand-in: a camera on +Z looking down -Z, an
// orthographic-style ray per pointer, a target at the origin. Proves drag, exact cancel, commit and
// that dispose leaves no listener behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRotateGizmo } from "../client/rotate-gizmo.js";

class V3 { constructor(x=0,y=0,z=0){ this.x=x; this.y=y; this.z=z; } set(x,y,z){ this.x=x; this.y=y; this.z=z; return this; }
  copy(v){ return this.set(v.x,v.y,v.z); } toArray(a=[]){ a[0]=this.x; a[1]=this.y; a[2]=this.z; return a; }
  distanceTo(v){ return Math.hypot(this.x-v.x,this.y-v.y,this.z-v.z); } setScalar(s){ return this.set(s,s,s); } }
class Q { constructor(){ this.x=0; this.y=0; this.z=0; this.w=1; } fromArray(a){ [this.x,this.y,this.z,this.w]=a; return this; }
  toArray(a=[]){ a[0]=this.x; a[1]=this.y; a[2]=this.z; a[3]=this.w; return a; } identity(){ return this.fromArray([0,0,0,1]); }
  copy(q){ return this.fromArray(q.toArray()); } }
class O3 { constructor(){ this.children=[]; this.parent=null; this.position=new V3(); this.scale=new V3(1,1,1); this.quaternion=new Q();
    this.rotation={ set(){} }; }
  add(c){ c.parent=this; this.children.push(c); return this; } remove(c){ this.children=this.children.filter(x=>x!==c); c.parent=null; }
  traverse(f){ f(this); for (const c of this.children) c.traverse(f); } updateMatrixWorld(){} updateWorldMatrix(){}
  getWorldPosition(v){ return v.copy(this.position); } getWorldQuaternion(q){ return q.copy(this.quaternion); } }
const disposed=[];
class Geo { setAttribute(){} dispose(){ disposed.push(this); } }
class Mat { constructor(o){ Object.assign(this,o); } dispose(){ disposed.push(this); } }
class Line extends O3 { constructor(g,m){ super(); this.geometry=g; this.material=m; } }
const THREE={ Group:O3, LineLoop:Line, Mesh:Line, BufferGeometry:Geo, SphereGeometry:Geo, Float32BufferAttribute:class{},
  LineBasicMaterial:Mat, MeshBasicMaterial:Mat, Vector3:V3, Quaternion:Q,
  Vector2:class{ set(x,y){ this.x=x; this.y=y; } },
  Raycaster:class{ constructor(){ this.ray={ origin:new V3(), direction:new V3() }; }
    setFromCamera(n){ this.ray.origin.set(n.x,n.y,5); this.ray.direction.set(0,0,-1); } } };
const camera={ getWorldPosition:v=>v.set(0,0,5), getWorldDirection:v=>v.set(0,0,-1), getWorldQuaternion:q=>q.identity() };
function listeners() { const map=new Map(); return { map,
  addEventListener(t,f){ map.set(t,(map.get(t)??new Set()).add(f)); }, removeEventListener(t,f){ map.get(t)?.delete(f); },
  fire(t,e){ for (const f of map.get(t)??[]) f({ preventDefault(){}, stopImmediatePropagation(){}, button:0, pointerId:1, ...e }); },
  count(){ return [...map.values()].reduce((n,s)=>n+s.size,0); } }; }
// World x,y on the z=0 plane -> client pixels on a 200x200 canvas (the fake ray is straight down -Z).
const at = (x,y,e={}) => ({ clientX:(x+1)*100, clientY:(1-y)*100, ...e });

function setup() {
  const win=listeners(), dom={ ...listeners(), ownerDocument:{ defaultView:win }, getBoundingClientRect:()=>({ left:0, top:0, width:200, height:200 }) };
  const scene=new O3(), target=new O3(); scene.add(target);
  const start=[0.1,0.2,-0.3,Math.sqrt(1-0.14)]; target.quaternion.fromArray(start);
  const log=[];
  const g=createRotateGizmo({ THREE, camera, dom, target, onChange:(o,r)=>log.push(["change",r.angleDeg,[...r.axis]]),
    onCommit:(o,r)=>log.push(["commit",r.angleDeg]), onCancel:()=>log.push(["cancel"]) });
  return { g, dom, win, scene, target, start, log };
}

test("dragging the Z ring rotates; Esc restores the start quaternion exactly", () => {
  const { g, dom, win, scene, target, start, log } = setup();
  assert.equal(g.object.parent,scene,"the gizmo joins the target's scene");
  dom.fire("pointerdown",at(0.6,0)); // Z ring radius 0.6 = 5 * 0.12
  assert.equal(g.active,true);
  dom.fire("pointermove",at(0,0.6));
  assert(Math.abs(log.at(-1)[1]-90)<1e-6, JSON.stringify(log));
  assert.deepEqual(log.at(-1)[2],[0,0,1],"where rings cross, the ring facing the camera is picked");
  assert.notDeepEqual(target.quaternion.toArray(),start);
  dom.fire("pointermove",at(0.4,0.3,{ ctrlKey:true }));
  assert.equal(log.at(-1)[1]%5,0,"Ctrl snaps");
  win.fire("keydown",{ key:"Escape" });
  assert.equal(g.active,false);
  assert.deepEqual(target.quaternion.toArray(),start);
  assert.deepEqual(log.at(-1),["cancel"]);
});

test("a rotation keeps Space and the arrows from moving the clip", () => {
  const { g, dom, win, target } = setup();
  const press = key => { let stopped=false; win.fire("keydown",{ key,preventDefault(){},stopImmediatePropagation(){ stopped=true; } }); return stopped; };
  assert.equal(press(" "),false,"without one they pass through");
  dom.fire("pointerdown",at(0.6,0));
  dom.fire("pointermove",at(0,0.6));
  const during=target.quaternion.toArray();
  for (const key of [" ","ArrowLeft","ArrowRight"]) assert.equal(press(key),true,key);
  assert.equal(g.active,true);
  assert.deepEqual(target.quaternion.toArray(),during);
  win.fire("keydown",{ key:"Escape" });
  assert.equal(press("ArrowLeft"),false);
});

test("release commits; typed angle and right-click cancel; dispose removes every listener", () => {
  const { g, dom, win, target, start, log } = setup();
  dom.fire("pointerdown",at(0,0.6));
  dom.fire("pointermove",at(-0.6,0));
  dom.fire("pointerup",at(-0.6,0));
  assert.deepEqual(log.at(-1).map(v=>typeof v==="number"?Math.round(v):v),["commit",90]);
  const after=target.quaternion.toArray();
  dom.fire("pointerdown",at(0.6,0));
  for (const key of ["-","4","5"]) win.fire("keydown",{ key });
  assert.equal(log.at(-1)[1],-45);
  dom.fire("pointerdown",at(0,0,{ button:2 }));
  assert.deepEqual(target.quaternion.toArray(),after);
  assert.deepEqual(log.at(-1),["cancel"]);
  assert.notDeepEqual(after,start);
  g.dispose();
  assert.equal(dom.count()+win.count(),0);
  assert(disposed.length>=10, "geometries and materials are freed");
});
