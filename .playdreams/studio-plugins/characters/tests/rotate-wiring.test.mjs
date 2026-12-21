// Page wiring of the rotate gizmo: a committed gizmo rotation of a socket gives the same draft body
// as the numeric fields for the same angle, Blender keys (R, then X/Y/Z, twice for local) work, and
// cancel writes nothing. Same minimal three.js stand-in as rotate-gizmo.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { eulerDegToQuat, socketDraftBody, wireRotateGizmo } from "../client/rotate-wiring.js";

class V3 { constructor(x=0,y=0,z=0){ this.x=x; this.y=y; this.z=z; } set(x,y,z){ this.x=x; this.y=y; this.z=z; return this; }
  copy(v){ return this.set(v.x,v.y,v.z); } toArray(a=[]){ a[0]=this.x; a[1]=this.y; a[2]=this.z; return a; }
  fromArray(a){ return this.set(...a); }
  distanceTo(v){ return Math.hypot(this.x-v.x,this.y-v.y,this.z-v.z); } setScalar(s){ return this.set(s,s,s); } }
class Q { constructor(){ this.x=0; this.y=0; this.z=0; this.w=1; } fromArray(a){ [this.x,this.y,this.z,this.w]=a; return this; }
  toArray(a=[]){ a[0]=this.x; a[1]=this.y; a[2]=this.z; a[3]=this.w; return a; } identity(){ return this.fromArray([0,0,0,1]); }
  copy(q){ return this.fromArray(q.toArray()); } }
class O3 { constructor(){ this.children=[]; this.parent=null; this.position=new V3(); this.scale=new V3(1,1,1); this.quaternion=new Q();
    this.rotation={ set(){} }; }
  add(c){ c.parent=this; this.children.push(c); return this; } remove(c){ this.children=this.children.filter(x=>x!==c); c.parent=null; }
  traverse(f){ f(this); for (const c of this.children) c.traverse(f); } updateMatrixWorld(){} updateWorldMatrix(){}
  getWorldPosition(v){ return v.copy(this.position); } getWorldQuaternion(q){ return q.copy(this.quaternion); } }
class Geo { setAttribute(){} dispose(){} }
class Mat { constructor(o){ Object.assign(this,o); } dispose(){} }
class Line extends O3 { constructor(g,m){ super(); this.geometry=g; this.material=m; } }
const THREE={ Group:O3, LineLoop:Line, Mesh:Line, BufferGeometry:Geo, SphereGeometry:Geo, Float32BufferAttribute:class{},
  LineBasicMaterial:Mat, MeshBasicMaterial:Mat, Vector3:V3, Quaternion:Q,
  Vector2:class{ set(x,y){ this.x=x; this.y=y; } },
  Raycaster:class{ constructor(){ this.ray={ origin:new V3(), direction:new V3() }; }
    setFromCamera(n){ this.ray.origin.set(n.x,n.y,5); this.ray.direction.set(0,0,-1); } } };
const camera={ getWorldPosition:v=>v.set(0,0,5), getWorldDirection:v=>v.set(0,0,-1), getWorldQuaternion:q=>q.identity() };
function listeners() { const map=new Map(); return { map,
  addEventListener(t,f){ map.set(t,(map.get(t)??new Set()).add(f)); }, removeEventListener(t,f){ map.get(t)?.delete(f); },
  fire(t,e){ for (const f of [...map.get(t)??[]]) f({ preventDefault(){}, stopImmediatePropagation(){}, button:0, pointerId:1, ...e }); },
  count(){ return [...map.values()].reduce((n,s)=>n+s.size,0); } }; }
const at = (x,y,e={}) => ({ clientX:(x+1)*100, clientY:(1-y)*100, ...e });
const round = body => JSON.parse(JSON.stringify(body,(k,v)=>typeof v==="number"?Math.round(v*1e9)/1e9+0:v));
const qmul = (a,b) => [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1], a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
  a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3], a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];

