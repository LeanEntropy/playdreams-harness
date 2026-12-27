import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { pickClip } from "../client/clips.js";
import { eventEditor } from "../client/events.js";
import { rigPane } from "../client/rig.js";
import { springPane } from "../client/spring.js";
import { createUnsaved } from "../client/unsaved.js";
import { El, deferred, installDom, settle, type } from "./dom.mjs";
import { anything, stubThree, THREE } from "./three-stub.mjs";

stubThree();
// The browser has it; Node 22 does not.
Uint8Array.prototype.toHex ??= function () { return Buffer.from(this).toString("hex"); };
const { chainEditor } = await import("../client/chain.js");
const { requestPane } = await import("../client/requests.js");

let restore, host, edits, left;
beforeEach(()=>{
  restore = installDom();
  host = new El("div");
  document.body.append(host);
  edits = createUnsaved(host).start();
  left = [];
});
afterEach(()=>restore());
const button = (root,name)=>root.querySelectorAll("button").find(b=>b.textContent===name);
const question = ()=>host.querySelector(".cs-unsaved p")?.textContent;
const signal = ()=>new AbortController().signal;

test("event markers are unsaved per clip until their own save succeeds",async()=>{
  const panel = new El("div"), select = document.createElement("select");
  for (const name of ["Rest pose","Walk","Attack"]) select.add(new Option(name));
  let answer = async()=>({generation:"g",record:{events:[]},previous:null});
  eventEditor(panel,select,[{duration:1},{duration:2}],{pose:()=>({time:.5}),seek() {}},(...a)=>answer(...a),"id=fox",edits);
  for (const index of [1,2]) {
    pickClip(select,index);
    await settle();
    button(panel,"Add at playhead").click();
  }
  assert.equal(edits.has("events:0") && edits.has("events:1"),true);
  button(panel,"Save events").click();
  await settle();
  assert.equal(edits.has("events:1"),false);
  assert.equal(edits.has("events:0"),true,"the other clip still waits");
  pickClip(select,1);
  answer = async()=>{ throw Error(); };
  button(panel,"Save events").click();
  await settle();
  assert.equal(edits.has("events:0"),true,"a failed save stays unsaved");
});

test("a rig map is unsaved until it is saved",async()=>{
  const root = new El("div");
  let fail = true;
  const report = {digest:"d",tree:[{node:1,name:"Head",parent:null,weighted:true},{node:2,name:"Neck",parent:1,weighted:true}],
    humanoid:[{slot:"Head",node:1}],weights:{vertices:3,maxInfluences:1},otherTargets:[],allowed:[],generation:"g",mapSha:"m"};
  await rigPane(root,{id:"a",name:"A",digest:"d",workspaceRev:"r",stats:{joints:2}},async url=>{
    if (url.includes("validate")) return report;
    if (fail) throw Error();
    return {mapSha:"n"};
  },undefined,undefined,edits);
  const slot = root.querySelector('select[aria-label="Head"]');
  type(slot,"2","change");
  assert.equal(edits.has("rig-map"),true);
  button(root,"Save rig map").click();
  await settle();
  assert.equal(edits.has("rig-map"),true);
  fail = false;
  button(root,"Save rig map").click();
  await settle();
  assert.equal(edits.has("rig-map"),false);
});

test("spring settings are unsaved while they differ from the saved copy",async()=>{
  const names = ["S1","S2"], root = new El("div"), bar = new El("div"), saves = [];
  bar.innerHTML = "<small></small>";
  const bones = names.map(name=>({name,isBone:true,quaternion:anything}));
  bones[1].parent = bones[0];
  const model = {getObjectByName:name=>bones.find(b=>b.name===name)};
  springPane(anything,model,{setSpring() {}},root,{prefix:"S",count:2,points:[[0,0,0],[0,1,0],[0,2,0]]},bar,null,
    ()=>{ const d = deferred(); saves.push(d); return d.promise; },edits);
  const [stiffness] = root.querySelectorAll('input[type="range"]'), save = button(root,"Save spring revision");
  const old = stiffness.value;
  type(stiffness,"1000");
  assert.equal(edits.has("spring"),true);
  type(stiffness,old);
  assert.equal(edits.has("spring"),false,"back to where it was");
  type(stiffness,"1000");
  save.click();
  type(stiffness,"1200");
  saves[0].resolve({id:"spring-1"});
  await settle();
  assert.equal(edits.has("spring"),true,"changed again while saving");
  save.click();
  saves[1].resolve({id:"spring-2"});
  await settle();
  assert.equal(edits.has("spring"),false);
});

test("choosing another request asks for an unsent note, and saving a selection keeps it",async()=>{
  const panel = new El("div");
  const selections = ["sel-1","sel-2"].map(id=>({id,element:"hair",state:"open"}));
  const api = async(url,{body})=>body.op==="list" ? {selections,cards:[]} :
    {record:{element:"hair",rev:"r",view:{time:0}},state:"open",png:""};
  const cards = requestPane({panel,api,params:"id=a",signal:signal(),edits},"g",()=>{},()=>{});
  const pick = panel.querySelector("select"), note = panel.querySelector("textarea");
  cards("sel-1");
  await settle();
  await settle();
  type(note,"Trim this");
  assert.equal(edits.has("note"),true);
  selections.push({id:"sel-3",element:"top",state:"open"});
  cards("sel-3");
  await settle();
  await settle();
  assert.equal(note.value,"Trim this");
  assert.equal(pick.value,"sel-3");
  type(pick,"sel-2","change");
  assert.equal(pick.value,"sel-3","the previous choice stays until consent");
  assert.match(question(),/^Unsaved: Fix request note\./);
  button(host,"Discard").click();
  await settle();
  await settle();
  assert.equal(pick.value,"sel-2");
  assert.equal(note.value,"");
  assert.equal(edits.has("note"),false);
});

