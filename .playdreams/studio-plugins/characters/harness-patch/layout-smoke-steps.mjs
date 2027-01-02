// Two parts of layout-smoke.mjs, which passes its helpers: the camera with the draft switch, and the
// questions about unsaved edits with the Game look tab.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "node:crypto";
import { EFFECT, GAME, STAGE, WET_COAT } from "../tests/extension-fixtures.mjs";
import { draftModel, FOX } from "./layout-smoke-data.mjs";

export async function viewSteps({page,snap,tab,card,loaded,open,clip,caption,stage,clock,frame}) {
  // The view bar: named views, spin and a reset that shows the whole model at any width.
  await open(1600,900,"?id=fox");
  const views = page.locator(".cs-views"), view = name=>views.getByRole("button",{name,exact:true});
  const still = async()=>{
    await page.mouse.move(1,1);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    return stage.screenshot();
  };
  /** The outer columns of the stage hold only background, so nothing is cropped. */
  const whole = async()=>page.evaluate(async png=>{
    const image = await createImageBitmap(await (await fetch("data:image/png;base64,"+png)).blob());
    const canvas = Object.assign(document.createElement("canvas"),{width:image.width,height:image.height}), ctx = canvas.getContext("2d");
    ctx.drawImage(image,0,0);
    return [3,image.width-15].every(x=>{
      const column = ctx.getImageData(x,60,1,image.height-130).data;
      return column.every((v,i)=>Math.abs(v-column[i%4])<6);
    });
  },(await still()).toString("base64"));
  /** The view buttons that say the camera stands there. */
  const marked = ()=>views.locator('span:not(:has([aria-label="Zoom out"])) [aria-pressed="true"]').allInnerTexts();
  assert.deepEqual(await marked(),[],"the opening view has no button");
  const shots = {};
  for (const name of ["Front","3/4","Left","Right","Back"]) {
    await view(name).click();
    shots[name] = await still();
    assert(await whole(),name+" shows the whole fox");
    assert.deepEqual(await marked(),[name]);
    await snap("layout-view-"+name.replace("/","-"));
  }
  assert.equal(new Set(Object.values(shots).map(b=>b.toString("base64"))).size,5,"five different views");
  await view("Reset view").click();
  assert.deepEqual(await marked(),[]);
  const reset = await still();
  await view("Zoom in").click();
  assert(!reset.equals(await still()));
  await view("Back").click();
  await view("Reset view").click();
  assert(reset.equals(await still()),"Reset always lands on the same view");
  await tab("Sources");
  await view("Reset view").click();
  assert(await whole(),"a narrow stage shows the whole fox after Reset");
  await snap("layout-reset-sources");
  await tab("Overview");
  await view("Spin").click();
  const before = await still();
  await page.waitForTimeout(300);
  assert(!before.equals(await still()),"spin turns a paused model");
  assert.equal(await view("Spin").getAttribute("aria-pressed"),"true");
  await view("Left").click();
  const place = await stage.boundingBox();
  await page.mouse.move(place.x+200,place.y+200);
  await page.mouse.down();
  await page.mouse.move(place.x+230,place.y+200,{steps:3});
  await page.mouse.up();
  assert.deepEqual(await marked(),[],"an orbit clears the marked view and stops the spin");
  const after = await still();
  await page.waitForTimeout(200);
  assert(after.equals(await still()),"a drag stops it");
  await view("Spin").click();
  await tab("Face");
  await views.waitFor({state:"hidden"});
  await snap("layout-face-front");
  await tab("Overview");
  await views.waitFor();
  assert.equal(await view("Spin").getAttribute("aria-pressed"),"false","Face stops it too");

  // Save image: the stage at its rendered size, with the overlays that are on and nothing else.
  await clip.selectOption({label:"Walk"});
  await frame.fill("9");
  await frame.press("Enter");
  await view("Left").click();
  const save = async()=>{
    const waiting = page.waitForEvent("download");
    await page.getByRole("button",{name:"Save image"}).click();
    const file = await waiting;
    return {name:file.suggestedFilename(),png:readFileSync(await file.path())};
  };
  /** Largest colour difference and size of a saved PNG against the canvas as the page shows it. */
  const against = ({png})=>page.evaluate(async([saved,shown])=>{
    const load = async b=>createImageBitmap(await (await fetch("data:image/png;base64,"+b)).blob());
    const [a,b] = [await load(saved),await load(shown)], canvas = document.querySelector(".cs-viewport canvas");
    const read = image=>{
      const c = Object.assign(document.createElement("canvas"),{width:b.width,height:b.height}), ctx = c.getContext("2d");
      ctx.drawImage(image,0,0,b.width,b.height);
      return ctx.getImageData(Math.round(b.width*.2),70,Math.round(b.width*.6),b.height-200).data;
    };
    const [x,y] = [read(a),read(b)];
    let far = 0;
    for (let i=0;i<x.length;i++) if (Math.abs(x[i]-y[i])>24) far++;
    return {size:a.width===canvas.width && a.height===canvas.height,far:far/x.length,colours:new Set(x).size};
  },[png.toString("base64"),shot]);
  let shot = (await still()).toString("base64");
  const walk = await save(), match = await against(walk);
  assert.equal(walk.name,"fox-r0-legacy-walk.png");
  assert(match.size && match.far<.002 && match.colours>20,"the PNG is the stage: "+JSON.stringify(match));
  await page.getByLabel("Skeleton").check();
  shot = (await still()).toString("base64");
  const bones = await save();
  assert(!bones.png.equals(walk.png) && (await against(bones)).far<.002,"an overlay that is on is in the image");
  await page.getByLabel("Skeleton").uncheck();

  // Workspace and draft at the same moment. The job is stubbed: no Blender runs here.
  const source = readFileSync(join(FOX,"revs/r0-legacy/model.glb")), edited = draftModel(source);
  const sha = b=>hash("sha256",b), json = body=>route=>route.fulfill({json:body});
  const report = page.waitForResponse(r=>r.url().includes("/validate?id=den-fox"));
  await open(1440,900,"?id=den-fox&pane=rig");
  const rig = await (await report).json();
  await page.evaluate(key=>localStorage.setItem(key,"job-1"),"cs-rig/den-fox/"+sha(source));
  await page.route("**/plugin/characters/regions?*",json({generation:"lab"}));
  await page.route("**/plugin/characters/job-review",json({character:"den-fox",rig,stats:null,lineage:{parent:"r0-legacy",job:"job-1",
    revision:"r1-3fa9c2",inputs:{glb:"sha256:"+sha(source),edit:{op:"rename",from:"Head",to:"Skull"}},outputs:{glb:"sha256:"+sha(edited)}}}));
  await page.route("**/plugin/characters/job-preview",json({engine:"web",profiles:[{name:"web",messages:[]}]}));
  await page.route("**/plugin/characters/job-model",route=>route.fulfill({body:edited}));
  const versions = page.locator(".cs-versions"), version = name=>versions.getByRole("button",{name});
  await page.reload();
  await loaded();
  assert.equal(await versions.isVisible(),false,"absent without a draft");
  await clip.selectOption({label:"Walk"});
  await stage.focus();
  await page.keyboard.press("Space");
  await frame.fill("9");
  await frame.press("Enter");
  await page.getByLabel("Playback speed").selectOption("0.5");
  await page.getByLabel("Lighting").selectOption("golden");
  await view("Left").click();
  await view("Zoom in").click();
  assert.deepEqual(await marked(),["Left"],"zoom keeps the side");
  const moment = await still(), time = await clock.innerText();
  await page.getByRole("button",{name:"Reopen rig draft"}).click();
  await version("Draft 3fa9").and(page.locator('[aria-pressed="true"]')).waitFor();
  await loaded();
  const same = async(label,index)=>{
    assert.equal(await clip.evaluate(el=>el.selectedOptions[0].text),"Walk",label);
    assert.equal(await clip.evaluate(el=>el.selectedIndex),index,label);
    assert.equal(await clock.innerText(),time,label);
    assert.equal(await page.getByLabel("Playback speed").inputValue(),"0.5",label);
    assert(moment.equals(await still()),label+": the same picture");
    assert.deepEqual(await marked(),["Left"],label);
  };
  await same("draft",1);
  await snap("layout-draft");
  await version("Workspace").click();
  await loaded();
  await same("workspace",12);
  // Unsaved work asks first, and the draft waits in the switch.
  await tab("Animation");
  await page.getByRole("button",{name:"Add at playhead"}).click();
  await version("Draft 3fa9").click();
  await page.locator(".cs-unsaved").getByRole("button",{name:"Keep editing"}).click();
  assert.equal(await version("Workspace").getAttribute("aria-pressed"),"true");
  await page.getByRole("button",{name:"Remove",exact:true}).click();
  await clip.selectOption({label:"Death"});
  await version("Draft 3fa9").click();
  await page.locator(".cs-unsaved").getByRole("button",{name:"Discard"}).click();
  await caption.filter({hasText:"Death is not in this version"}).waitFor();
  assert.equal(await clip.evaluate(el=>el.selectedIndex),0);
  // Face opened while the other version loads: at rest, with nothing playing behind the hidden bar.
  await clip.selectOption({label:"Walk"});
  await page.getByLabel("Playback speed").selectOption("0.5");
  let release;
  const held = new Promise(done=>{ release = done; }), model = "**/plugin/characters/model?*";
  await page.route(model,async route=>{ await held; await route.continue(); });
  await version("Workspace").click();
  await tab("Face");
  release();
  await page.locator(".cs-face").getByText("ARKit shapes",{exact:false}).first().waitFor();
  await page.unroute(model);
  await page.waitForTimeout(300);
  const one = await still();
  await page.waitForTimeout(300);
  assert(one.equals(await still()),"nothing plays in Face");
  await tab("Animation");
  await loaded();
  assert.deepEqual([await clip.evaluate(el=>el.selectedIndex),await page.getByLabel("Playback speed").inputValue()],[0,"0.5"]);
  await version("Draft 3fa9").click();
  await version("Draft 3fa9").and(page.locator('[aria-pressed="true"]')).waitFor();
  await loaded();
  // From Face, the camera from before Face comes along.
  await view("Right").click();
  await tab("Overview");
  const rest = await still();
  await tab("Face");
  await version("Workspace").click();
  await version("Workspace").and(page.locator('[aria-pressed="true"]')).waitFor();
  await page.locator(".cs-face").getByText("ARKit shapes",{exact:false}).first().waitFor();
  await tab("Overview");
  await loaded();
  assert(rest.equals(await still()),"the same camera after Face");
  // Export checks the version on the stage. Only a baked tint can be published, not this rig draft.
  const publish = page.getByRole("button",{name:"Publish to game"});
  // The fox's own GLB fails the export checks, which is an answer too.
  const exported = page.locator(".cs-export").filter({hasText:"r0-legacy"}).locator("p").first();
  await tab("Export");
  await exported.waitFor();
  assert.equal(await publish.count(),0);
  await version("Draft 3fa9").click();
  await page.locator(".cs-export").getByText("Baked draft / r1-3fa9c2").waitFor();
  await page.locator(".cs-export").getByText("sha256:"+sha(edited).slice(0,12),{exact:false}).waitFor();
  await version("Workspace").click();
  await exported.waitFor();
  assert.equal(await publish.count(),0);
  await loaded();
  await card("fox").click();
  await loaded();
  assert.equal(await versions.isVisible(),false,"another character has no draft");
}

