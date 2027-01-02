// Spring solver reference for the engine ports (Unity CharacterSpring, fixtures/spring-reference.json).
// Runs client/spring.js on the fox tail under a fixed root motion. Node has no three.js here, so
// threeMath() reproduces the three 0.187.0 formulas the solver touches (Vector3, Quaternion,
// Matrix4 compose/decompose, Object3D world transforms). `round` is applied to every result:
// identity runs in doubles, Math.fround emulates a float32 engine.
// `node tests/spring-reference.mjs --write` rewrites the fixture and the Unity test copy.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strandSpring } from "../client/spring.js";

const here = p => fileURLToPath(new URL(p, import.meta.url));
export const FIXTURE = here("../fixtures/spring-reference.json");
export const UNITY_COPY = here("../engines/unity/com.playdreams.characters/Tests/EditMode/SpringReference.json");
const HZ = 120, TIMES = [0.25, 0.5, 1, 2];
const CHAIN = ["Tail1","Tail2","Tail3","Tail4","Tail5","Tail6","Tail7","Tail8"];
// Fixed root motion: sway, bob and surge plus a yaw swing, all periodic in 2 s.
export const MOTION = { root:"RootNode", amplitude:[0.2,0.05,0.1], frequency:[1.5,3,0.75], yawDeg:30, yawFrequency:1 };

