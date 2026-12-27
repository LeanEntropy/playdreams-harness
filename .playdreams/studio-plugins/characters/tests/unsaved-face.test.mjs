import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { facePane } from "../client/face.js";
import { createUnsaved } from "../client/unsaved.js";
import { El, deferred, installDom, settle, type } from "./dom.mjs";
import { anything, THREE } from "./three-stub.mjs";

let restore, host, edits, unsaved, panel, active, requests, weights;
const CLIP = {name:"Hello",dur:2,visemes:[],blinks:[]};
beforeEach(async()=>{
  restore = installDom();
  globalThis.cancelAnimationFrame = ()=>{};
  globalThis.window ??= {addEventListener() {},removeEventListener() {}};
  El.prototype.getContext = ()=>anything;
  El.prototype.toDataURL = ()=>"data:";
  host = new El("div");
  document.body.append(host);
  unsaved = createUnsaved(host);
  edits = unsaved.start();
  panel = new El("div");
  requests = [];
  weights = [0,0];
  const mesh = {isMesh:true,name:"Face",uuid:"m",morphTargetInfluences:weights,
    morphTargetDictionary:{jawOpen:0,mouthClose:1},material:anything,geometry:anything};
  const model = {traverse:run=>run(mesh),updateMatrixWorld() {}};
  const apiFetch = async(url,options)=>{
    if (!options && url.includes("&clip=")) { const d = deferred(); requests.push(d); return d.promise; }
    if (!options) return url.includes("poses") ? {generation:"g",previous:null,poses:[]} :
      {generation:"g",previous:null,clips:[{key:"k",name:"Hello"}]};
    const d = deferred();
    requests.push(Object.assign(d,{body:options.body}));
    return d.promise;
  };
  const vector = new THREE.Vector3(0,1,2);
  active = facePane(THREE,{canvas:Object.assign(new El("canvas"),{width:4,height:4}),label() {},clips:[],model,edits,
    library:{apiFetch,params:"id=a"},camera:{position:vector.clone(),aspect:1,fov:32,updateProjectionMatrix() {}},
    controls:{target:vector.clone(),update() {},enabled:true},draw() {},size:new THREE.Vector3(1,1,1),
    box:{max:vector,getCenter:v=>v.copy(vector)},signal:new AbortController().signal},panel);
  active(true);
  await settle();
  await settle();
});
afterEach(()=>{ delete El.prototype.getContext; delete El.prototype.toDataURL; restore(); });
const button = name=>[...panel.querySelectorAll("button"),...host.querySelectorAll("button")].find(b=>b.textContent===name);
const field = name=>panel.querySelector(`[aria-label="${name}"]`);
const question = ()=>host.querySelector(".cs-unsaved p")?.textContent;
const timeline = ()=>edits.has("face-timeline");
const expression = ()=>edits.has("face-expression");
const stored = ()=>({generation:"g",previous:"p",clips:[{key:"k",name:"Hello"},{key:"n",name:"Mine"}]});

test("a save clears only the timeline edits it sent",async()=>{
  assert.equal(timeline(),false);
  button("Set key").click();
  type(field("New clip name"),"Mine");
  button("Save clip").click();
  type(field("Face time"),"1");
  button("Set key").click();
  requests[0].resolve(stored());
  await settle();
  assert.equal(timeline(),true,"the key set during the save is not in the file");
  let opened = 0;
  edits.leave(()=>opened++,"open Den Fox");
  assert.equal(opened,0);
  assert.match(question(),/^Unsaved: Face timeline\./);
  button("Keep editing").click();
  type(field("New clip name"),"Mine 2");
  button("Save clip").click();
  type(field("Clip duration"),"5","change");
  requests[1].resolve(stored());
  await settle();
  assert.equal(timeline(),true,"a duration change alone counts too");
  type(field("New clip name"),"Mine 3");
  button("Save clip").click();
  requests[2].resolve(stored());
  await settle();
  assert.equal(timeline(),false);
});

test("Load clip asks for keys, cues and a duration, and Keep changes nothing",async()=>{
  for (const change of [()=>button("Set key").click(),()=>button("Set viseme").click(),
    ()=>type(field("Clip duration"),"6","change")]) {
    change();
    const before = field("Clip duration").value, asked = requests.length;
    button("Load clip").click();
    assert.match(question(),/Face timeline.* Discard and load Hello\?/);
    button("Keep editing").click();
    assert.equal(requests.length,asked);
    assert.equal(field("Clip duration").value,before);
    assert.equal(timeline(),true);
    button("Load clip").click();
    button("Discard").click();
    requests.at(-1).resolve({clip:CLIP,keys:[]});
    await settle();
    assert.equal(field("Clip duration").value,"2");
    assert.equal(timeline(),false);
  }
});

test("an edit made while the clip loads is asked about again, and a failed load keeps the edits",async()=>{
  button("Load clip").click();
  button("Set key").click();
  requests[0].resolve({clip:CLIP,keys:[]});
  await settle();
  assert.equal(field("Clip duration").value,"4","nothing replaced yet");
  assert.match(question(),/load Hello/);
  button("Keep editing").click();
  assert.equal(timeline(),true);
  button("Load clip").click();
  button("Discard").click();
  requests[1].reject(Error());
  await settle();
  assert.equal(timeline(),true,"the timeline is still there and still unsaved");
});

test("an expression moved by hand is unsaved and survives a change of tab",async()=>{
  type(field("jawOpen"),"0.6");
  assert.equal(expression(),true);
  active(false);
  assert.equal(weights[0],0,"leaving Face restores the model");
  active(true);
  assert.equal(field("jawOpen").value,"0.6");
  assert.equal(weights[0],.6);
  button("Zero sliders").click();
  assert.equal(expression(),false);
  type(field("jawOpen"),"0.4");
  button("Set key").click();
  assert.equal(expression(),false,"the key holds it");
});

test("saving an expression clears it unless it moved meanwhile",async()=>{
  type(field("jawOpen"),"0.6");
  type(field("Pose name"),"Open");
  button("Save new").click();
  type(field("jawOpen"),"0.7");
  const row = {key:"o",image:"",pose:{name:"Open",tags:[],weights:{jawOpen:.6},head:{}}};
  requests[0].resolve({generation:"g",previous:"p",poses:[row]});
  await settle();
  assert.equal(expression(),true);
  button("Update selected").click();
  requests[1].resolve({generation:"g",previous:"q",poses:[row]});
  await settle();
  assert.equal(expression(),false);
});

test("a late save of the character before is ignored",async()=>{
  button("Set key").click();
  type(field("New clip name"),"Mine");
  button("Save clip").click();
  edits = unsaved.start();
  edits.set("face-timeline","Face timeline",true);
  requests[0].resolve(stored());
  await settle();
  assert.equal(timeline(),true);
});
