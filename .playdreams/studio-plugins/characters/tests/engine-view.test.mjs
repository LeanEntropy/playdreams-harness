// The still pictures on the stage (plan 2026-12-23, 3.6, Tasks 9 and 10): one per click, dimmed after
// any change, named with the model it shows, and back to the studio's view with a reason on a failure.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { pictureSize, pictureText } from "../client/engine-view.js";
import { lookStage } from "../client/look-stage.js";
import { El, deferred, installDom, settle } from "./dom.mjs";
import { CLOAK, COAT } from "./extension-fixtures.mjs";

let restore;
beforeEach(()=>{ restore = installDom(); });
afterEach(()=>restore());

const DRY = {wind:0,wetness:0}, AT = new Date(2026,11,24,14,32).toISOString();
const CURRENT = {state:"current",newest:"r2-81c4",used:"r2-81c4"};
const ANSWER = {ok:true,engine:"unity",version:"6000.3.1f1",at:AT,clip:"Walk",seconds:.5,model:CURRENT,image:"data:image/png;base64,AA"};

function stage({cards=[{...CLOAK,values:DRY}],engine="unity"}={}) {
  const foot = new El("div"), figure = new El("figure"), log = [], sent = [];
  const canvas = new El("canvas");
  Object.assign(canvas,{clientWidth:800,clientHeight:600});
  figure.append(canvas,new El("figcaption"));
  document.body.append(figure,foot);
  let camera = {eye:[0,1,5],target:[0,1,0]}, mirror, next = ANSWER;
  const opened = {three:"187",front:0,clips:[{name:"Idle"},{name:"Walk"}],player:{toggle:()=>log.push("toggle")},
    view:()=>camera,mirror(run) { mirror = run; },cover:on=>log.push(on ? "cover" : "uncover")};
  const look = lookStage({foot,figure,onLive:on=>log.push(on ? "live" : "not live"),beforeStart:()=>log.push("end preview"),
    apiFetch(path,options) {
      sent.push({path,...options});
      return next instanceof Error ? Promise.reject(next) : next.promise ?? Promise.resolve(next);
    }});
  const place = new El("small"), tab = new El("div");
  tab.append(place);
  document.body.append(tab);
  look.notes(place);
  look.cards(cards,engine,{id:"fox",generation:"g1"});
  look.use(opened,"bytes");
  const button = name=>foot.querySelectorAll("button").find(b=>b.textContent===name);
  return {look,log,sent,opened,figure,button,foot,
    answer(value) { next = value; },
    badge:()=>foot.querySelector(".cs-badge").textContent,
    note:()=>tab.querySelector(".cs-look-note"),
    host:()=>figure.querySelector(".cs-picture"),
    orbit(eye) { camera = {eye,target:[0,1,0]}; mirror?.(); },
    async refresh() { button("Refresh").click(); await settle(); await settle(); }};
}

test("nothing is drawn until Refresh, whatever changes",async()=>{
  const s = stage();
  s.look.pose(1,.5);
  s.look.values(CLOAK.id,{wind:1,wetness:0});
  s.orbit([1,1,1]);
  s.look.pause(true);
  s.button("Refresh").click();
  s.look.pause(false);
  s.button("Unity").click();
  await settle();
  assert.equal(s.sent.length,0);
  assert.equal(s.badge(),"Studio view · Cloak weather not shown · no Unity picture yet · see Game look");
  assert.equal(s.note().textContent,"No Unity picture yet. Choose Refresh.");
});

test("Refresh sends this moment once and shows the picture with its model",async()=>{
  const s = stage();
  s.look.pose(1,.5);
  s.look.values(CLOAK.id,{wind:.8,wetness:0});
  await s.refresh();
  const [{path,method,generation,body}] = s.sent;
  assert.deepEqual([s.sent.length,path,method,generation],[1,"plugin/characters/extension-preview","POST","g1"]);
  assert.deepEqual(body,{id:"fox",extension:CLOAK.id,values:{wind:.8,wetness:0},clip:"Walk",seconds:.5,
    eye:[0,1,5],target:[0,1,0],width:800,height:600});
  assert.equal(s.badge(),"Unity editor · 14:32 · published r2-81c4");
  assert.equal(s.button("Unity").getAttribute("aria-pressed"),"true");
  assert.deepEqual(s.figure.children.map(c=>c.className || c.localName),["canvas","cs-look cs-picture","figcaption"]);
  assert.equal(s.host().querySelector("img").src,ANSWER.image);
  assert.deepEqual(s.log.slice(-2),["cover","live"]);
});

