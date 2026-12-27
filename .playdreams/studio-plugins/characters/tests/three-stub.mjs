// Enough of three.js to drive the client panes without a renderer: vectors hold numbers, everything
// else accepts any call. The browser checks in harness-patch use the real library.
import { register } from "node:module";

/** Any property, call or construction gives itself back. As a number it is 0, as a list it is empty. */
export const anything = new Proxy(function () {},{
  get:(_,key)=>key===Symbol.toPrimitive ? ()=>0 : key===Symbol.iterator ? ()=>[][Symbol.iterator]() : key==="then" ? undefined : anything,
  set:()=>true,
  apply:()=>anything,
  construct:()=>anything
});

const loose = target=>new Proxy(target,{get:(t,key)=>key in t || key==="then" ? t[key] : ()=>loose(target)});
export class Vector3 {
  constructor(x=0,y=0,z=0) { Object.assign(this,{x,y,z}); return loose(this); }
  clone() { return new Vector3(this.x,this.y,this.z); }
  copy(v) { return Object.assign(this,{x:v.x,y:v.y,z:v.z}); }
  set(x,y,z) { return Object.assign(this,{x,y,z}); }
  fromArray([x,y,z]) { return this.set(x,y,z); }
  toArray() { return [this.x,this.y,this.z]; }
  getComponent(i) { return this.toArray()[i]; }
  addScaledVector(v,k) { return this.set(this.x+v.x*k,this.y+v.y*k,this.z+v.z*k); }
  length() { return Math.hypot(this.x,this.y,this.z); }
}
class Mesh {
  position = new Vector3(); material = anything; geometry = anything;
  getWorldPosition(v) { return v.copy(this.position); }
}
export const THREE = new Proxy({Vector3,Mesh,Group:class { children = []; matrix = anything; add(...c) { this.children.push(...c); } },
  Line:class { material = anything; geometry = anything; }},{get:(t,key)=>t[key] ?? anything});

/** Let a client module that says `import * as T from "three"` load in Node. */
export function stubThree() {
  globalThis.threeStub = {THREE,anything};
  const names = ["Vector3","Mesh","Group","Line","Box3","LineBasicMaterial","BufferGeometry","SphereGeometry","MeshBasicMaterial","Quaternion"];
  const source = `const {THREE:T,anything}=globalThis.threeStub;
    ${names.map(n=>`export const ${n}=T.${n};`).join("")} export const GLTFLoader=anything; export const TransformControls=anything;`;
  const stub = "data:text/javascript,"+encodeURIComponent(source);
  register("data:text/javascript,"+encodeURIComponent(`export const resolve=(name,context,next)=>
    /^three($|\\/)/.test(name)?{url:${JSON.stringify(stub)},shortCircuit:true}:next(name,context);`));
}
