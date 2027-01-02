import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { versions } from "../client/engine-view.js";
import { badgeText, lookStage } from "../client/look-stage.js";
import { El, deferred, installDom, settle } from "./dom.mjs";
import { CLOAK, WET_COAT } from "./extension-fixtures.mjs";

let restore;
beforeEach(()=>{ restore = installDom(); });
afterEach(()=>restore());

const DRY = {wetness:0,fur:0}, WET = {wetness:.4,fur:0};
const SNOW = {...WET_COAT,id:"local-snow",label:"Snow"};

/** The switch on a fake viewer and a fake frame, both of which write down what reaches them. */
function studio({cards=[{...WET_COAT,values:DRY}],engine="web",module,refuse,answer={ok:true,source:"effect",three:"0.187.0"}}={}) {
  const foot = new El("div"), bar = new El("div"), figure = new El("figure"), log = [], frames = [], asked = [], live = [];
  figure.append(new El("canvas"),new El("figcaption"));
  document.body.append(figure,foot);
  foot.append(bar);
  let mirror, camera = {eye:[0,1,5],target:[0,1,0]};
  const opened = {three:"187",front:Math.PI,
    view(next) { if (next) { camera = {...next}; log.push("view"); mirror?.(); } return camera; },
    mirror(run) { mirror = run; log.push(run ? "mirror" : "unmirror"); },
    cover(on) { log.push(on ? "cover" : "uncover"); }};
  const look = lookStage({foot,figure,onLive:on=>live.push(on),beforeStart:()=>log.push("end preview"),
    apiFetch:url=>{ asked.push(url); return module?.promise ?? Promise.resolve(answer); },
    frame:async()=>({createStage(args) {
      if (refuse) throw Error(refuse);
      const sent = [];
      frames.push({args,sent,on:args.on,stopped:0});
      const one = frames.at(-1);
      return {stop:()=>one.stopped++,set:v=>sent.push(["values",{...v}]),
        pose:(clip,seconds)=>sent.push(["pose",clip,seconds]),view:(eye,target)=>sent.push(["view",eye,target])};
    }})});
  const place = new El("small"), tab = new El("div");
  tab.append(place);
  document.body.append(tab);
  look.notes(place);
  look.cards(cards,engine);
  for (const card of cards) if (!card.problem) look.values(card.id,card.values);
  look.use(opened,"bytes");
  const button = name=>foot.querySelectorAll("button").find(b=>b.textContent===name);
  return {look,opened,log,frames,asked,live,figure,foot,button,
    badge:()=>foot.querySelector(".cs-badge").textContent,
    note:()=>tab.querySelector(".cs-look-note"),
    orbit(eye) { opened.view({eye,target:[0,1,0]}); },
    async start(name="Game look") { button(name).click(); await settle(); await settle(); return frames.at(-1); }};
}

test("the badge names what drew the picture, in every state",()=>{
  const cards = [{...WET_COAT,values:DRY}], wet = [{...WET_COAT,values:WET}];
  assert.equal(badgeText({cards:[]}),"","a project without extensions has no badge");
  assert.equal(badgeText({cards,engine:"web"}),"Studio view");
  assert.equal(badgeText({cards:wet,engine:"web"}),"Studio view · Wet coat not shown");
  assert.equal(badgeText({cards:wet,engine:"web",starting:"local-wet-coat"}),"Studio view · starting Wet coat");
  const live = {cards:wet,engine:"web",live:"local-wet-coat",three:"187"};
  assert.equal(badgeText({...live,gameThree:"0.187.4"}),"Drawn by the game's effect · studio lighting");
  assert.equal(badgeText({...live,gameThree:null}),"Drawn by the game's effect · studio lighting");
  assert.equal(badgeText({...live,gameThree:"0.185.1"}),"Drawn by the game's effect · studio lighting · may differ in the game");
  assert.equal(badgeText({...live,cards:[...wet,{...SNOW,values:WET}]}),
    "Drawn by the game's effect · studio lighting · Snow not shown");
  assert.equal(versions("187","0.187.4")," Studio light and camera, three.js 0.187.");
  assert.equal(versions("187",null)," Studio light and camera, three.js 0.187.");
  assert.equal(versions("187","0.185.1")," Studio light and camera, three.js 0.187. The game uses three.js 0.185.");
  assert.equal(badgeText({cards:[{...CLOAK,values:{wind:0,wetness:0}}],engine:"unity"}),"Studio view · no Unity picture yet");
  assert.equal(badgeText({cards:[{...CLOAK,engine:"godot",values:{wind:1,wetness:0}}],engine:"godot"}),
    "Studio view · Cloak weather not shown · no Godot picture yet");
  assert.equal(badgeText({cards:[{id:"x",label:"x",problem:"Broken",fields:[]}],engine:"web"}),"Studio view");
});

