// The Game look part of layout-smoke.mjs, on the project editSteps left behind: the fox with the wet
// coat saved at 0.4 wetness.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EFFECT, STAGE } from "../tests/extension-fixtures.mjs";

export async function lookSteps({page,root,snap,tab,card,loaded,open,clip,clock,frame}) {
  const asked = [];
  page.on("request",r=>/extension-module|stage-frame/.test(r.url()) && asked.push(r.url()));
  // Draw calls of the studio's own viewer. The effect's frame has a WebGL of its own.
  await page.addInitScript(()=>{
    window.draws = 0;
    for (const name of ["drawElements","drawArrays"]) {
      const run = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) { window.draws++; return run.apply(this,args); };
    }
  });
  const badge = page.locator(".cs-badge"), look = page.locator(".cs-look-switch"), views = page.locator(".cs-views");
  const choose = name=>look.getByRole("button",{name,exact:true}).click();
  const live = async()=>{
    await badge.filter({hasText:"Drawn by the game's effect · studio lighting"}).waitFor();
    assert.match(await badge.getAttribute("title"),/three\.js 0\.187/);
  };
  const studio = ()=>badge.filter({hasText:/^Studio view/}).waitFor();
  const scene = async()=>{
    await page.mouse.move(1,1);
    await page.waitForTimeout(400);
    return page.locator(".cs-viewport figure").screenshot();
  };
  const camera = async()=>{ await studio(); return scene(); };
  await open(1440,900,"?id=fox&pane=look");
  const wet = page.locator(".cs-looks").getByLabel("Wetness"), fur = page.locator(".cs-looks").getByLabel("Fur length");
  await badge.filter({hasText:"Studio view · Wet coat not shown"}).waitFor();
  assert.deepEqual(asked,[],"opening the tab starts nothing");
  await clip.selectOption({label:"Walk"});
  await frame.fill("9");
  await frame.press("Enter");
  await views.getByRole("button",{name:"Left"}).click();
  const at = await clock.innerText(), core = await scene();
  const stageSize = ()=>page.locator(".cs-viewport figure").evaluate(el=>[el.clientWidth,el.clientHeight]);
  const sizes = async()=>{
    const all = [];
    for (const width of [1600,1280,1440]) {
      await page.setViewportSize({width,height:900});
      await page.waitForTimeout(300); // the page follows a moment later
      all.push(await stageSize());
    }
    return all;
  };
  const studioSizes = await sizes();

  // The game's effect at the same clip, time and camera, and it follows a slider, also in motion.
  await choose("Game look");
  await live();
  const wetter = await scene();
  await snap("look-live");
  assert(!core.equals(wetter),"another picture");
  const save = page.getByRole("button",{name:"Save image"});
  assert.equal(await save.getAttribute("aria-disabled"),"true");
  assert.equal(await page.locator("#"+await save.getAttribute("aria-describedby")).innerText(),"Only in Studio view");
  assert.deepEqual(await sizes(),studioSizes,"saying so does not resize the stage");
  assert.equal(await clock.innerText(),at);
  await wet.fill("0");
  const dry = await scene();
  assert(!dry.equals(wetter),"the slider shows at once");
  await fur.fill("0.06");
  assert(!dry.equals(await scene()));
  await snap("look-fur");
  await page.locator(".cs-play").click();
  const before = await page.evaluate(()=>window.draws), running = await scene();
  assert(!running.equals(await scene()),"it plays");
  assert.equal(await page.evaluate(()=>window.draws),before,"the hidden viewer draws nothing");
  await page.locator(".cs-play").click();
  await frame.fill("9");
  await frame.press("Enter");

  // The view bar moves the frame's camera, a drag in the frame moves the studio's.
  await views.getByRole("button",{name:"Right"}).click();
  const right = await scene();
  await views.getByRole("button",{name:"Left"}).click();
  assert(!right.equals(await scene()));
  await choose("Studio");
  assert((await camera()).equals(await scene()));
  const back = await scene();
  await choose("Game look");
  await live();
  const area = await page.locator(".cs-viewport figure").boundingBox();
  await page.mouse.move(area.x+200,area.y+150);
  await page.mouse.down();
  await page.mouse.move(area.x+300,area.y+170,{steps:4});
  await page.mouse.up();
  await page.waitForTimeout(300);
  await choose("Studio");
  assert(!back.equals(await camera()),"the drag came along");

  // Rig, a comparison, another character and a reload each show the studio view again.
  const start = async()=>{ await choose("Game look"); await live(); };
  await start();
  await tab("Rig");
  await studio();
  assert.equal(await page.locator(".cs-look").count(),0);
  assert.equal(await look.getByRole("button",{name:"Game look"}).isDisabled(),true);
  await tab("Animation");
  await studio();
  await start();
  await page.locator(".cs-animation summary",{hasText:"Compare"}).click();
  await page.getByRole("button",{name:"Compare A and B"}).click();
  await studio();
  await page.getByRole("button",{name:"Stop preview"}).waitFor();
  await start();
  assert.equal(await page.getByRole("button",{name:"Stop preview"}).isVisible(),false,"Game look ends the comparison");
  await tab("Export");
  await page.locator(".cs-export").getByText("Wet coat: Coat material found").waitFor();
  await tab("Game look");
  await page.locator(".cs-looks").getByRole("button",{name:"Save"}).click();
  await page.locator(".cs-looks").getByText("Saved",{exact:true}).waitFor();
  asked.length = 0;
  await card("den-fox").click();
  await loaded();
  await studio();
  await card("fox").click();
  await loaded();
  await start();
  asked.length = 0;
  await page.reload();
  await loaded();
  await studio();
  await page.waitForTimeout(500);
  assert.deepEqual(asked,[],"a reload starts nothing");
  assert.equal(await page.locator(".cs-look").count(),0);

  // A broken effect: the reason on the stage, the studio view, and the next try works.
  writeFileSync(join(root,STAGE),EFFECT.replace("effect.set(values);","effect.set(values); furr.length;"));
  await choose("Game look");
  await page.locator(".cs-look-note").filter({hasText:"Game look stopped: furr is not defined"}).waitFor();
  await studio();
  await snap("look-failed");
  writeFileSync(join(root,STAGE),EFFECT);
  await start();
}