export function threeMath(round = x => x) {
  const r = round;
  class Vector3 {
    constructor(x=0,y=0,z=0) { this.x=r(x); this.y=r(y); this.z=r(z); }
    set(x,y,z) { this.x=r(x); this.y=r(y); this.z=r(z); return this; }
    copy(v) { return this.set(v.x,v.y,v.z); }
    clone() { return new Vector3(this.x,this.y,this.z); }
    fromArray(a) { return this.set(a[0],a[1],a[2]); }
    add(v) { return this.set(this.x+v.x,this.y+v.y,this.z+v.z); }
    sub(v) { return this.set(this.x-v.x,this.y-v.y,this.z-v.z); }
    subVectors(a,b) { return this.set(a.x-b.x,a.y-b.y,a.z-b.z); }
    multiplyScalar(s) { return this.set(this.x*s,this.y*s,this.z*s); }
    addScaledVector(v,s) { return this.set(this.x+v.x*s,this.y+v.y*s,this.z+v.z*s); }
    lerp(v,a) { return this.set(this.x+(v.x-this.x)*a,this.y+(v.y-this.y)*a,this.z+(v.z-this.z)*a); }
    dot(v) { return r(this.x*v.x+this.y*v.y+this.z*v.z); }
    lengthSq() { return r(this.x*this.x+this.y*this.y+this.z*this.z); }
    length() { return r(Math.sqrt(this.x*this.x+this.y*this.y+this.z*this.z)); }
    normalize() { return this.multiplyScalar(r(1/(this.length()||1))); }
    distanceTo(v) { const dx=this.x-v.x,dy=this.y-v.y,dz=this.z-v.z; return r(Math.sqrt(dx*dx+dy*dy+dz*dz)); }
    applyQuaternion(q) {
      const vx=this.x,vy=this.y,vz=this.z,qx=q.x,qy=q.y,qz=q.z,qw=q.w;
      const tx=r(2*(qy*vz-qz*vy)),ty=r(2*(qz*vx-qx*vz)),tz=r(2*(qx*vy-qy*vx));
      return this.set(vx+qw*tx+qy*tz-qz*ty,vy+qw*ty+qz*tx-qx*tz,vz+qw*tz+qx*ty-qy*tx);
    }
    applyMatrix4(m) {
      const {x,y,z}=this,e=m.elements,w=r(1/(e[3]*x+e[7]*y+e[11]*z+e[15]));
      return this.set((e[0]*x+e[4]*y+e[8]*z+e[12])*w,(e[1]*x+e[5]*y+e[9]*z+e[13])*w,(e[2]*x+e[6]*y+e[10]*z+e[14])*w);
    }
  }
  class Quaternion {
    constructor(x=0,y=0,z=0,w=1) { this.set(x,y,z,w); }
    set(x,y,z,w) { this.x=r(x); this.y=r(y); this.z=r(z); this.w=r(w); return this; }
    copy(q) { return this.set(q.x,q.y,q.z,q.w); }
    clone() { return new Quaternion(this.x,this.y,this.z,this.w); }
    identity() { return this.set(0,0,0,1); }
    invert() { return this.set(-this.x,-this.y,-this.z,this.w); }
    dot(q) { return r(this.x*q.x+this.y*q.y+this.z*q.z+this.w*q.w); }
    length() { return r(Math.sqrt(this.x*this.x+this.y*this.y+this.z*this.z+this.w*this.w)); }
    normalize() {
      let l=this.length();
      if (l===0) return this.identity();
      l=r(1/l);
      return this.set(this.x*l,this.y*l,this.z*l,this.w*l);
    }
    multiply(q) { return this.multiplyQuaternions(this,q); }
    multiplyQuaternions(a,b) {
      const ax=a.x,ay=a.y,az=a.z,aw=a.w,bx=b.x,by=b.y,bz=b.z,bw=b.w;
      return this.set(ax*bw+aw*bx+ay*bz-az*by,ay*bw+aw*by+az*bx-ax*bz,az*bw+aw*bz+ax*by-ay*bx,aw*bw-ax*bx-ay*by-az*bz);
    }
    setFromUnitVectors(f,t) {
      const d=r(f.dot(t)+1);
      if (d<1e-8) {
        if (Math.abs(f.x)>Math.abs(f.z)) this.set(-f.y,f.x,0,0);
        else this.set(0,-f.z,f.y,0);
      } else this.set(f.y*t.z-f.z*t.y,f.z*t.x-f.x*t.z,f.x*t.y-f.y*t.x,d);
      return this.normalize();
    }
    angleTo(q) { return r(2*Math.acos(Math.abs(Math.min(1,Math.max(-1,this.dot(q)))))); }
    rotateTowards(q,step) {
      const angle=this.angleTo(q);
      if (angle===0) return this;
      return this.slerp(q,r(Math.min(1,step/angle)));
    }
    slerp(qb,t) {
      let x=qb.x,y=qb.y,z=qb.z,w=qb.w,dot=this.dot(qb);
      if (dot<0) { x=-x; y=-y; z=-z; w=-w; dot=-dot; }
      let s=r(1-t);
      if (dot<0.9995) {
        const theta=r(Math.acos(dot)),sin=r(Math.sin(theta));
        s=r(Math.sin(s*theta)/sin);
        t=r(Math.sin(t*theta)/sin);
        return this.set(this.x*s+x*t,this.y*s+y*t,this.z*s+z*t,this.w*s+w*t);
      }
      this.set(this.x*s+x*t,this.y*s+y*t,this.z*s+z*t,this.w*s+w*t);
      return this.normalize();
    }
    setFromRotationMatrix(e) {
      const m11=e[0],m12=e[4],m13=e[8],m21=e[1],m22=e[5],m23=e[9],m31=e[2],m32=e[6],m33=e[10];
      const trace=m11+m22+m33;
      if (trace>0) {
        const s=r(0.5/Math.sqrt(trace+1));
        return this.set((m32-m23)*s,(m13-m31)*s,(m21-m12)*s,0.25/s);
      }
      if (m11>m22 && m11>m33) {
        const s=r(2*Math.sqrt(1+m11-m22-m33));
        return this.set(0.25*s,(m12+m21)/s,(m13+m31)/s,(m32-m23)/s);
      }
      if (m22>m33) {
        const s=r(2*Math.sqrt(1+m22-m11-m33));
        return this.set((m12+m21)/s,0.25*s,(m23+m32)/s,(m13-m31)/s);
      }
      const s=r(2*Math.sqrt(1+m33-m11-m22));
      return this.set((m13+m31)/s,(m23+m32)/s,0.25*s,(m21-m12)/s);
    }
  }
  function compose(p,q,s) {
    const {x,y,z,w}=q,x2=r(x+x),y2=r(y+y),z2=r(z+z);
    const xx=r(x*x2),xy=r(x*y2),xz=r(x*z2),yy=r(y*y2),yz=r(y*z2),zz=r(z*z2),wx=r(w*x2),wy=r(w*y2),wz=r(w*z2);
    return [(1-(yy+zz))*s.x,(xy+wz)*s.x,(xz-wy)*s.x,0,(xy-wz)*s.y,(1-(xx+zz))*s.y,(yz+wx)*s.y,0,
      (xz+wy)*s.z,(yz-wx)*s.z,(1-(xx+yy))*s.z,0,p.x,p.y,p.z,1].map(r);
  }
  function multiply(a,b) {
    const t=new Array(16);
    for (let i=0;i<4;i++) for (let j=0;j<4;j++)
      t[j*4+i]=r(a[i]*b[j*4]+a[4+i]*b[j*4+1]+a[8+i]*b[j*4+2]+a[12+i]*b[j*4+3]);
    return t;
  }
  class Object3D {
    constructor(name="") {
      Object.assign(this,{name,parent:null,children:[],isBone:true,
        position:new Vector3(),quaternion:new Quaternion(),scale:new Vector3(1,1,1)});
    }
    add(child) { child.parent=this; this.children.push(child); return this; }
    get matrixWorld() {
      const local=compose(this.position,this.quaternion,this.scale);
      return {elements:this.parent?multiply(this.parent.matrixWorld.elements,local):local};
    }
    getWorldPosition(v) { const e=this.matrixWorld.elements; return v.set(e[12],e[13],e[14]); }
    getWorldQuaternion(q) {
      const te=this.matrixWorld.elements;
      const det=r(te[0]*(te[5]*te[10]-te[9]*te[6])-te[4]*(te[1]*te[10]-te[9]*te[2])+te[8]*(te[1]*te[6]-te[5]*te[2]));
      if (det===0) return q.identity();
      let sx=new Vector3(te[0],te[1],te[2]).length();
      const sy=new Vector3(te[4],te[5],te[6]).length(),sz=new Vector3(te[8],te[9],te[10]).length();
      if (det<0) sx=-sx;
      const m=te.slice(),k=[r(1/sx),r(1/sy),r(1/sz)];
      for (let c=0;c<3;c++) for (let i=0;i<3;i++) m[c*4+i]=r(m[c*4+i]*k[c]);
      return q.setFromRotationMatrix(m);
    }
    localToWorld(v) { return v.applyMatrix4(this.matrixWorld); }
    getObjectByName(name) {
      if (this.name===name) return this;
      for (const c of this.children) { const hit=c.getObjectByName(name); if (hit) return hit; }
      return undefined;
    }
  }
  return { Vector3, Quaternion, Object3D, Bone:Object3D };
}

