import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { playback } from "../client/playback.js";
import { FPS, frameOf, mountTransport, nextClip, stageKeys, stepFraction } from "../client/transport.js";
import { El, installDom, type } from "./dom.mjs";

let restore;
beforeEach(()=>{ restore = installDom(); });
afterEach(()=>restore());
const near = (a,b)=>assert(Math.abs(a-b)<1e-9,a+" is not "+b);

test("frames are 30 fps, and a step stops at both ends",()=>{
  assert.equal(FPS,30);
  for (let frame=0; frame<200; frame++) assert.equal(frameOf(frame/30),frame);
  assert.equal(frameOf(.57),17);
  near(stepFraction(.57,1,1),.6);
  near(stepFraction(.57,1,-1),17/30);
  near(stepFraction(.6,1,1),19/30);
  near(stepFraction(.6,1,-1),17/30);
  assert.equal(stepFraction(1,1,1),1);
  assert.equal(stepFraction(0,1,-1),0);
  assert.equal(stepFraction(.01,.02,1),1,"a clip shorter than one frame steps to its end");
  assert.equal(stepFraction(.02,.02,-1),0);
  assert.equal(stepFraction(0,0,1),0);
});

test("the next clip skips empty ones, wraps and never lands on Rest pose",()=>{
  const clips = [0,1,0,2].map(duration=>({duration}));
  assert.equal(nextClip(clips,-1,1),1,"from Rest pose, the first");
  assert.equal(nextClip(clips,-1,-1),3,"from Rest pose, the last");
  assert.equal(nextClip(clips,1,1),3);
  assert.equal(nextClip(clips,3,1),1);
  assert.equal(nextClip(clips,1,-1),3);
  assert.equal(nextClip([{duration:1}],0,1),0);
  assert.equal(nextClip([{duration:0}],-1,1),-1);
  assert.equal(nextClip([],-1,1),-1);
});

function bar() {
  const root = new El("div"), action = {reset() { return this; },play() { return this; },stop() {}};
  const clips = [["Rig|Walk",1],["",2],["Empty",0]].map(([name,duration])=>({name,duration}));
  let transport;
  const states = [], chosen = [];
  const player = playback({clipAction:()=>action,update() {}},clips,()=>{},(...state)=>{ states.push(state); transport?.update(...state); });
  transport = mountTransport(root,{clips,player,onSelect:(index,detail)=>chosen.push([index,detail])});
  document.body.append(root);
  const button = name=>root.querySelectorAll("button").find(b=>(b.getAttribute("aria-label") ?? b.textContent)===name);
  return {root,player,transport,states,chosen,button,frame:root.querySelector('[aria-label="Frame"]')};
}

test("the bar keeps the order other panes rely on, and picks a clip",()=>{
  const {root,transport,button,chosen,states} = bar();
  const [clip,speed] = root.querySelectorAll("select");
  assert.equal(clip,transport.select);
  assert.equal(clip.getAttribute("aria-label"),"Animation clip");
  assert.equal(speed.getAttribute("aria-label"),"Playback speed");
  assert.equal(root.querySelector("input").getAttribute("aria-label"),"Scrub");
  assert.equal(root.querySelector("small").textContent,"Animation only");
  assert.deepEqual(clip.options.map(o=>o.text),["Rest pose","Walk","Clip 2","Empty"]);
  for (const name of ["Play","Scrub","Frame"])
    assert.equal((button(name) ?? root.querySelector(`[aria-label="${name}"]`)).disabled,true,name+" needs a clip");
  assert.equal(button("Previous clip").disabled,false);
  button("Previous clip").click();
  assert.equal(clip.selectedIndex,2,"the last clip with a length");
  button("Next clip").click();
  assert.equal(clip.selectedIndex,1);
  assert.equal(root.querySelector("output").textContent,"1 / 3");
  assert.equal(button("Pause").disabled,false);
  transport.pick(-1,{keepPose:true});
  assert.deepEqual(chosen,[[1,undefined],[0,undefined],[-1,{keepPose:true}]].map(([i,d])=>[i,d ?? null]));
  assert.deepEqual(states.at(-1),[0,0,false]);
});

