// The publish part of Export: with Game look settings the values are listed before the click, and the
// click carries that list's digest. Afterwards it says what the engine still needs.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { publishPanel } from "../client/publish.js";
import { El, installDom, settle } from "./dom.mjs";

let restore, box;
beforeEach(()=>{ restore=installDom(); box=new El("div"); document.body.append(box); });
afterEach(()=>restore());
const LINE="Wet coat: Wetness 0.4, Fur length 0.06";
const button=()=>box.querySelector("button");
const rows=()=>box.querySelectorAll("li").map(li=>li.textContent);
const text=()=>box.querySelectorAll("p,small").map(e=>e.textContent).join(" | ");
const plan=(line=LINE,digest="d1")=>({plan:{includes:line && {extensions:[line]}},planDigest:digest});
const refused=(code,message)=>Object.assign(Error(message),{code,status:409});

test("without Game look settings nothing is asked first and the click sends no digest",async()=>{
  const sent=[];
  publishPanel(box,{name:"Fox",looks:false,bake:{plan:()=>assert.fail("asked"),
    publish:async d=>{ sent.push(d); return {manifestHash:"a".repeat(64)}; }}});
  assert.equal(button().textContent,"Publish to game");
  assert.equal(button().dataset.action,"char_publish");
  await button().onclick();
  assert.deepEqual(sent,[undefined]);
  assert.match(text(),/Published \/ manifest a{12}/);
  assert.equal(button().disabled,true);
});

test("the values are listed before the click, and the click means that list",async()=>{
  const sent=[];
  publishPanel(box,{name:"Fox",looks:true,bake:{plan:async()=>plan(),publish:async d=>{ sent.push(d); return {manifestHash:"b"}; }}});
  assert.equal(button().disabled,true,"no click before the list is there");
  await settle();
  assert.deepEqual(rows(),[LINE]);
  assert.equal(button().disabled,false);
  await button().onclick();
  assert.deepEqual(sent,["d1"]);
});

test("a value changed since: refused, the new list is shown, the next click means that one",async()=>{
  const sent=[], plans=[plan(),plan("Wet coat: Wetness 1, Fur length 0.06","d2")];
  publishPanel(box,{name:"Fox",looks:true,bake:{plan:async()=>plans.shift(),publish:async d=>{
    sent.push(d);
    if (d==="d1") throw refused("PLAN_CHANGED","What would be published changed. Check the list, then publish again.");
    return {manifestHash:"b"};
  }}});
  await settle();
  await button().onclick();
  await settle();
  assert.deepEqual(rows(),["Wet coat: Wetness 1, Fur length 0.06"]);
  assert.match(text(),/Not published: What would be published changed/);
  assert.equal(button().disabled,false);
  await button().onclick();
  assert.deepEqual(sent,["d1","d2"]);
});

test("a plan that is refused says why, and can be tried again",async()=>{
  let bad=true;
  publishPanel(box,{name:"Fox",looks:true,bake:{publish(){},plan:async()=>{
    if (bad) throw refused("MANIFEST_TOO_LARGE","The manifest would be 1,048,600 bytes. The limit is 1,048,576.");
    return plan();
  }}});
  await settle();
  assert.match(text(),/1,048,600 bytes/);
  assert.equal(button().textContent,"Check again");
  bad=false;
  await button().onclick();
  await settle();
  assert.deepEqual(rows(),[LINE]);
  assert.equal(button().textContent,"Publish to game");
});

test("what the engine still needs is said after the publish",async()=>{
  const after=async result=>{
    box.replaceChildren();
    publishPanel(box,{name:"Den Fox",id:"den-fox",looks:false,bake:{publish:async()=>({manifestHash:"b",...result})}});
    await button().onclick();
    return text();
  };
  assert.doesNotMatch(await after({}),/Godot|Unity/);
  const godot=await after({reimportInGodot:["den-fox/den-fox.ab.glb.import","fox/fox.cd.glb.import"]});
  assert.match(godot,/Godot may still show the earlier Den Fox and fox/);
  assert.match(godot,/select den-fox\/den-fox\.ab\.glb and fox\/fox\.cd\.glb.*click Reimport/);
  const old=await after({updateGodotImporter:true,reimportInGodot:["fox/fox.cd.glb.import"]});
  assert.match(old,/import script in your Godot game is an earlier or edited version.*Ask Claude to update it and to reimport/);
  const unity=await after({importInUnity:"Assets/Characters/manifest.json"});
  assert.match(unity,/Unity does not have it yet.*select Assets\/Characters\/manifest\.json.*Assets > PlayDreams > Import Character Manifest/);
  assert.match(unity,/earlier model stay as they are/);
});