/** The fox nodes from the root to Tail8_end, in glTF local TRS (glTF axes, metres after scale). */
export function foxNodes() {
  const glb=readFileSync(here("../fixtures/fox/revs/r0-legacy/model.glb"));
  const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
  const parent=new Map();
  doc.nodes.forEach((n,i)=>(n.children??[]).forEach(c=>parent.set(c,i)));
  const path=[];
  for (let i=doc.nodes.findIndex(n=>n.name==="Tail8_end");i!==undefined;i=parent.get(i)) path.unshift(i);
  return path.map((i,k)=>{
    const n=doc.nodes[i];
    return {name:n.name,parent:k-1,t:n.translation??[0,0,0],r:n.rotation??[0,0,0,1],s:n.scale??[1,1,1]};
  });
}

export function rootPose(t) {
  const {amplitude:a,frequency:f,yawDeg,yawFrequency}=MOTION;
  const half=yawDeg*Math.PI/360*Math.sin(2*Math.PI*yawFrequency*t);
  return {pos:a.map((v,i)=>v*Math.sin(2*Math.PI*f[i]*t)),quat:[0,Math.sin(half),0,Math.cos(half)]};
}

export function buildScene(T,nodes) {
  const objects=nodes.map(n=>{
    const o=new T.Object3D(n.name);
    o.position.fromArray(n.t); o.quaternion.set(...n.r); o.scale.fromArray(n.s);
    return o;
  });
  nodes.forEach((n,i)=>{ if (n.parent>=0) objects[n.parent].add(objects[i]); });
  return objects[0];
}

