import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

// Only the caller selects local files. Never open paths supplied by the lineage API.
export function auditChain({id,steps}, {digests,ledger}) {
  const tasks = new Map();
  for (const row of ledger) {
    if (row.status !== "success" || !row.name.startsWith(id+":")) continue;
    assert(!tasks.has(row.task_id),"Duplicate ledger task");
    tasks.set(row.task_id,row);
  }
  const outputs = new Set();
  for (const step of steps) {
    assert.equal(step.stale,false,step.id);
    if (step.tool) assert.equal(digests.get(step.tool.name),step.tool.sha256,step.id);
    for (const file of [...step.inputs,...step.outputs]) {
      assert.equal(digests.get(file.path),file.sha256,file.path);
      if (file.store) assert.equal(file.integrity,"verified",file.store);
    }
    for (const file of step.outputs) outputs.add(file.path);
    for (const {provider,at,cost} of step.tasks) {
      const row = tasks.get(provider.task);
      assert(row,"Missing or repeated task in "+step.id);
      assert.equal(row.ts,at);
      assert.equal(row.credits_consumed,cost.credits);
      assert.equal(row.cost_usd,cost.usdEst);
      const output = step.outputs.find(f=>f.producer===provider.task);
      if (step.kind==="rig-check") assert.equal(row.name,id+":rig-check");
      else assert.equal(output?.path.split("/").at(-1),row.name.replace(":","-")+".glb");
      tasks.delete(provider.task);
    }
  }
  assert.equal(tasks.size,0,"Missing ledger entries in "+id);
  return outputs.size;
}