test("nothing starts by itself: only a click on the switch asks for the effect",async()=>{
  const s = studio();
  s.look.pose(3,.5);
  s.look.values("local-wet-coat",WET);
  s.look.pause(true);
  s.look.pause(false);
  s.look.use();
  s.look.use(s.opened,"bytes");
  await settle();
  assert.deepEqual([s.asked,s.frames.length],[[],0]);
  assert.equal(s.button("Studio").getAttribute("aria-pressed"),"true");
  await s.start();
  assert.deepEqual(s.asked,["plugin/characters/extension-module?id=local-wet-coat"]);
  assert.equal(s.frames.length,1);
});

test("the same camera, clip, time and values go in, and later changes follow",async()=>{
  const s = studio();
  s.look.pose(3,.5);
  s.look.values("local-wet-coat",WET);
  s.orbit([1,2,3]);
  const {args,sent,on} = await s.start();
  assert.deepEqual([args.effect,args.glb,args.front,args.pose,args.view,args.values],
    ["effect","bytes",Math.PI,{clip:3,seconds:.5},{eye:[1,2,3],target:[0,1,0]},WET]);
  assert.equal(s.log.includes("end preview"),true,"a comparison ends first");
  on.drawn();
  s.look.pose(3,.6);
  s.look.pose(3,.6);
  s.look.pose(-1,0);
  s.look.values("local-wet-coat",DRY);
  s.orbit([4,2,3]);
  s.opened.view(s.opened.view());
  assert.deepEqual(sent,[["pose",3,.6],["pose",-1,0],["values",DRY],["view",[4,2,3],[0,1,0]]]);
});

test("a drag in the frame moves the studio's camera, and is not sent back",async()=>{
  const s = studio(), {sent,on} = await s.start();
  on.drawn();
  on.view({eye:[9,1,0],target:[0,1,0]});
  assert.deepEqual(s.opened.view().eye,[9,1,0]);
  assert.deepEqual(sent,[]);
  s.button("Studio").click();
  assert.deepEqual(s.opened.view().eye,[9,1,0],"back in the studio at the same angle");
});