// A socket panel in miniature: the numeric fields and the gizmo both edit `anchor`; Save posts
// socketDraftBody. The gizmo never saves by itself.
function socketPanel({ enabled=()=>true }={}) {
  const win=listeners(), dom={ ...listeners(), ownerDocument:{ defaultView:win }, getBoundingClientRect:()=>({ left:0, top:0, width:200, height:200 }) };
  const scene=new O3(), bone=new O3(), anchor=new O3(); scene.add(bone); bone.add(anchor);
  anchor.position.fromArray([0.01,0.02,0.03]);
  const writes=[], log=[];
  const gizmo=wireRotateGizmo({ THREE, camera, dom, target:anchor, enabled,
    onChange:()=>log.push("change"), onCommit:()=>log.push("commit"), onCancel:()=>log.push("cancel") });
  return { gizmo, dom, win, anchor, writes, log,
    fields(deg) { anchor.quaternion.fromArray(eulerDegToQuat(deg)); },
    save() { writes.push(socketDraftBody("sha256:prev",anchor)); return writes.at(-1); } };
}

test("a committed gizmo rotation saves the same draft body as the numeric fields", () => {
  const a=socketPanel();
  a.dom.fire("pointerdown",at(0.61,0.02)); // Z ring, centred on the anchor at (0.01, 0.02)
  a.dom.fire("pointermove",at(0.01,0.62));
  a.dom.fire("pointerup",at(0.01,0.62));
  assert.deepEqual(a.log.at(-1),"commit");
  assert.equal(a.writes.length,0,"a commit alone writes nothing; Save does");
  const b=socketPanel(); b.fields([0,0,90]);
  assert.deepEqual(round(a.save()),round(b.save()));
  assert.deepEqual(round(b.writes[0]),round({ previous:"sha256:prev", pos:[0.01,0.02,0.03], quat:[0,0,Math.SQRT1_2,Math.SQRT1_2] }));
});

test("R then X rotates about global X; X twice is local; typed angle and Enter commit", () => {
  const a=socketPanel();
  a.dom.fire("pointermove",at(0.3,0.3));
  a.win.fire("keydown",{ key:"r", target:{ tagName:"CANVAS" } });
  assert.equal(a.gizmo.active,true,"R starts a rotation");
  for (const key of ["x","3","0","Enter"]) a.win.fire("keydown",{ key });
  assert.equal(a.gizmo.active,false);
  const b=socketPanel(); b.fields([30,0,0]);
  assert.deepEqual(round(a.save()),round(b.save()));

  const c=socketPanel(); c.fields([0,0,90]);
  c.win.fire("keydown",{ key:"R" });
  for (const key of ["x","x","3","0","Enter"]) c.win.fire("keydown",{ key });
  const local=qmul(eulerDegToQuat([0,0,90]),eulerDegToQuat([30,0,0]));
  assert.deepEqual(round(c.save().quat),round(local),"second X press is the local axis");
});

test("cancel writes nothing and restores the start rotation exactly", () => {
  const a=socketPanel(); a.fields([10,20,30]);
  const start=a.anchor.quaternion.toArray();
  a.dom.fire("pointerdown",at(0.6,0));
  a.dom.fire("pointermove",at(0,0.6));
  a.win.fire("keydown",{ key:"Escape" });
  a.win.fire("keydown",{ key:"r" });
  for (const key of ["z","4","5"]) a.win.fire("keydown",{ key });
  assert.notDeepEqual(a.anchor.quaternion.toArray(),start);
  a.dom.fire("pointerdown",at(0,0,{ button:2 }));
  assert.deepEqual(a.anchor.quaternion.toArray(),start);
  assert.deepEqual(a.log.filter(x=>x!=="change"),["cancel","cancel"]);
  assert.equal(a.writes.length,0);
});

test("R is ignored in form fields and while the panel is closed; dispose removes every listener", () => {
  let open=false;
  const a=socketPanel({ enabled:()=>open });
  a.win.fire("keydown",{ key:"r" });
  assert.equal(a.gizmo.active,false,"panel closed");
  open=true;
  a.win.fire("keydown",{ key:"r", target:{ tagName:"INPUT" } });
  assert.equal(a.gizmo.active,false,"typing in a field");
  a.win.fire("keydown",{ key:"r", ctrlKey:true });
  assert.equal(a.gizmo.active,false,"Ctrl+R stays the browser's");
  a.gizmo.dispose();
  assert.equal(a.dom.count()+a.win.count(),0);
});

test("eulerDegToQuat matches three.js XYZ order", () => {
  const [x,y,z]=[10,20,30].map(d=>eulerDegToQuat(d===10?[10,0,0]:d===20?[0,20,0]:[0,0,30]));
  assert.deepEqual(round(eulerDegToQuat([10,20,30])),round(qmul(qmul(x,y),z)));
});
