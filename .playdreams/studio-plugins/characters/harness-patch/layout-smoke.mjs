// Opt-in browser check of the 3D Character Studio layout and controls (plan 2026-12-22). The caller
// supplies the browser and a studio on a disposable project (layoutProject seeds one):
//   layoutSmoke({ page, url, captures, root }) -> results
// `page` has a session and the chat panel; `url` is /art-studio/characters. Only the Game look step saves,
// into `root`, the disposable project.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { editSteps, viewSteps } from "./layout-smoke-steps.mjs";
import { sketchfabSteps } from "./sketchfab-smoke-steps.mjs";
import { lookSteps } from "./look-smoke-steps.mjs";
export { layoutProject } from "./layout-smoke-data.mjs";

export async function layoutSmoke({page,url,captures,root}) {
  const results = {}, errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  if (captures) mkdirSync(captures,{recursive:true});
  const snap = name=>captures && page.screenshot({path:join(captures,name+".png")});
  const box = selector=>page.locator(selector).first().evaluate(el=>{
    const {left,top,right,bottom} = el.getBoundingClientRect();
    return {left,top,right,bottom};
  });
  const tab = name=>page.locator(".cs-tabs").getByRole("button",{name,exact:true}).click();
  const card = id=>page.locator(`[data-char="${id}"]`);
  const loaded = ()=>page.waitForFunction(()=>document.querySelector(".cs-transport")?.hidden===false,null,{timeout:30000});
  async function open(width,height,query="?id=fox") {
    await page.setViewportSize({width,height});
    await page.goto(url+query);
    await loaded();
  }
  /** Bottom edge inside the window without scrolling, once the size has settled. */
  async function inView(selector,label) {
    await page.waitForFunction(s=>{
      const r = document.querySelector(s).getBoundingClientRect();
      return r.height>0 && r.top>=0 && r.bottom<=innerHeight;
    },selector,{timeout:3000}).catch(async()=>assert.fail(`${label}: ${selector} is at ${JSON.stringify(await box(selector))}`));
  }

  // The play bar, with no window resize at any point.
  for (const [width,height] of [[1600,900],[1920,1080]]) {
    const size = width+"x"+height;
    await open(width,height);
    await inView(".cs-transport",size+" first load");
    await snap("layout-"+size);
    await card("den-fox").click();
    await loaded();
    await inView(".cs-transport",size+" after a switch");
    await tab("Face");
    await page.locator(".cs-transport").waitFor({state:"hidden"});
    await tab("Animation");
    await inView(".cs-transport",size+" after Face");
    const settings = page.locator(".cs-settings summary");
    await settings.click();
    await page.locator(".cs-destination").waitFor();
    await inView(".cs-transport",size+" with Settings open");
    await settings.click();
    await inView(".cs-transport",size+" after Settings");
    results[size] = await box(".cs-transport");
  }

  // A laptop with the chat open: list on top, the inspector beside the stage.
  await open(1280,720);
  await page.locator("#sc-panel").waitFor();
  const beside = async label=>{
    await inView(".cs-transport",label);
    await inView(".cs-tabs",label);
    if (label!=="Filters open") await inView(".cs-budget",label);
    const row = await page.locator(".cs-transport > button, .cs-transport > select").evaluateAll(all=>all.map(el=>{
      const {top,bottom} = el.getBoundingClientRect();
      return Math.round((top+bottom)/2);
    }));
    assert(Math.max(...row)-Math.min(...row)<4,label+": the play bar's buttons share one row: "+row);
    const [stage,panel] = [await box(".cs-viewport"),await box(".cs-layout article")];
    assert(panel.left>=stage.right,label+": the inspector is beside the stage");
    results["1280x720 "+label] = {stage:Math.round(stage.right-stage.left),panel:Math.round(panel.left),bar:await box(".cs-transport")};
  };
  await beside("first load");
  await snap("layout-1280x720");
  const settings = page.locator(".cs-settings summary"), filters = page.locator(".cs-layout aside summary");
  await filters.click();
  const cards = await box("[data-char]"), menu = await box(".cs-layout aside select");
  assert(menu.top>=cards.bottom,"open Filters do not cover the cards");
  await beside("Filters open");
  await filters.click();
  await settings.click();
  await page.locator(".cs-destination").waitFor();
  await settings.click(); // open, it leaves less than the 240 px minimum: the page scrolls then
  await beside("both closed");
  // The chosen card comes into view inside its own row. The page stays where it is.
  await page.setViewportSize({width:1060,height:720});
  await card("fox").click();
  await loaded();
  const [row,chosen] = [await box(".cs-layout aside div"),await box('[data-char="fox"]')];
  assert(chosen.left>=row.left-1 && chosen.right<=row.right+1,"the chosen card is in view");
  await tab("Sources");
  assert((await box(".cs-layout article")).top>=(await box(".cs-preview")).bottom,"Sources is under the stage");
  await tab("Overview");
  await page.setViewportSize({width:820,height:900});
  await page.locator("[data-char]").first().waitFor();
  // One column: the header is one line, the buttons one row, and the inspector's tabs show it is there.
  await inView(".cs-tabs","820x900");
  assert((await box(".cs-stage .screen-head")).bottom-(await box(".cs-stage .screen-head")).top<60,"820x900: the header is one line");
  const middles = await page.locator(".cs-transport > button, .cs-transport > select").evaluateAll(all=>all.map(el=>{
    const {top,bottom} = el.getBoundingClientRect();
    return Math.round((top+bottom)/2);
  }));
  assert(Math.max(...middles)-Math.min(...middles)<4,"820x900: the play bar's buttons share one row: "+middles);
  for (const [width,height] of [[1600,900],[1440,900],[1280,720],[820,900]]) {
    await page.setViewportSize({width,height});
    await page.waitForTimeout(300);
    const {left,right} = await box(".cs-transport input");
    assert(right-left>=200,`${width}x${height}: the scrubber is ${Math.round(right-left)} px wide`);
    results["scrubber "+width] = Math.round(right-left);
  }
  await page.setViewportSize({width:820,height:900});
  await page.waitForTimeout(300);
  await snap("layout-820x900");

  // Every way to change the clip leaves the select, the stage and the panes in agreement.
  await open(1440,900,"?id=fox&pane=animation");
  const clip = page.getByLabel("Animation clip"), caption = page.locator(".cs-viewport figcaption");
  const markers = page.locator(".cs-animation legend",{hasText:"Event markers"});
  await clip.selectOption({index:3});
  await markers.waitFor();
  await tab("Rig");
  const pose = page.locator(".cs-pose");
  await pose.locator("summary").click();
  await caption.filter({hasText:"Test pose"}).waitFor();
  assert.equal(await pose.evaluate(el=>el.open),true,"the pose panel that is opening stays open");
  assert.equal(await clip.evaluate(el=>el.selectedIndex),0);
  await tab("Animation");
  assert.equal(await markers.count(),0,"Rest pose has no markers");
  await clip.selectOption({index:2});
  await tab("Face");
  await tab("Animation");
  assert.equal(await clip.evaluate(el=>el.selectedIndex),0,"Face works at rest");
  assert.equal(await markers.count(),0);
  assert.match(await caption.innerText(),/Rest pose/);

  // No model, a changed file and a lost download each say so, and no pane goes on loading.
  const idle = async()=>{
    for (const name of ["animation","face","parts","rig"]) {
      const text = await page.locator(".cs-"+name).first().evaluate(el=>el.textContent);
      assert.match(text,/Needs a loaded model\./,name);
      assert.doesNotMatch(text,/Loading|Opening/,name);
    }
  };
  await card("stag").click();
  await caption.filter({hasText:"No 3D model yet."}).waitFor();
  await idle();
  await card("broken").click();
  await caption.filter({hasText:"This model could not be checked. Revision missing, changed or unsupported."}).waitFor();
  await idle();
  await page.getByRole("button",{name:"Open Sources"}).click();
  assert.equal(await page.locator(".cs-tabs").getByRole("button",{name:"Sources"}).getAttribute("aria-pressed"),"true");
  await tab("Animation");
  const model = "**/plugin/characters/model?*";
  await page.route(model,route=>route.abort());
  await card("den-fox").click();
  await caption.filter({hasText:"Could not load the model."}).waitFor();
  assert.doesNotMatch(await caption.innerText(),/WebGL/);
  await idle();
  await page.unroute(model);
  await page.getByRole("button",{name:"Try again"}).click();
  await loaded();
  assert.equal(await page.evaluate(()=>document.activeElement?.tagName),"CANVAS");
  await page.locator(".cs-animation details").first().waitFor();

  // A clip can be chosen, stepped and replayed without a mouse, and only from the stage.
  await open(1440,900,"?id=fox&pane=animation");
  const stage = page.getByLabel("3D preview",{exact:true}), clock = page.locator(".cs-transport span");
  const control = name=>page.locator(".cs-transport").getByRole("button",{name,exact:true});
  await control("Next clip").focus();
  await page.keyboard.press("Enter");
  assert.equal(await clip.evaluate(el=>el.selectedIndex),1);
  await stage.focus();
  await page.keyboard.press("Space");
  await control("Play").waitFor();
  const frame = page.getByLabel("Frame",{exact:true});
  await frame.press("ArrowUp"); // it may have paused inside frame 10, and typing 10 then changes nothing
  await frame.fill("10");
  await frame.press("Enter");
  assert.match(await clock.innerText(),/^0\.33 /);
  await stage.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await frame.inputValue(),"11");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await frame.inputValue(),"9");
  await snap("layout-keys");
  const held = await clock.innerText();
  for (const field of [page.getByLabel("Search characters"),page.locator("#sc-panel textarea").first()]) {
    await field.click();
    await page.keyboard.type("a b");
    await page.keyboard.press("ArrowLeft");
    await field.fill("");
  }
  assert.equal(await clock.innerText(),held,"typing never moves the model");
  await control("Loop").click();
  await stage.focus();
  await page.keyboard.press("Space");
  await control("Play").waitFor();
  const [at,end] = (await clock.innerText()).split(/[ /s]+/);
  assert.equal(at,end,"stopped on the last pose");

  // The clip list, the select and the stage agree, whoever changes the clip.
  await open(1600,900,"?id=fox");
  await page.getByRole("button",{name:"Open Animation"}).click();
  const rows = page.locator(".cs-clips button");
  assert.equal(await rows.count(),13);
  const agree = async(index,name)=>{
    const now = await page.evaluate(()=>[...document.querySelectorAll(".cs-clips button")].findIndex(b=>b.getAttribute("aria-pressed")==="true"));
    assert.deepEqual([now,await clip.evaluate(el=>el.selectedIndex)],[index,index],name);
    assert.match(await caption.innerText(),new RegExp(" "+name+" "));
  };
  await agree(0,"Rest pose");
  await rows.nth(4).click();
  await agree(4,"Gallop");
  await rows.nth(4).getByText("Playing").waitFor();
  await snap("layout-clips");
  await rows.nth(4).click();
  await rows.nth(4).getByText("Paused").waitFor();
  await agree(4,"Gallop");
  await control("Next clip").focus();
  await page.keyboard.press("Enter");
  await agree(5,"Gallop_Jump");
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"Next clip","playing moves no focus");
  await tab("Face");
  await tab("Animation");
  await agree(0,"Rest pose");
  await rows.nth(12).click();
  const inks = await rows.evaluateAll(all=>[...new Set(all.map(b=>getComputedStyle(b).color))]);
  assert.equal(inks.length,1,"every row has the same text colour: "+inks);
  await tab("Rig");
  await pose.locator("summary").click();
  await tab("Animation");
  await agree(0,"Rest pose");
  await page.locator(".cs-animation summary",{hasText:"Compare"}).click();
  await rows.nth(2).click();
  await page.getByRole("button",{name:"Compare A and B"}).click();
  const stop = page.getByRole("button",{name:"Stop preview"});
  await stop.waitFor();
  await rows.nth(3).click();
  await stop.waitFor({state:"hidden"});
  await agree(3,"Eating");
  await tab("Overview");
  await clip.selectOption({index:12});
  await tab("Animation");
  assert(await rows.nth(12).evaluate(el=>{
    const row = el.getBoundingClientRect(), list = el.parentElement.getBoundingClientRect();
    return row.top>=list.top && row.bottom<=list.bottom;
  }),"the pane opens at the chosen clip");

  const kit = {page,root,snap,tab,card,loaded,open,inView,clip,caption,stage,clock,frame};
  await viewSteps(kit);
  await sketchfabSteps(kit,false);
  await editSteps(kit);
  await lookSteps(kit);
  await sketchfabSteps(kit,true);
  assert.deepEqual(errors,[]);
  return results;
}