test("the core viewer is covered from the frame's first picture until the way back",async()=>{
  const s = studio(), frame = await s.start();
  assert.match(s.badge(),/^Studio view · starting Wet coat/);
  assert.deepEqual(s.figure.children.map(c=>c.className || c.localName),["canvas","cs-look","figcaption"]);
  assert.equal(s.log.includes("cover"),false,"the studio picture stays until there is another");
  assert.equal(s.button("Game look").getAttribute("aria-pressed"),"false");
  frame.on.drawn();
  frame.on.drawn();
  assert.equal(s.log.filter(l=>l==="cover").length,1);
  assert.match(s.badge(),/^Drawn by the game's effect/);
  assert.match(s.foot.querySelector(".cs-badge").title,/three\.js 0\.187\.$/,"the technical detail is in the tooltip");
  assert.equal(s.button("Game look").getAttribute("aria-pressed"),"true");
  s.button("Studio").click();
  assert.deepEqual(s.log.slice(-2),["unmirror","uncover"]);
  assert.equal(frame.stopped,1);
  assert.deepEqual(s.figure.children.map(c=>c.localName),["canvas","figcaption"]);
  assert.match(s.badge(),/^Studio view/);
  assert.deepEqual(s.live,[true,false]);
});

test("Face, Parts, Rig, a comparison and another model go back to the studio",async()=>{
  for (const leave of [s=>s.look.pause(true),s=>s.look.studio(),s=>s.look.use()]) {
    const s = studio(), frame = await s.start();
    frame.on.drawn();
    leave(s);
    assert.equal(frame.stopped,1);
    assert.equal(s.log.at(-1),"uncover");
  }
  const s = studio();
  s.look.pause(true);
  assert.equal(s.button("Game look").disabled,true,"not from inside those tabs");
  s.look.pause(false);
  assert.equal(s.button("Game look").disabled,false);
});

test("an answer that comes after leaving starts nothing",async()=>{
  const module = deferred(), s = studio({module});
  s.button("Game look").click();
  await settle();
  s.button("Studio").click();
  module.resolve({ok:true,source:"effect",three:null});
  await settle();
  await settle();
  assert.equal(s.frames.length,0);
  assert.equal(s.badge(),"Studio view");
});

test("a failed effect says why, as text, and the studio view is back",async()=>{
  const s = studio(), frame = await s.start();
  frame.on.drawn();
  frame.on.fail({error:"<b>uFur</b> is not defined"});
  assert.equal(s.log.at(-1),"uncover");
  assert.match(s.badge(),/^Studio view.* · see Game look$/,"the reason is off the stage, where it hides nothing");
  assert.equal(s.note().textContent,"Game look stopped: <b>uFur</b> is not defined");
  assert.equal(s.note().querySelector("b"),null);
  await s.start();
  assert.equal(s.note().textContent,"","a new try clears the message");
  const module = deferred(), gone = studio({module});
  gone.button("Game look").click();
  module.reject(Error("No working extension with a live preview has this id."));
  await settle();
  await settle();
  assert.match(gone.note().textContent,/Game look stopped: No working extension/);
});

test("a refused effect leaves nothing on the stage",async()=>{
  const s = studio({refuse:"Reload this page first."});
  for (let i=0; i<2; i++) {
    await s.start();
    assert.match(s.note().textContent,/Game look stopped: Reload this page first/);
    assert.deepEqual(s.figure.children.map(c=>c.localName),["canvas","figcaption"]);
  }
  assert.deepEqual([s.live,s.log.includes("uncover")],[[],false],"the studio picture was never covered");
});

test("one button per live effect, and none without a preview or for a broken extension",()=>{
  const names = s=>s.foot.querySelectorAll("button").map(b=>b.textContent);
  assert.deepEqual(names(studio()),["Studio","Game look"]);
  assert.deepEqual(names(studio({cards:[{...WET_COAT,values:DRY},{...SNOW,values:DRY}]})),["Studio","Wet coat","Snow"]);
  for (const s of [studio({cards:[{...CLOAK,preview:undefined,values:{}}],engine:"unity"}),studio({cards:[{...WET_COAT,problem:"x"}]}),
    studio({cards:[]})]) assert.equal(s.foot.querySelector(".cs-look-switch").hidden,true);
  assert.equal(studio({cards:[]}).foot.querySelector(".cs-badge").hidden,true);
});

test("the effect's own checks are advice in Export, before and after it has run",async()=>{
  const s = studio({cards:[{...WET_COAT,values:DRY},{...SNOW,preview:undefined,values:DRY}]});
  const box = new El("div");
  s.look.advice(box);
  assert.match(box.textContent,/Wet coat: not checked yet/);
  assert.doesNotMatch(box.textContent,/Snow/,"nothing to check");
  const frame = await s.start();
  frame.on.check({rows:[{ok:true,text:"Coat material found"},{ok:false,text:"<i>No fur map</i>"}]});
  const lines = box.querySelectorAll("p");
  assert.deepEqual(lines.map(p=>[p.textContent,p.dataset.level]),
    [["Wet coat: Coat material found",undefined],["Wet coat: <i>No fur map</i>","warning"]]);
  s.look.use();
  assert.match(box.textContent,/not checked yet|^$/,"another model has not been checked");
  const none = new El("div");
  studio({cards:[]}).look.advice(none);
  assert.equal(none.textContent,"");
});

test("the frame is fetched by a click, never with the page",()=>{
  const read = file=>readFileSync(new URL("../client/"+file,import.meta.url),"utf8");
  assert.doesNotMatch(read("look-stage.js")+read("main.js"),/from "\.\/stage-(frame|bridge)\.js"/);
});