/** The bone editor on two joints with the transport's select, open on "Add one bone". */
async function boneEditor(api=async()=>({})) {
  const root = new El("div"), bar = new El("div"), clip = document.createElement("select"), reviews = [], picked = [];
  host.after(root,bar);
  bar.append(clip);
  for (const name of ["Rest pose","Walk"]) clip.add(new Option(name));
  clip.onchange = ()=>picked.push(clip.selectedIndex);
  const bones = ["Hips","Head"].map(name=>({name,children:[]}));
  bones[1].parent = bones[0];
  bones[0].children.push(bones[1]);
  const mesh = {isSkinnedMesh:true,geometry:{index:{}},matrixWorld:anything,updateWorldMatrix() {},
    skeleton:{bones,boneInverses:[anything,anything]}};
  globalThis.sessionStorage = globalThis.localStorage = {getItem:()=>null,setItem() {},removeItem() {}};
  chainEditor({root,params:new URLSearchParams("id=a&rev=r&sha=5&"),bar,showBone() {},edits,signal:signal(),mesh,
    scene:{add() {},remove() {}},camera:{position:new THREE.Vector3()},canvas:{},draw() {},
    controls:{target:new THREE.Vector3(),update() {}},review:result=>reviews.push(result),
    api:async(url,options)=>url.includes("regions") ? {generation:"g",jobsEnabled:true,rigEnabled:true} :
      options?.body.op==="list" ? {selections:[]} : api(url,options)});
  const box = root.querySelector(".cs-strand"), mode = box.querySelector("select");
  box.open = true;
  await settle();
  await settle();
  type(mode,"add","change");
  const fit = button(box,"Place bone");
  fit.click();
  await settle();
  const x = box.querySelector('input[aria-label="Rest X"]');
  return {root,box,mode,fit,x,clip,picked,reviews};
}

test("bone endpoints ask once they are moved, on every way out",async()=>{
  const {box,mode,fit,x,clip,picked} = await boneEditor();
  assert.equal(edits.has("bones"),false,"the first fit is clean");
  type(x,"0.25","change");
  assert.equal(edits.has("bones"),true);
  assert.equal(mode.disabled,true,"Operation would reset them");
  assert.equal(fit.textContent,"Discard edits and fit again");
  // Closing the editor.
  box.querySelector("summary").click();
  assert.match(question(),/Bone endpoints\. Discard and close the editor\?/);
  button(host,"Keep editing").click();
  assert.equal(box.open,true);
  assert.equal(Number(x.value),.25);
  // A clip change goes back to rest first.
  picked.length = 0;
  pickClip(clip,1);
  assert.equal(clip.selectedIndex,0);
  assert.match(question(),/play Walk\?/);
  button(host,"Keep editing").click();
  assert.equal(Number(x.value),.25);
  pickClip(clip,1);
  button(host,"Discard").click();
  assert.equal(clip.selectedIndex,1);
  assert.equal(box.open,false);
  assert.equal(edits.has("bones"),false);
  assert.equal(mode.disabled,false);
  assert.equal(fit.textContent,"Place bone");
});

/** The draft's digest is worked out on another thread, so count time and not turns. */
async function until(ready) {
  for (let i=0; i<400 && !ready(); i++) await new Promise(resolve=>setTimeout(resolve,5));
}

test("a finished rig job never asks about its own endpoints, and waits for other edits",async()=>{
  const digest = "sha256:"+Buffer.from(await crypto.subtle.digest("SHA-256",new Uint8Array(1))).toString("hex");
  const job = {id:"j",action:"edit_rig",char:"a",baseRev:"r",params:{model:"5"},state:"done",revision:"r1-x"};
  const {box,x,reviews} = await boneEditor(async url=>url.endsWith("job-rig") ? job :
    url.endsWith("job-review") ? {rig:{},character:"a",lineage:{parent:"r",job:"j",revision:"r1-x",inputs:{glb:"sha256:5"},outputs:{glb:digest}}} :
    new Uint8Array(1).buffer);
  type(x,"0.25","change");
  type(box.querySelector("input"),"Anchor");
  edits.set("events:0","Event markers",true);
  button(box,"Create draft ($0)").click();
  await until(()=>reviews.length);
  assert.equal(reviews.length,1);
  assert.equal(edits.has("bones"),false,"they are in the draft");
  // The page kept the editor, so the same draft can be opened later.
  await until(()=>button(box.parentElement,"Review rig draft"));
  button(box.parentElement,"Review rig draft").click();
  await until(()=>reviews.length>1);
  assert.equal(reviews[1].lineage.revision,"r1-x");
});
