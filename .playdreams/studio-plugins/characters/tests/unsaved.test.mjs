import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createUnsaved } from "../client/unsaved.js";
import { El, installDom } from "./dom.mjs";

let restore, host, edits, unsaved, ran;
beforeEach(()=>{
  restore = installDom();
  host = new El("div");
  document.body.append(host);
  host.append(document.createElement("nav"));
  unsaved = createUnsaved(host);
  edits = unsaved.start();
  ran = [];
});
afterEach(()=>restore());
const bar = ()=>host.querySelector(".cs-unsaved");
const press = text=>bar().querySelectorAll("button").find(b=>b.textContent===text).click();
const go = name=>()=>ran.push(name);

test("nothing unsaved leaves at once",()=>{
  edits.leave(go("den"),"open Den Fox");
  assert.deepEqual(ran,["den"]);
  assert.equal(bar(),null);
});

test("the question names whose edits these are, and Keep editing comes first",()=>{
  edits = unsaved.start("Fox");
  edits.set("rig-map","Rig map",true);
  edits.leave(go("den"),"open Den Fox");
  assert.equal(bar().querySelector("b").textContent,"Fox has unsaved edits");
  assert.deepEqual(bar().querySelectorAll("button").map(b=>b.textContent),["Keep editing","Discard"]);
  assert.equal(document.activeElement.textContent,"Keep editing");
});

test("two edits are both named, and saving one keeps the other",()=>{
  edits.set("events:0","Event markers",true);
  edits.set("events:2","Event markers",true);
  edits.set("rig-map","Rig map",true);
  edits.leave(go("den"),"open Den Fox");
  assert.equal(host.firstChild,bar(),"at the top of the inspector");
  assert.equal(bar().querySelector("p").textContent,"Unsaved: Event markers, Rig map. Discard and open Den Fox?");
  edits.set("rig-map","Rig map",false);
  assert.equal(bar().querySelector("p").textContent,"Unsaved: Event markers. Discard and open Den Fox?");
  assert.equal(edits.has("rig-map"),false);
  assert.equal(edits.has("events:2"),true);
  edits.set("events:0","Event markers",false);
  edits.set("events:2","Event markers",false);
  assert.equal(bar(),null,"nothing is left to ask about");
  assert.deepEqual(ran,[],"a save does not switch by itself");
});

test("Discard runs the last target once and clears what it asked about",()=>{
  edits.set("ext:wet-coat","Wet coat",true);
  edits.leave(go("den"),"open Den Fox");
  edits.leave(go("stag"),"open Stag");
  assert.match(bar().querySelector("p").textContent,/open Stag\?$/);
  const discard = bar().querySelectorAll("button").find(b=>b.textContent==="Discard");
  discard.click();
  discard.click();
  assert.deepEqual(ran,["stag"]);
  assert.equal(edits.has("ext:wet-coat"),false);
  assert.equal(bar(),null);
});

test("Keep editing and Escape keep the edit and return the focus",()=>{
  const card = document.createElement("button");
  document.body.append(card);
  edits.set("note","Fix request note",true);
  for (const keep of [()=>press("Keep editing"),
    ()=>bar().dispatchEvent(Object.assign(new Event("keydown",{bubbles:true}),{key:"Escape"}))]) {
    card.focus();
    edits.leave(go("den"),"open Den Fox");
    assert.equal(document.activeElement.textContent,"Keep editing");
    keep();
    assert.equal(bar(),null);
    assert.equal(document.activeElement,card);
    assert.equal(edits.has("note"),true);
  }
  assert.deepEqual(ran,[]);
});

test("Discard returns the focus to what asked, or to the chosen character when that is gone",()=>{
  const [card,chosen] = [document.createElement("button"),document.createElement("button")];
  document.body.append(card,chosen);
  const ask = next=>{
    unsaved = createUnsaved(host,()=>chosen);
    edits = unsaved.start();
    edits.set("note","Fix request note",true);
    card.focus();
    edits.leave(next,"open Den Fox");
    press("Discard");
  };
  ask(go("den"));
  assert.equal(document.activeElement,card);
  ask(()=>card.remove());
  assert.equal(document.activeElement,chosen);
  const own = document.createElement("input");
  document.body.append(card,own);
  ask(()=>own.focus());
  assert.equal(document.activeElement,own,"a target that takes the focus keeps it");
});

test("limited keys ignore other edits",()=>{
  edits.set("events:0","Event markers",true);
  edits.leave(go("tab"),"open Parts",["bones"]);
  assert.deepEqual(ran,["tab"]);
  edits.set("bones","Bone endpoints",true);
  edits.leave(go("parts"),"open Parts",["bones"]);
  assert.equal(bar().querySelector("p").textContent,"Unsaved: Bone endpoints. Discard and open Parts?");
  press("Discard");
  assert.deepEqual(ran,["tab","parts"]);
  assert.equal(edits.has("events:0"),true,"other edits stay");
});

test("the list of an earlier model is inert",()=>{
  edits.set("spring","Spring settings",true);
  edits.leave(go("den"),"open Den Fox");
  const next = unsaved.start();
  assert.equal(bar(),null);
  next.set("rig-map","Rig map",true);
  edits.set("rig-map","Rig map",false);
  edits.leave(go("late"),"open the draft");
  assert.equal(edits.has("spring"),false);
  assert.equal(next.has("rig-map"),true);
  assert.deepEqual(ran,[]);
});
