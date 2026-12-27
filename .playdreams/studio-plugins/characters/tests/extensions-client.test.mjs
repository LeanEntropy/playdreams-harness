import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extensionsPane, hasExtensions } from "../client/extensions.js";
import { createUnsaved } from "../client/unsaved.js";
import { extensionValues, saveValues } from "../server/extension-values.mjs";
import { listExtensions } from "../server/extensions.mjs";
import { El, deferred, installDom, settle, type } from "./dom.mjs";
import { CLOAK, WET_COAT, project } from "./extension-fixtures.mjs";

const LOOK = {...WET_COAT,id:"local-look",label:"Every field",preview:undefined,fields:[
  {key:"gloss",type:"range",label:"Gloss",min:0,max:1,step:.1,default:.5},
  {key:"glow",type:"toggle",label:"Glow",default:true},
  {key:"tint",type:"colour",label:"Tint",default:"#aabbcc"},
  {key:"season",type:"choice",label:"Season",options:["summer","<b>winter</b>"],default:"summer"}
]};

let restore, host, edits, p, ctx, sent;
beforeEach(()=>{
  restore = installDom();
  host = new El("div");
  document.body.append(host);
  edits = createUnsaved(host).start();
  p = project();
  p.fox();
  ctx = {paths:{characters:join(p.root,"art/characters")},extensions:{engine:"web",roots:p.host().roots}};
  sent = [];
});
afterEach(()=>restore());

/** The page's fetch on the real reader and writer: a refusal is thrown with its code and words. */
async function api(url,options) {
  const [route,query] = url.split("?"), args = new URLSearchParams(query);
  if (route==="plugin/characters/extensions") return {extensions:listExtensions(ctx.extensions.roots,"web")};
  assert.equal(route,"plugin/characters/extension-values");
  if (!options) return {...extensionValues(ctx,args.get("id")),generation:"g"};
  assert.deepEqual([options.method,options.generation],["POST","g"]);
  sent.push(options.body);
  const answer = saveValues(ctx,args.get("id"),args.get("extension"),options.body,()=>true);
  if (!answer?.ok) throw Object.assign(Error(answer?.error),{code:answer?.code});
  return answer;
}
async function open(fetch=api) {
  const panel = new El("div");
  host.append(panel);
  extensionsPane(panel,"fox",fetch,edits);
  await settle();
  return panel;
}
const button = (root,name)=>root.querySelectorAll("button").find(b=>b.textContent===name);
const field = (root,name)=>root.querySelectorAll("label").find(l=>l.textContent.startsWith(name)).querySelector("input,select");
const status = root=>root.querySelector('[role="status"]').textContent;
const record = id=>JSON.parse(readFileSync(join(ctx.paths.characters,`fox/extensions/web/${id}.json`),"utf8"));

test("there is a tab only when this project's engine has an extension",async()=>{
  assert.equal(await hasExtensions(api),false);
  p.add(CLOAK);
  assert.equal(await hasExtensions(api),false,"another engine's extension");
  p.add(WET_COAT);
  assert.equal(await hasExtensions(api),true);
  assert.equal(await hasExtensions(async()=>{ throw Error(); }),false,"an older host has no such route");
});

test("each field type has one labelled control, and Save writes them all",async()=>{
  p.add(LOOK);
  const root = await open();
  assert.deepEqual(root.querySelectorAll("label input,label select").map(el=>el.type || el.localName),
    ["range","checkbox","color","select"]);
  assert.match(root.textContent,/Every field/);
  for (const label of root.querySelectorAll("label"))
    assert.equal(label.querySelectorAll("input,select,output,button,textarea").length,1,"the label names its control");
  assert.match(status(root),/Not saved: the game uses its own default/);
  assert.equal(field(root,"Season").options[1].textContent,"<b>winter</b>","text, never markup");
  assert.equal(edits.has("ext:local-look"),false);
  type(field(root,"Gloss"),"0.7");
  assert.match(root.textContent,/0\.7/);
  field(root,"Glow").click();
  type(field(root,"Tint"),"#112233");
  type(field(root,"Season"),"<b>winter</b>","change");
  assert.equal(edits.has("ext:local-look"),true);
  button(root,"Save").click();
  await settle();
  assert.deepEqual(record("local-look").values,{gloss:.7,glow:false,tint:"#112233",season:"<b>winter</b>"});
  assert.equal(edits.has("ext:local-look"),false);
  assert.match(status(root),/^Saved/);
  assert.equal(button(root,"Save").disabled,true);
});

