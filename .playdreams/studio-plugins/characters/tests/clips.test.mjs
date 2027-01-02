import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { clipKey, clipList, clipRows, findClip, pickClip } from "../client/clips.js";
import { eventEditor } from "../client/events.js";
import { animationPane } from "../client/animation.js";
import { playback } from "../client/playback.js";
import { El, installDom, settle } from "./dom.mjs";

const CLIPS = [["Walk",2],["Attack",4]].map(([name,duration])=>({name,duration,tracks:[]}));

/** The transport's select wired as main.js does it, with the real player. */
function transport(clips=CLIPS) {
  const action = { reset() { return this; }, play() { return this; }, stop() {}, getClip() { return this.clip; } };
  const mixer = { clipAction:clip=>Object.assign(Object.create(action),{clip}), update() {} };
  const player = playback(mixer,clips,()=>{},()=>{});
  const bar = new El("div"), select = document.createElement("select");
  bar.append(select);
  for (const name of ["Rest pose",...clips.map(c=>c.name)]) select.add(new Option(name));
  select.onchange = ()=>player.select(select.selectedIndex-1);
  return {bar,select,player};
}

test("a program's clip change reaches every listener, with its detail",()=>{
  const restore = installDom();
  const {bar,select,player} = transport(), heard = [];
  select.addEventListener("change",()=>heard.push("select "+select.selectedIndex));
  bar.addEventListener("change",e=>heard.push([e.target===select,e.detail]));
  pickClip(select,2,{keepPose:true});
  assert.deepEqual(heard,["select 2",[true,{keepPose:true}]]);
  assert.equal(player.pose().clip,"Attack");
  restore();
});

test("event markers follow the clip a program picks, and save to it",async()=>{
  const restore = installDom();
  const {select,player} = transport(), panel = new El("div"), sent = [];
  eventEditor(panel,select,CLIPS,player,async(url,options)=>{
    sent.push([url.match(/clip=\d/)[0],options?.body.record.events]);
    return {generation:"g",record:{clipHash:"h",events:[]},previous:null};
  },"id=fox",{set() {}});
  pickClip(select,1);
  await settle();
  // The saved selection of another clip is replayed: the model shows Attack.
  pickClip(select,2);
  player.seek(.5);
  await settle();
  assert.deepEqual(sent.map(s=>s[0]),["clip=0","clip=1"]);
  const [add,save] = panel.querySelectorAll("button");
  add.click();
  save.click();
  await settle();
  assert.deepEqual(sent.at(-1),["clip=1",[{name:"footL",seconds:2}]],"B's clip and B's time");
  pickClip(select,0);
  assert.equal(panel.querySelector("fieldset"),null,"Rest pose has no markers");
  restore();
});

test("a program's clip change ends a running comparison",()=>{
  const restore = installDom();
  const {select,player} = transport(), panel = new El("div");
  const previews = [], real = player.preview;
  player.preview = next=>{ previews.push(next && "on"); real.call(player,next && {duration:1,sample() {},stop() {}}); };
  const model = {traverse() {},getObjectByName() {}};
  animationPane({},{model,clips:CLIPS,signal:new AbortController().signal,player,skinCopy:()=>model},panel,select);
  pickClip(select,1);
  panel.querySelector(".cs-compare").click();
  const stop = panel.querySelectorAll("button").find(b=>b.textContent==="Stop preview");
  assert.equal(stop.hidden,false);
  pickClip(select,2);
  assert.equal(stop.hidden,true);
  assert.equal(previews[0],"on");
  assert.equal(previews.at(-1),null);
  assert.equal(player.pose().clip,"Attack");
  restore();
});