test("a changed value dims it; a changed time, clip or camera shows only the studio's model; changing back clears that",async()=>{
  const s = stage();
  s.look.pose(1,.5);
  await s.refresh();
  s.look.values(CLOAK.id,{wind:1,wetness:0});
  assert.match(s.badge(),/^Out of date · Unity editor · 14:32/);
  assert.equal(s.host().dataset.stale,"values");
  assert.equal(s.log.at(-1),"live","the studio's model stays hidden behind it");
  s.look.values(CLOAK.id,DRY);
  assert.match(s.badge(),/^Unity editor/);
  s.figure.querySelector("canvas").clientWidth = 700;
  s.orbit([0,1,5]);
  assert.equal(s.host().dataset.stale,"view","another stage size is another view");
  s.figure.querySelector("canvas").clientWidth = 800;
  s.orbit([0,1,5]);
  for (const [change,back] of [
    [()=>s.look.pose(1,.6),()=>s.look.pose(1,.5)],[()=>s.look.pose(0,.5),()=>s.look.pose(1,.5)],
    [()=>s.orbit([3,1,5]),()=>s.orbit([0,1,5])]]) {
    change();
    assert.equal(s.badge(),"Studio view · Unity picture out of date, choose Refresh");
    assert.equal(s.host().dataset.stale,"view");
    assert.equal(s.button("Unity").getAttribute("aria-pressed"),"false");
    assert.deepEqual(s.log.slice(-2),["uncover","not live"],"the studio's model shows, to aim with");
    back();
    assert.match(s.badge(),/^Unity editor/);
    assert.deepEqual(s.log.slice(-2),["cover","live"]);
  }
  assert.equal(s.sent.length,1);
});

test("a value changed while Unity draws shows the picture as out of date",async()=>{
  const s = stage(), slow = deferred();
  s.answer(slow);
  await s.refresh();
  assert.match(s.badge(),/^Studio view.*drawing in Unity$/);
  s.look.values(CLOAK.id,{wind:1,wetness:0});
  slow.resolve(ANSWER);
  await settle();
  await settle();
  assert.match(s.badge(),/^Out of date · Unity editor/);
});

test("the newest click wins, and an answer for another character is dropped",async()=>{
  const s = stage(), first = deferred();
  s.answer(first);
  await s.refresh();
  s.answer({...ANSWER,model:{...CURRENT,used:"r9-new"}});
  await s.refresh();
  first.resolve(ANSWER);
  await settle();
  assert.match(s.badge(),/published r9-new/);
  const late = deferred();
  s.answer(late);
  await s.refresh();
  s.look.cards([{...CLOAK,values:DRY}],"unity",{id:"wolf",generation:"g1"});
  late.resolve(ANSWER);
  await settle();
  await settle();
  assert.equal(s.host(),null);
  assert.match(s.badge(),/^Studio view/);
});

test("a failure brings the studio's view back with the reason as text, and Refresh works again",async()=>{
  const s = stage();
  await s.refresh();
  s.answer(Error("<b>Unity</b> editor is not open."));
  await s.refresh();
  assert.equal(s.host(),null);
  assert.equal(s.badge(),"Studio view · see Game look");
  assert.equal(s.note().textContent,"Unity preview unavailable: <b>Unity</b> editor is not open.");
  assert.equal(s.note().querySelector("b"),null);
  s.answer(Object.assign(Error("The package is too old. Ask Claude to update it."),{details:{detail:"node install"}}));
  await s.refresh();
  assert.equal(s.note().querySelector("code").textContent,"node install","the command is only a detail");
  assert.equal(s.log.includes("uncover"),true);
  s.answer(ANSWER);
  await s.refresh();
  assert.equal(s.badge(),"Unity editor · 14:32 · published r2-81c4");
});