test("Use defaults resets the fields, and going back to the saved values is no edit",async()=>{
  p.add(LOOK);
  const root = await open();
  type(field(root,"Gloss"),"0.9");
  button(root,"Use defaults").click();
  assert.equal(Number(field(root,"Gloss").value),.5);
  assert.equal(edits.has("ext:local-look"),false);
  type(field(root,"Gloss"),"0.9");
  button(root,"Save").click();
  await settle();
  button(root,"Use defaults").click();
  assert.equal(edits.has("ext:local-look"),true,"the saved value is not the default");
  button(root,"Save").click();
  await settle();
  assert.equal(record("local-look").values.gloss,.5);
});

test("a saved value between two steps stays as it is until that field is changed",async()=>{
  p.add(LOOK);
  saveValues(ctx,"fox","local-look",{previous:null,values:{gloss:.123}},()=>true);
  const root = await open();
  assert.match(root.textContent,/0\.123/);
  field(root,"Glow").click();
  button(root,"Save").click();
  await settle();
  assert.equal(record("local-look").values.gloss,.123);
});

test("a broken extension is one card with its reason beside a working one",async()=>{
  p.add({...WET_COAT,api:9,id:"local-future",label:"Future"});
  p.add(WET_COAT);
  const root = await open();
  assert.match(root.textContent,/Future needs studio extension API 9/);
  type(field(root,"Wetness"),"0.4");
  button(root,"Save").click();
  await settle();
  assert.equal(record("local-wet-coat").values.wetness,.4);
  assert.equal(root.querySelectorAll("button").filter(b=>b.textContent==="Save").length,1);
});

test("switching character with unsaved values asks, and Keep editing keeps them",async()=>{
  p.add(WET_COAT);
  const root = await open(), left = [];
  type(field(root,"Wetness"),"0.4");
  edits.leave(()=>left.push("den-fox"),"open Den Fox");
  assert.match(host.querySelector(".cs-unsaved p").textContent,/Wet coat.*open Den Fox/);
  button(host,"Keep editing").click();
  assert.deepEqual(left,[]);
  assert.equal(field(root,"Wetness").value,"0.4");
});

test("a stale save is refused, stays unsaved, and offers the newer values after asking",async()=>{
  p.add(WET_COAT);
  const root = await open();
  saveValues(ctx,"fox","local-wet-coat",{previous:null,values:{wetness:.9,fur:.05}},()=>true);
  type(field(root,"Wetness"),"0.4");
  button(root,"Save").click();
  await settle();
  assert.equal(record("local-wet-coat").values.wetness,.9);
  assert.match(status(root),/changed since you opened them/);
  assert.equal(edits.has("ext:local-wet-coat"),true);
  assert.equal(field(root,"Wetness").value,"0.4");
  button(root,"Read again").click();
  button(host,"Discard").click();
  await settle();
  assert.equal(Number(field(root,"Wetness").value),.9);
  assert.equal(edits.has("ext:local-wet-coat"),false);
  type(field(root,"Wetness"),"0.4");
  button(root,"Save").click();
  await settle();
  assert.equal(record("local-wet-coat").values.wetness,.4);
});

test("fields are locked while a save runs, and a failed save can be tried again",async()=>{
  p.add(WET_COAT);
  let wait;
  const root = await open((url,options)=>options ? (wait = deferred()).promise : api(url));
  type(field(root,"Wetness"),"0.4");
  button(root,"Save").click();
  assert.equal(root.querySelector("fieldset").disabled,true);
  wait.reject(Error("The studio is gone."));
  await settle();
  assert.equal(root.querySelector("fieldset").disabled,false);
  assert.match(status(root),/Not saved.*The studio is gone/);
  assert.equal(edits.has("ext:local-wet-coat"),true);
  assert.equal(button(root,"Save").disabled,false);
});

test("settings that cannot be read say so and can be read again",async()=>{
  p.add(WET_COAT);
  let broken = true;
  const root = await open((...a)=>broken ? Promise.reject(Error()) : api(...a));
  assert.match(root.textContent,/cannot be read/);
  broken = false;
  button(root,"Try again").click();
  await settle();
  assert.equal(Number(field(root,"Wetness").value),0);
});