export async function editSteps({page,root,snap,tab,card,loaded,open,inView,clip,caption}) {
  // Unsaved edits ask before a character switch.
  const bar = page.locator(".cs-unsaved"), press = name=>bar.getByRole("button",{name,exact:true}).click();
  await open(1440,900,"?id=fox&pane=animation");
  await clip.selectOption({index:3});
  await page.getByRole("button",{name:"Add at playhead"}).click();
  await card("den-fox").click();
  await bar.getByText("Unsaved: Event markers. Discard and open Den Fox?").waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),"Keep editing");
  await bar.getByText("Fox has unsaved edits").waitFor();
  const editing = id=>card(id).locator(":scope > span").evaluate(el=>getComputedStyle(el,"::after").content);
  assert.deepEqual([await editing("fox"),await editing("den-fox")],['"Editing"',"none"],"one character is marked as edited");
  const fill = name=>bar.getByRole("button",{name,exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await fill("Discard"),"rgba(0, 0, 0, 0)");
  assert.notEqual(await fill("Keep editing"),"rgba(0, 0, 0, 0)","the main action is filled");
  await snap("layout-unsaved");
  await press("Keep editing");
  assert.equal(await page.getByRole("button",{name:"Remove",exact:true}).count(),1,"the marker is intact");
  assert.match(page.url(),/id=fox/,"the address waits for consent");
  await card("fox").click();
  assert.equal(await bar.count(),0,"the current character does nothing");
  await card("den-fox").click();
  await page.keyboard.press("Escape");
  assert.equal(await bar.count(),0);
  await card("head").click();
  await press("Discard");
  await caption.filter({hasNotText:"Opening"}).waitFor();
  assert.match(page.url(),/id=head/);
  await tab("Face");
  await page.getByLabel("jawOpen",{exact:true}).fill("0.6");
  await tab("Overview");
  await tab("Face");
  assert.equal(await page.getByLabel("jawOpen",{exact:true}).inputValue(),"0.6");
  await card("fox").click();
  await bar.getByText("Unsaved: Face expression. Discard and open Fox?").waitFor();
  await press("Keep editing");
  await page.getByRole("button",{name:"Zero sliders"}).click();
  await card("fox").click();
  assert.equal(await bar.count(),0);
  await tab("Animation");
  await loaded();

  // Game look: absent without an extension. With one, change, reset, save, and ask before a switch.
  await open(1440,900,"?id=fox");
  assert.equal(await page.getByRole("button",{name:"Game look"}).count(),0);
  const put = (rel,data)=>{ mkdirSync(join(root,rel,".."),{recursive:true}); writeFileSync(join(root,rel),data); };
  put(STAGE,EFFECT);
  put(GAME+"/local-wet-coat/extension.json",JSON.stringify(WET_COAT));
  put(GAME+"/local-broken/extension.json","{");
  // The page was opened before the project had an extension: its looser header may run no effect.
  assert.match(await page.evaluate(async()=>{
    const {createStage} = await import("/art-studio/assets/characters/stage-frame.js");
    try { return String(createStage({host:document.body,on:{}})); } catch (error) { return error.message; }
  }),/Reload this page first/);
  const runs = [];
  page.on("request",r=>/extension-module|stage-frame/.test(r.url()) && runs.push(r.url()));
  await open(1440,900,"?id=fox");
  await tab("Game look");
  const looks = page.locator(".cs-looks"), wet = looks.getByLabel("Wetness"), saveLook = looks.getByRole("button",{name:"Save"});
  await looks.getByText("Not saved: the game uses its own default").waitFor();
  await looks.getByText("extension.json is not a JSON object.").waitFor();
  await wet.fill("0.4");
  await saveLook.click();
  await looks.getByText("Saved",{exact:true}).waitFor();
  const savedLook = join(root,"art/characters/fox/extensions/web/local-wet-coat.json");
  assert.deepEqual(JSON.parse(readFileSync(savedLook,"utf8")).values,{wetness:.4,fur:0});
  await snap("layout-game-look");
  await looks.getByRole("button",{name:"Use defaults"}).click();
  assert.equal(await wet.inputValue(),"0");
  await tab("Overview");
  await tab("Game look");
  assert.equal(await wet.inputValue(),"0","another tab keeps the edit");
  await card("den-fox").click();
  await page.locator(".cs-unsaved").getByText("Unsaved: Wet coat.",{exact:false}).waitFor();
  await page.locator(".cs-unsaved").getByRole("button",{name:"Keep editing"}).click();
  assert.equal(await wet.inputValue(),"0");
  assert.match(page.url(),/id=fox/);
  await card("den-fox").click();
  await page.locator(".cs-unsaved").getByRole("button",{name:"Discard"}).click();
  await looks.getByText("Not saved: the game uses its own default").waitFor();
  await card("fox").click();
  await looks.getByText("Saved",{exact:true}).waitFor();
  assert.equal(await wet.inputValue(),"0.4");
  await page.reload();
  await looks.getByText("Saved",{exact:true}).waitFor();
  assert.equal(await wet.inputValue(),"0.4","a reload opens the same tab");
  await loaded();
  await inView(".cs-transport","with eight tabs");
  assert.deepEqual(runs,[],"no effect starts by itself");
}