test("a step pauses, and the frame field is left alone while it has the focus",()=>{
  const {transport,player,states,frame} = bar();
  transport.pick(0);
  player.tick(.5);
  assert.equal(frame.value,"15");
  transport.step(1);
  near(states.at(-1)[0],16/30);
  assert.equal(states.at(-1)[2],false);
  frame.focus();
  frame.value = "7";
  player.toggle();
  player.tick(.1);
  assert.equal(frame.value,"7","typing is not overwritten");
  type(frame,"7","change");
  near(states.at(-1)[0],7/30);
  type(frame,"900","change");
  assert.equal(states.at(-1)[0],1);
  assert.equal(frame.value,"30");
  type(frame,"-4","change");
  assert.equal(frame.value,"0");
  type(frame,"","change");
  assert.equal(frame.value,"0","an empty field goes back");
});

test("Loop is a switch",()=>{
  const {button,player,transport,states} = bar();
  assert.equal(button("Loop").getAttribute("aria-pressed"),"true");
  button("Loop").click();
  assert.equal(button("Loop").getAttribute("aria-pressed"),"false");
  transport.pick(0);
  player.tick(5);
  assert.deepEqual(states.at(-1),[1,1,false]);
});

test("a flip carries the clip's own pose, not a preview's clock",()=>{
  const from = bar(), to = bar();
  from.transport.pick(1);
  from.player.seek(.45);
  from.root.querySelectorAll("select")[1].value = "0.5";
  from.button("Loop").click();
  from.player.preview({duration:9,sample() {},stop() {}});
  from.player.tick(4);
  const state = from.transport.state();
  assert.deepEqual({...state,time:Math.round(state.time*1e6)/1e6},
    {clip:{name:"",nth:0,of:1},time:.9,playing:false,speed:"0.5",loop:false});
  assert.equal(to.transport.restore(state),true);
  assert.equal(to.transport.select.selectedIndex,2);
  near(to.states.at(-1)[0],.9);
  assert.equal(to.states.at(-1)[2],false);
  assert.equal(to.root.querySelectorAll("select")[1].value,"0.5");
  assert.equal(to.button("Loop").getAttribute("aria-pressed"),"false");
  to.player.toggle();
  to.player.tick(9);
  assert.deepEqual(to.states.at(-1),[2,2,false],"Loop is off in the player too");
  // Playing goes on; a shorter clip stops at its end; a clip that is gone is reported.
  assert.equal(to.transport.restore({...state,playing:true}),true);
  assert.equal(to.states.at(-1)[2],true);
  to.transport.restore({...state,playing:true,time:5});
  assert.deepEqual(to.states.at(-1),[2,2,false]);
  assert.equal(to.transport.restore({...state,clip:{name:"Gone",nth:0,of:1}}),false);
  assert.equal(to.transport.select.selectedIndex,0);
  assert.equal(to.transport.restore({...state,clip:null}),true,"Rest pose is a pose too");
});

test("the keys act on the stage only",()=>{
  const {root,transport,states} = bar(), canvas = new El("canvas"), hint = root.querySelector(".cs-keys");
  stageKeys(canvas,root,transport,new AbortController().signal);
  transport.pick(0);
  const press = (key,extra={},target=canvas)=>{
    const event = Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key,...extra});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(canvas.getAttribute("aria-keyshortcuts"),"Space ArrowLeft ArrowRight");
  assert.equal(press(" "),true);
  assert.equal(states.at(-1)[2],false);
  assert.equal(press(" ",{repeat:true}),true,"a held Space does not scroll the page");
  assert.equal(states.at(-1)[2],false,"and does not play either");
  press("ArrowRight");
  press("ArrowRight",{repeat:true});
  near(states.at(-1)[0],2/30);
  press("ArrowLeft");
  near(states.at(-1)[0],1/30);
  const count = states.length;
  for (const extra of [{ctrlKey:true},{altKey:true},{metaKey:true}]) assert.equal(press("ArrowRight",extra),false);
  press("a");
  root.hidden = true;
  assert.equal(press(" "),false);
  assert.equal(states.length,count);
  root.hidden = false;
  assert.equal(hint.dataset.on,undefined);
  canvas.dispatchEvent(new Event("focus"));
  assert.equal(hint.dataset.on,"");
  canvas.dispatchEvent(new Event("blur"));
  assert.equal(hint.dataset.on,undefined);
});