test("only clips.js changes the transport's clip",()=>{
  const dir = new URL("../client/",import.meta.url);
  for (const file of readdirSync(dir)) {
    if (file==="clips.js") continue;
    const source = readFileSync(new URL(file,dir),"utf8");
    assert.doesNotMatch(source,/\bclip\.(selectedIndex\s*=[^=]|onchange\s*\()/,file);
  }
});

test("rows and the select share one set of labels",()=>{
  const rows = clipRows([["Rig|Walk",1.25],["Rig|",2],["Walk",0]].map(([name,duration])=>({name,duration})));
  assert.deepEqual(rows,[{index:-1,label:"Rest pose",seconds:0,disabled:false},{index:0,label:"Walk",seconds:1.25,disabled:false},
    {index:1,label:"Clip 2",seconds:2,disabled:false},{index:2,label:"Walk",seconds:0,disabled:true}]);
  assert.equal(clipRows([]).length,1);
});

test("the list plays another clip, toggles the current one, and changes only what changed",()=>{
  const restore = installDom(), host = new El("div"), calls = [];
  const clips = ["Walk","Walk","Empty"].map((name,i)=>({name,duration:i<2 ? 1 : 0}));
  const list = clipList(host,{rows:clipRows(clips),pick:i=>calls.push(["pick",i]),toggle:()=>calls.push(["toggle"])});
  const rows = host.querySelectorAll("button"), state = i=>[rows[i].getAttribute("aria-pressed"),rows[i].querySelector("em").textContent];
  assert.equal(host.querySelector("h3").textContent,"Choose a clip");
  assert.equal(host.querySelector("select,summary,input"),null,"other checks find those by tag");
  assert.equal(rows[3].disabled,true);
  assert.match(rows[1].textContent,/Walk.*1\.00 s/);
  list.sync(-1,false);
  assert.deepEqual(state(0),["true",""],"Rest pose neither plays nor pauses");
  rows[2].click();
  assert.deepEqual(calls.splice(0),[["pick",1]],"the second of two clips with one name");
  list.sync(1,true);
  assert.deepEqual([state(0),state(1),state(2)],[["false",""],["false",""],["true","Playing"]]);
  let writes = 0;
  for (const row of rows) {
    const set = row.setAttribute;
    row.setAttribute = function (...a) { writes++; set.apply(this,a); };
  }
  list.sync(1,true);
  assert.equal(writes,0);
  // Its pane was hidden while the clip changed. Opening it shows the clip and half a row beyond.
  const box = host.querySelector(".cs-clips");
  Object.assign(box,{scrollTop:0,clientHeight:60});
  Object.assign(rows[2],{offsetTop:72,offsetHeight:36});
  list.reveal();
  assert.equal(box.scrollTop,66);
  rows[2].offsetTop = 0;
  list.reveal();
  assert.equal(box.scrollTop,-18);
  rows[2].click();
  assert.deepEqual(calls.splice(0),[["toggle"]]);
  list.sync(1,false);
  assert.deepEqual(state(2),["true","Paused"]);
  rows[0].click();
  assert.deepEqual(calls,[["pick",-1]]);
  list.sync(-1,false);
  rows[0].click();
  assert.equal(calls.length,1,"there is nothing to toggle at rest");
  restore();
});

test("a clip is found again by its name and its place among clips with that name",()=>{
  const named = (...names)=>names.map(name=>({name,duration:1}));
  const clips = named("Walk","Run","Walk");
  assert.deepEqual(clipKey(clips,2),{name:"Walk",nth:1,of:2});
  assert.equal(clipKey(clips,-1),null);
  for (const index of [0,1,2]) assert.equal(findClip(clips,clipKey(clips,index)),index);
  const reordered = named("Run","Walk","Idle","Walk");
  assert.deepEqual([0,1,2].map(i=>findClip(reordered,clipKey(clips,i))),[1,0,3]);
  assert.equal(findClip(named("Run"),clipKey(clips,0)),-1,"missing");
  assert.equal(findClip(named("Walk","Run"),clipKey(clips,0)),-1,"one of two could be either");
  assert.equal(findClip(clips,null),-1);
});
