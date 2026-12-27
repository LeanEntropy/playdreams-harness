import { test } from "node:test";
import assert from "node:assert/strict";
import { imageName, saveButton, saveImage } from "../client/save-image.js";
import { installDom, settle } from "./dom.mjs";

test("an image is named after the character, the version and the clip",()=>{
  assert.equal(imageName("fox","r0-legacy","AnimalArmature|Idle_2"),"fox-r0-legacy-idle_2.png");
  assert.equal(imageName("fox","r0-legacy"),"fox-r0-legacy-rest.png");
  assert.equal(imageName("den-fox","r1-3fa9c2d4e5f60718","Walk",true),"den-fox-draft-3fa9c2d4-walk.png");
  assert.equal(imageName("fox","r0-legacy","a|../../Käse: \"x\"  y"),"fox-r0-legacy-k-se-x-y.png");
  assert.equal(imageName("fox","r0-legacy","***"),"fox-r0-legacy-clip.png");
  assert(imageName("fox","r0-legacy","x".repeat(300)).length<100);
});

test("saving is one local download, and an empty picture is refused",async()=>{
  const restore = installDom(), clicked = [], freed = [], {createObjectURL,revokeObjectURL} = URL;
  URL.createObjectURL = blob=>"blob:"+blob;
  URL.revokeObjectURL = url=>freed.push(url);
  const make = document.createElement;
  document.createElement = tag=>Object.assign(make(tag),{click() { clicked.push([this.localName,this.href,this.download]); }});
  try {
    await saveImage({toBlob:done=>done("png")},"fox.png",0);
    assert.deepEqual(clicked,[["a","blob:png","fox.png"]]);
    await new Promise(done=>setTimeout(done,5));
    await settle();
    assert.deepEqual(freed,["blob:png"]);
    await assert.rejects(saveImage({toBlob:done=>done(null)},"fox.png"),/could not be saved/);
    assert.equal(clicked.length,1);
  } finally {
    Object.assign(URL,{createObjectURL,revokeObjectURL});
    restore();
  }
});

test("Game look switches Save image off with a reason, and the way back switches it on",()=>{
  const restore = installDom(), tools = document.createElement("div");
  let saved = 0;
  try {
    const save = saveButton(tools,()=>saved++), button = tools.querySelector("button"), why = tools.querySelector("small");
    const reason = ()=>why.hidden ? null : tools.querySelector("#"+button.getAttribute("aria-describedby"))?.textContent;
    button.click();
    assert.deepEqual([saved,button.getAttribute("aria-disabled"),button.getAttribute("aria-describedby"),reason()],[1,"false",null,null]);
    save.off(true);
    button.click();
    assert.deepEqual([saved,button.getAttribute("aria-disabled"),reason()],[1,"true","Only in Studio view"]);
    assert.equal(button.disabled || button.inert,false,"the keyboard still reaches it");
    save.off(false);
    button.click();
    assert.deepEqual([saved,button.getAttribute("aria-describedby"),reason()],[2,null,null]);
  } finally { restore(); }
});