test("an older model is named with both versions and how to update",async()=>{
  const s = stage();
  s.answer({...ANSWER,model:{state:"older",newest:"r2-81c4",used:"r1-3fa9",warning:"fox: your game uses r1-3fa9, the newest is r2-81c4."}});
  await s.refresh();
  assert.equal(s.badge(),"Unity editor · 14:32 · older model r1-3fa9, newest r2-81c4 · see Game look");
  assert.equal(s.note().textContent,"fox: your game uses r1-3fa9, the newest is r2-81c4.");
  assert.equal(pictureText({...ANSWER,model:{state:"unknown",newest:"r2"}},false),"Unity editor · 14:32 · model not identified");
  assert.equal(pictureText({...ANSWER,engine:"godot",version:"4.8.1.stable"},false),"Godot 4.8 · 14:32 · published r2-81c4");
  assert.equal(pictureText({...ANSWER,engine:"godot",version:"4.8.1",project:"4.6"},false),
    "Godot 4.8 (game made with 4.6) · 14:32 · published r2-81c4");
});

test("Godot is made ready while the Game look tab is open, and draws nothing by itself",async()=>{
  const s = stage({cards:[{...COAT,values:{wetness:0}}],engine:"godot"});
  assert.equal(s.sent.length,0,"not on page load");
  s.look.tab(true);
  s.look.tab(true);
  s.look.cards([]);
  s.look.cards([{...COAT,values:{wetness:0}}],"godot",{id:"wolf",generation:"g1"});
  s.look.tab(false);
  assert.deepEqual(s.sent.map(({path,body})=>[path,body]),[
    ["plugin/characters/extension-engine",{open:true,id:"fox"}],
    ["plugin/characters/extension-engine",{open:true,id:"wolf"}],
    ["plugin/characters/extension-engine",{open:false}]]);
  const u = stage();
  u.look.tab(true);
  assert.equal(u.sent.length,0,"Unity's editor is the user's own");
});

test("Import in Godot shows only when it helps, runs on a click, and says what changed",async()=>{
  const s = stage({cards:[{...COAT,values:{wetness:0}}],engine:"godot"});
  const button = ()=>s.note().querySelectorAll("button").find(b=>b.textContent==="Import in Godot");
  s.answer(Object.assign(Error("coat.png was not found."),{code:"NOT_IMPORTED"}));
  await s.refresh();
  assert.equal(button(),undefined);
  s.answer(Object.assign(Error("coat.png changed since Godot imported it."),{code:"CAN_IMPORT"}));
  await s.refresh();
  assert.equal(s.sent.some(r=>r.path.endsWith("extension-import")),false);
  s.answer({ok:true,changed:["coat.png.import"],total:1});
  button().click();
  await settle();
  const sent = s.sent.find(r=>r.path.endsWith("extension-import"));
  assert.deepEqual([sent.method,sent.keyed,sent.body],["POST",true,{}]);
  assert.equal(button(),undefined);
  assert.match(s.note().textContent,/^Imported\. Changed: coat\.png\.import\. Choose Refresh\.$/);
  s.answer(Object.assign(Error("coat.png changed."),{code:"CAN_IMPORT"}));
  await s.refresh();
  s.answer(Object.assign(Error("Godot is open."),{code:"NOT_IMPORTED"}));
  button().click();
  await settle();
  assert.match(s.note().textContent,/^Not imported\. Godot is open\.$/);
});

test("Studio and Face leave the picture, and Unity shows the last one again",async()=>{
  const s = stage();
  await s.refresh();
  for (const leave of [()=>s.button("Studio").click(),()=>{ s.look.pause(true); s.look.pause(false); }]) {
    leave();
    assert.equal(s.host(),null);
    assert.equal(s.badge(),"Studio view");
    s.button("Unity").click();
    assert.match(s.badge(),/^Unity editor/);
  }
  assert.equal(s.sent.length,1);
});

test("Refresh stops a playing clip and ends a comparison; sizes stay in range",async()=>{
  const s = stage();
  s.look.pose(1,.5,true);
  await s.refresh();
  assert.deepEqual(s.log.slice(0,2),["end preview","toggle"]);
  assert.deepEqual([pictureSize(3200,1000),pictureSize(40,20),pictureSize(801.4,600)],[[1600,500],[64,64],[801,600]]);
});