export async function smoke({ handlePrivateRequest, actions, reducer, browser, repoRoot, captures, checkProject = false, evidence }) {
  const nav = actions.find(a => a.name === "studio_navigate");
  assert(nav.schema.properties.tab.enum.includes("characters"));
  const event = reducer.uiEvent("studio_navigate", { tab: "characters" });
  assert.equal(reducer.pathFor(reducer.reduce(reducer.initialState(), event)), "/art-studio/characters");
  const ctx = { repoRoot, token: randomBytes(32).toString("hex") };
  const server = createServer(async (req, res) => {
    if (await handlePrivateRequest(req, res, ctx)) return;
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  ctx.port = server.address().port;
  const base = "http://127.0.0.1:" + ctx.port;
  try {
    const api = base + "/api/art-studio/plugin/characters/library";
    assert.equal((await fetch(api)).status, 403);
    const headers = { "X-Sprite-Studio-Token":ctx.token };
    const settingsURL = api.replace(/library$/,"settings");
    assert.equal((await fetch(settingsURL)).status,403);
    const settings = await (await fetch(settingsURL,{headers})).json();
    assert.equal(settings.ok,true);
    if (checkProject) {
      assert.equal(settings.engine,"Web");
      assert.match(settings.exportPath,/^prototypes\/[a-z0-9-]+\/public\/characters$/);
    }
    const { characters } = await (await fetch(api, { headers })).json();
    assert(Array.isArray(characters));
    if (checkProject) {
      const show = api.replace(/library$/,"show")+"?id=hope";
      assert.equal((await fetch(show)).status,403);
      const {character} = await (await fetch(show,{headers})).json();
      assert.equal(character.stage,"animated");
      assert.deepEqual(character.tripo,{tasks:9,credits:155,usdEst:1.55});
      const filtered = await (await fetch(api+"?designSignedOff=true&kind=quadruped",{headers})).json();
      assert.deepEqual(filtered.characters.map(c=>c.id),["stag"]);
      const { stats } = characters.find(c => c.id === "hope");
      assert.equal(stats.meshes,1);
      assert.equal(stats.skinned,1);
      assert.equal(stats.joints,80);
      assert.equal(stats.clips.length,7);
      assert.equal(stats.triangles,17571);
      assert.equal(stats.maxInfluences,4);
      assert.equal(stats.draws,1);
      assert.deepEqual(stats.textures,[{width:2048,height:2048,area:4194304}]);
      const params = "?id=hope&rev=r0-legacy";
      const lineage = api.replace(/library$/,"lineage");
      assert.equal((await fetch(lineage+params)).status,403);
      const chain = await (await fetch(lineage+params,{headers})).json();
      assert.equal(chain.steps.length,7);
      assert(chain.steps.every(s=>!s.stale));
      if (evidence) {
        const stag = await (await fetch(lineage+"?id=stag",{headers})).json();
        assert.equal(stag.steps.length,6);
        assert.equal(auditChain(chain,evidence),15);
        assert.equal(auditChain(stag,evidence),8);
      }
      const source = await (await fetch(lineage+"?id=stag&step=s-stag-02",{headers})).json();
      assert.equal(source.steps.length,1);
      assert(source.steps[0].outputs.every(f=>f.generations[0].confidence==="inferred" && f.generations[0].prompt));
      const regions = api.replace(/library$/,"regions")+params+"&sha="+characters.find(c=>c.id==="hope").digest.slice(7);
      assert.equal((await fetch(regions)).status,403);
      assert.equal((await fetch(regions+"0",{headers})).status,403);
      const ticket = api.replace(/library$/,"ticket")+params+"&sha="+characters.find(c=>c.id==="hope").digest.slice(7);
      const model = api.replace(/library$/,"model")+params;
      const post = {method:"POST",headers:{...headers,"Content-Type":"application/json",Origin:base},body:"{}"};
      assert.equal((await fetch(ticket,{...post,headers:{...post.headers,Origin:"https://invalid.example"}})).status,403);
      assert.equal((await fetch(model,{headers})).status,403);
      const grant = await (await fetch(ticket,post)).json();
      assert(grant.ticket);
      const auth = {headers:{...headers,"X-Project-Ticket":grant.ticket}};
      assert.equal((await fetch(model.replace("hope","stag"),auth)).status,403);
      assert.equal((await fetch(model,auth)).headers.get("content-type"),"model/gltf-binary");
    }
    assert.equal((await fetch(api + "/extra", { headers })).status, 404);
    assert.equal((await fetch(base + "/art-studio/assets/characters/plugin.mjs")).status, 404);
    assert(!(await (await fetch(base + "/art-studio")).text()).includes("characters/main.js"));
    mkdirSync(captures, { recursive:true });
    const page = await browser.newPage({ viewport: { width:1360, height:820 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; }, ctx.token);
    const url = base + "/art-studio/characters?id=hope&pane=anim";
    await page.goto(url);
    await page.locator(characters.length ? ".cs-layout article h2" : ".cs-empty h2").waitFor();
    await page.locator('#nav-sprite + #nav-characters[aria-current="page"]').waitFor();
    if (!characters.length) await page.getByText("No characters yet").waitFor();
    if (checkProject) {
      await page.getByText("Clips · 7").waitFor();
      await page.getByText("17,571").waitFor();
      await page.getByText("1.60 m \u00b7 Rest pose",{exact:false}).waitFor({timeout:15000});
      await page.locator(".cs-layout img").evaluateAll(images => Promise.all(images.map(i => i.decode())));
      assert.equal(await page.locator(".cs-layout img").count(),4);
    }
    await page.screenshot({ path: join(captures,"library.png") });
    if (checkProject) {
      await page.getByRole("button",{name:"Export",exact:true}).click();
      const engine=page.getByLabel("Preview engine");
      await engine.waitFor();
      assert.equal(await engine.inputValue(),"Web");
      for (const [name,hint] of [["Godot 4","res://"],["Unity","glTFast"]]) {
        await engine.selectOption(name);
        await page.locator(".cs-export").getByText(hint,{exact:false}).waitFor();
        await page.screenshot({path:join(captures,name.split(" ")[0].toLowerCase()+".png")});
      }
      await page.getByRole("button",{name:"Overview",exact:true}).click();
      const filters = page.locator(".cs-layout aside summary");
      await filters.click();
      const approval = page.getByLabel("Design approval",{exact:true});
      await approval.selectOption("true");
      assert.deepEqual(await page.locator("[data-char]").evaluateAll(nodes=>nodes.map(n=>n.dataset.char)),["hope","stag"]);
      await approval.selectOption("");
      await filters.click();
      const clip = page.getByLabel("Animation clip",{exact:true});
      const scrub = page.getByLabel("Scrub",{exact:true});
      const bar = page.locator(".cs-transport");
      const canvas = page.locator(".cs-preview canvas");
      const lagoon = page.getByRole("button",{name:"Lagoon",exact:true});
      await lagoon.waitFor();
      await page.getByRole("button",{name:"Original",exact:true}).click();
      const original = await canvas.screenshot();
      await lagoon.click();
      assert.notDeepEqual(await canvas.screenshot(),original);
      const socketsUrl = api.replace(/library$/,"sockets")+"?id=hope&rev=r0-legacy&sha="+characters.find(c=>c.id==="hope").digest.slice(7);
      assert.equal((await fetch(socketsUrl)).status,403);
      const {sockets:[hand]} = await (await fetch(socketsUrl,{headers})).json();
      const lantern = page.getByRole("checkbox",{name:"Harbour lantern"});
      const bare = await canvas.screenshot();
      await page.evaluate(async()=>{
        const {Object3D} = await import("three");
        const update = Object3D.prototype.updateMatrixWorld;
        Object3D.prototype.updateMatrixWorld = function(force) {
          update.call(this,force);
          if (this.name==="socket_hand_R" && this.visible) {
            window.handSocket = this;
            Object3D.prototype.updateMatrixWorld = update;
          }
        };
      });
      await lantern.check();
      assert.notDeepEqual(await canvas.screenshot(),bare);
      await page.screenshot({path:join(captures,"viewer.png")});
      await lantern.uncheck();
      assert.deepEqual(await canvas.screenshot(),bare);
      await page.getByRole("button",{name:"Original",exact:true}).click();
      assert.deepEqual(await canvas.screenshot(),original);
      await lagoon.click();
      const tier = page.getByLabel("Budget tier",{exact:true});
      for (const [name,state] of [["Low","Over"],["High","Fits"],["Medium","Next tier"]]) {
        await tier.selectOption(name);
        assert.equal(await page.locator('.cs-budget [data-state="'+state+'"]').count(),3);
      }
      const light = page.getByLabel("Lighting",{exact:true});
      const images = new Set();
      for (const value of ["studio","morning","noon","predawn","night","blue","golden"]) {
        await light.selectOption(value);
        images.add((await canvas.screenshot()).toString("base64"));
      }
      assert.equal(images.size,7);
      const toggles = page.locator(".cs-tools input");
      for (const toggle of await toggles.all()) {
        const before = await canvas.screenshot();
        await toggle.check();
        assert.notDeepEqual(await canvas.screenshot(),before);
      }
      await toggles.last().uncheck();
      await page.getByRole("button",{name:"Rig",exact:true}).click();
      const rig = page.locator(".cs-rig");
      await rig.getByText("Joint tree \u00b7 80").waitFor();
      await rig.getByText("27 joints without direct weights").waitFor();
      await rig.getByText("Humanoid map \u00b7 22/22").click();
      assert.equal(await rig.getByLabel("RightHand",{exact:true}).evaluate(el=>el.selectedOptions[0].text),"R_Hand");
      await page.getByRole("button",{name:"Overview",exact:true}).click();
      assert.equal(await clip.locator("option").count(),8);
      await page.getByLabel("Playback speed",{exact:true}).selectOption("0.5");
      await lantern.check();
      for (let index=1; index<=7; index++) {
        await clip.selectOption({index});
        await page.waitForFunction(() => document.querySelector(".cs-transport input").valueAsNumber > 0);
        await bar.getByText("Pause",{exact:true}).click();
        await scrub.press("Home");
        const start = await canvas.screenshot();
        await bar.getByText("Play",{exact:true}).click();
        await scrub.evaluate(input => {
          input.value = "0.41";
          input.dispatchEvent(new Event("input"));
        });
        await bar.getByText("Play",{exact:true}).waitFor();
        assert.notDeepEqual(await canvas.screenshot(),start,"No change in clip "+index);
        assert.equal(await scrub.inputValue(),"0.41");
        const errors = await scrub.evaluate((input,hand)=>{
          const socket = window.handSocket;
          if (socket.parent.name !== "R_Hand" || !socket.parent.isBone || !socket.visible) throw Error("Missing hand");
          const local = socket.matrix.clone().compose(socket.position.clone().fromArray(hand.pos),
            socket.quaternion.clone().fromArray(hand.quat),socket.scale.clone().fromArray(hand.scale));
          const grip = socket.children[0];
          const results = [];
          for (const t of [0,.25,.5,.75,1]) {
            input.value = String(t);
            input.dispatchEvent(new Event("input"));
            const expected = socket.parent.matrixWorld.clone().multiply(local);
            results.push(Math.max(...expected.elements.map((n,i)=>Math.abs(n-grip.matrixWorld.elements[i]))));
          }
          return results;
        },hand);
        assert.deepEqual(errors,[0,0,0,0,0]);
        if (index===7) await page.evaluate(()=>delete window.handSocket);
      }
      await clip.selectOption({index:0});
      assert(await scrub.isDisabled());
      await clip.selectOption({index:1});
      const figure = page.locator(".cs-preview figure");
      const fox = page.locator('[data-char="fox"]');
      const hope = page.locator('[data-char="hope"]');
      const clean = async () => {
        assert.equal(await figure.getAttribute("data-geometries"),"0");
        // three 0.187 retains one shared DFG lighting lookup after PBR rendering.
        assert.equal(await figure.getAttribute("data-textures"),"1");
      };
      for (let i=0; i<10; i++) {
        await (i%2 ? hope : fox).click();
        await canvas.waitFor();
        await clean();
        assert.equal(await page.locator(".cs-tools input:checked").count(),0);
        if (i%2) await lantern.check();
        else assert.equal(await lantern.count(),0);
        await toggles.nth(1).check();
        await toggles.last().check();
        assert.equal(await clip.locator("option").count(),i%2 ? 8 : 13);
        await clip.selectOption({index:i%2 ? 1 : 12});
        await page.waitForFunction(() => document.querySelector(".cs-transport input").valueAsNumber > 0);
        if (i !== 0) continue;
        await bar.getByText("Pause",{exact:true}).click();
        await scrub.press("Home");
        const start = await canvas.screenshot();
        await scrub.evaluate(input => {
          input.value = "0.41";
          input.dispatchEvent(new Event("input"));
        });
        const pose = await canvas.screenshot();
        assert.notDeepEqual(pose,start,"Fox walk did not change pose");
        await canvas.evaluate(el => new Promise((resolve,reject) => {
          const timeout = setTimeout(() => reject(new Error("Context restore timed out")),5000);
          const ext = el.getContext("webgl2").getExtension("WEBGL_lose_context");
          el.addEventListener("webglcontextrestored",() => { clearTimeout(timeout); resolve(true); },{once:true});
          el.addEventListener("webglcontextlost",() => setTimeout(() => ext.restoreContext(),150),{once:true});
          ext.loseContext();
        }));
        assert.deepEqual(await canvas.screenshot(),pose,"Paused walk changed on restore");
        await bar.getByText("Play",{exact:true}).click();
        await page.waitForFunction(() => document.querySelector(".cs-transport input").value !== "0.41");
      }
      await page.evaluate(() => {
        for (const id of ["fox","hope","fox","hope","fox"])
          document.querySelector('[data-char="'+id+'"]').click();
      });
      await canvas.waitFor();
      await clean();
      assert.equal(await clip.locator("option").count(),13);
      await page.getByRole("searchbox",{name:"Search characters"}).fill("Stag");
      assert.equal(await page.locator("[data-char]").count(),1);
      await page.locator('[data-char="stag"]').click();
      await clean();
      await page.reload();
      await page.locator("article h2").getByText("Stag").waitFor();
      await page.getByRole("button",{name:"Sources",exact:true}).click();
      await page.reload();
      const details = page.locator(".cs-chain section");
      const step = id=>page.locator('[data-step="'+id+'"]');
      async function checkChain(id,count,images) {
        await step("s-"+id+"-01").waitFor();
        assert.equal(await page.locator("[data-step]").count(),count);
        await page.waitForFunction(n=>[...document.querySelectorAll("[data-step] img")].filter(i=>i.naturalWidth).length===n,images);
        const result = await (await fetch(api.replace(/library$/,"lineage")+"?id="+id,{headers})).json();
        for(const item of result.steps) {
          await step(item.id).click();
          const content=await details.textContent();
          for(const value of [item.id,...item.tasks.map(t=>t.provider.task),...item.gaps,
            ...item.outputs.map(f=>f.sha256)]) assert(content.includes(value),item.id);
        }
        return result.steps;
      }
      const stag = await checkChain("stag",6,4);
      await step("s-stag-02").click();
      await details.getByText(/Generation · inferred/).first().click();
      assert((await details.innerText()).includes(stag[1].outputs[0].generations[0].prompt.slice(0,40)));
      await details.locator("details[open]").evaluate(el=>el.scrollIntoView({block:"start"}));
      await page.screenshot({path:join(captures,"source.png")});
      await fox.click();
      await page.getByText(/No steps recorded/).waitFor();
      await hope.click();
      await checkChain("hope",7,4);
      await step("s-hope-03").click();
      await details.locator("img").evaluate(img=>img.decode());
      await canvas.waitFor();
      await page.screenshot({path:join(captures,"library.png")});
      await page.getByRole("button",{name:"Overview",exact:true}).click();
    }
    await page.setViewportSize({ width:960, height:700 });
    await page.context().addCookies([{ name:"ss_theme", value:"dark", url:base }]);
    await page.reload();
    await page.locator(characters.length ? ".cs-layout article h2" : ".cs-empty h2").waitFor();
    assert.equal(page.url(),url);
    assert.equal(await page.locator("body").getAttribute("data-theme"),null);
    if (checkProject) await page.locator("figure canvas").waitFor();
    await page.locator(".cs-settings summary").click();
    const panel = page.locator(".cs-destination");
    await panel.getByText(settings.engine ?? "Undetected",{exact:true}).waitFor();
    assert.equal(await panel.locator("code").textContent(),settings.exportPath ?? "Not configured");
    await page.screenshot({ path: join(captures,"reload.png") });
    await page.locator(".cs-settings summary").click();
    await panel.waitFor({state:"hidden"});
    if (checkProject) {
      await page.route("**/three.module.js*",route => route.abort());
      await page.reload();
      await page.getByText(/3D runtime unavailable/).waitFor();
      await page.locator(".cs-tools").waitFor({state:"hidden"});
      await page.unroute("**/three.module.js*");
      let attempts = 0;
      await page.route("**/gallery/viewer/fetch",route=>{
        assert.deepEqual(route.request().postDataJSON().groups,["view"]);
        return route.fulfill({json:{ok:true,state:++attempts===1?"offline":"fetching"}});
      });
      await page.route("**/gallery/viewer/status?groups=view",route=>
        route.fulfill({json:{ok:true,state:"ready"}}));
      const setup = page.getByRole("button",{name:"Set up viewer"});
      await setup.click();
      await page.getByText(/Connect to the internet/).waitFor();
      await setup.click();
      await page.locator("figure canvas").waitFor();
      assert.equal(page.url(),url);
    }
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