export function settingsFor(T,root) {
  const pos=name=>root.getObjectByName(name).getWorldPosition(new T.Vector3());
  const points=[...CHAIN,"Tail8_end"].map(pos);
  return {joints:CHAIN,lengths:CHAIN.map((_,i)=>points[i].distanceTo(points[i+1])),
    stiffness:900,damping:32,gravity:2,strandRadius:0.01,
    // A sphere beside the tail (world centre about 0.3, 1.5, -1.4 at rest) that the sway hits.
    colliders:[{bone:"Back",offset:[0.003,-0.00661,0.00596],radius:0.3}]};
}

/** One run: tip offset vectors (end tip minus rest tip, world metres) at TIMES. */
export function run({round=x=>x,settings,colliders=true}={}) {
  const T=threeMath(round),nodes=foxNodes(),root=buildScene(T,nodes);
  const s=settings??settingsFor(threeMath(),buildScene(threeMath(),nodes));
  const used={...s,colliders:colliders?s.colliders:[]};
  const bones=used.joints.map(n=>root.getObjectByName(n));
  const end=bones.at(-1),rest=bones.map(b=>b.quaternion.clone());
  let distance=0;
  const pose=t=>{ const p=rootPose(t); root.position.fromArray(p.pos); root.quaternion.set(...p.quat); };
  const spring=strandSpring(T,bones,used,d=>distance=d);
  pose(0);
  spring.init();
  const samples=[];
  for (let k=1;k<=TIMES.at(-1)*HZ;k++) {
    pose(k/HZ);
    // The rest tip (base) is the solver's own target for the end joint with the chain at rest.
    const held=bones.map(b=>b.quaternion.clone());
    bones.forEach((b,i)=>b.quaternion.copy(rest[i]));
    const o=end.getWorldPosition(new T.Vector3()),q=end.getWorldQuaternion(new T.Quaternion());
    const base=o.clone().addScaledVector(new T.Vector3(0,1,0).applyQuaternion(q),used.lengths.at(-1));
    bones.forEach((b,i)=>b.quaternion.copy(held[i]));
    spring.advance(1/HZ);
    if (TIMES.includes(k/HZ)) {
      const eo=end.getWorldPosition(new T.Vector3()),eq=end.getWorldQuaternion(new T.Quaternion());
      const tip=eo.addScaledVector(new T.Vector3(0,1,0).applyQuaternion(eq),used.lengths.at(-1));
      const offset=tip.sub(base);
      samples.push({t:k/HZ,offset:[offset.x,offset.y,offset.z],distance});
    }
  }
  return {settings:used,nodes,samples};
}

const maxDiff=(a,b)=>Math.max(...a.samples.map((s,i)=>Math.hypot(...s.offset.map((v,k)=>v-b.samples[i].offset[k]))));

export function reference() {
  const double=run(),float=run({round:Math.fround}),free=run({colliders:false});
  const measured=maxDiff(double,float);
  return {
    source:"client/spring.js strandSpring on the fox tail (fixtures/fox r0-legacy), three 0.187.0 math",
    units:"metres, glTF axes, Y up",hz:HZ,motion:MOTION,settings:double.settings,nodes:double.nodes,
    samples:double.samples,
    toleranceM:Number((10*measured).toPrecision(3)),
    toleranceBasis:{doubleVsFloat32MaxTipDiffM:measured,factor:10,
      colliderEffectM:maxDiff(double,free),
      method:"max |tip offset| difference over the samples, doubles vs every result through Math.fround"}
  };
}

export const serialise=data=>JSON.stringify(data,null,2)+"\n";

if (process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1] && process.argv.includes("--write")) {
  const text=serialise(reference());
  writeFileSync(FIXTURE,text);
  writeFileSync(UNITY_COPY,text);
  process.stdout.write(text);
}
