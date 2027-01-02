import { hash } from "node:crypto";
import { readFileSync,readdirSync } from "node:fs";
import { atlas } from "../server/bake.mjs";
import { atlasMesh,tintMask,diagnose } from "../server/parts-atlas.mjs";
import { windowsRunner } from "./windows-runner.mjs";
import { inflateSync } from "node:zlib";
import { currentElements,initialElements,elementVersion } from "../server/elements.mjs";
import { topology } from "../server/topology.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { draftSmoke } from "./draft-smoke.mjs";

export async function partsSmoke({browser,captures,enableCharacterJobs,blender,...host}) {
  return draftSmoke({...host,browser,async parts(studio,origin,pins){
    let shutdown;
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    try {
      if (enableCharacterJobs) shutdown=await enableCharacterJobs(studio,{
        blender,reviewed:[pins],pageActor:{type:"human",name:"studio-ui",via:"studio-ui"},actorForLink:()=>null});
      page.setDefaultTimeout(12000);
      await page.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope&pane=parts");
      const panel=page.locator(".cs-parts"), tool=panel.getByLabel("Selection tool");
      const button=name=>page.getByRole("button",{name,exact:true});
      const count=async()=>parseInt((await panel.locator("strong").last().textContent()).replaceAll(",",""));
      await tool.waitFor();
      const canvas=page.getByLabel("3D preview",{exact:true});
      const {x,y,width:w,height:h}=await canvas.boundingBox();
      const go=(a,b)=>page.mouse.move(x+w*a,y+h*b);
      const select=async kind=>{
        await tool.selectOption(kind);
        await go(.5,.45); // the body, a little above the middle of the stage
        await page.mouse.down();
        if (kind==="Lasso") {
          await go(.72,.45);await go(.72,.25);await go(.5,.25);await go(.5,.45);
        }
        await page.mouse.up();
        return count();
      };
      if (captures) await page.screenshot({path:join(captures,"labels.png")});
      assert.equal(await select("Click"),1);
      const flood=await select("Flood"),brush=await select("Brush"),visible=await select("Lasso");
      assert(flood>1 && brush>1 && visible>1,JSON.stringify({flood,brush,visible,errors}));
      await panel.getByLabel("Select through").check();
      const through=await select("Lasso");
      assert(through>visible);
      await panel.getByLabel("Select through").uncheck();
      await select("Lasso");
      await panel.getByLabel("Parts overlay").selectOption("Confidence");
      if (captures) await page.screenshot({path:join(captures,"confidence.png")});
      await button("Grow").click();
      assert(await count()>visible);
      await button("Shrink").click();
      await button("Assign").click();
      await button("Undo").click();
      await button("Redo").click();
      await button("Save labels").click();
      await panel.getByText("Draft saved").waitFor();
      const dir=join(studio.repoRoot,"art","characters","hope");
      const topo=topology(readFileSync(join(dir,"revs","r0-legacy","model.glb")));
      const initial=initialElements(dir,topo),edited=currentElements(dir,topo);
      assert.notDeepEqual(initial.labels,edited.labels);
      assert.equal(initial.record.edits.length,0);
      const toggle=panel.getByText("Review saved labels");
      await toggle.click();
      await button("Highlight changes").click();
      const changed=edited.labels.filter((v,i)=>v!==initial.labels[i]).length;
      assert.equal(await count(),changed);
      const accept=button("Accept and download report");
      const download=page.waitForEvent("download");
      await accept.click();
      const report=readFileSync(await (await download).path(),"utf8");
      for (const value of [initial.record.labelsSha,edited.record.labelsSha,topo.topoHash,
        "hope / r0-legacy",pins.model.replace(/^sha256:/,""),changed+" changed."]) assert(report.includes(value),value);
      if (captures) await page.screenshot({path:join(captures,"label-review.png")});
      await button("Clear").click();
      await button("Undo").click();
      assert(await accept.isDisabled());
      await button("Save labels").click();
      await panel.getByText("Draft saved").waitFor();
      const restored=currentElements(dir,topo);
      assert.deepEqual(restored.labels,initial.labels);
      await panel.getByText(/100\.00%.*0 changed/).waitFor();
      await page.reload();
      await toggle.click();
      await panel.getByText(/100\.00%.*0 changed/).waitFor();
      await toggle.click();
      await panel.getByLabel("Parts overlay").selectOption("Labels");
      await tool.selectOption("Orbit");
      for (const part of ["top","hands","mixed"]) {
        if (part==="hands") {
          await page.getByLabel("Animation clip").selectOption({index:1});
          await page.getByLabel("Scrub").evaluate(e=>{e.value="0.5";e.dispatchEvent(new Event("input"));});
        }
        if (part==="mixed") await select("Lasso");
        else await panel.getByRole("button",{name:new RegExp("^"+part+" ","i")}).click();
        const selected=await count();
        await button("Save selection").click();
        await panel.getByText("Saved "+part+" selection",{exact:false}).waitFor();
        if (captures && part!=="mixed") await page.screenshot({path:join(captures,part+".png")});
        const folder=join(dir,"selections");
        const records=readdirSync(folder).filter(f=>f.endsWith(".json")).map(f=>JSON.parse(readFileSync(join(folder,f))));
        const record=records.find(r=>r.element===part);
        assert.equal(record.labelsSha,restored.record.labelsSha);
        assert.equal(record.view.restPose,part!=="hands");
        if (part==="hands") assert(record.view.time>0 && record.view.clip);
        assert.equal(record.mode,part==="mixed"?"lasso":"element");
        assert.equal(record.sourceGlb,topo.sourceGlb);
        assert.equal(record.topoHash,topo.topoHash);
        assert.equal(Buffer.from(record.faces[0].tris,"base64").length,selected*4);
        assert.equal(record.screenshot.sha256,"sha256:"+hash("sha256",readFileSync(join(dir,record.screenshot.path))));
      }
      await panel.getByText("Request a fix").click();
      const pick=panel.getByLabel("Saved selection or request");
      await pick.selectOption(await pick.locator("option").filter({hasText:"hands"}).first().getAttribute("value"));
      await panel.getByText(/hands .*r0-legacy/).waitFor();
      await panel.getByLabel("Fix type").selectOption("detach-split");
      await panel.getByLabel("Fix note").fill("Check the cuffs for sweater faces moving with fingers.");
      await button("File request").click();
      await panel.locator("li").filter({hasText:"Check the cuffs"}).waitFor();
      await panel.getByLabel("Fix note").fill("Check the reach pose too.");
      await button("Add note").click();
      await panel.locator("li").filter({hasText:"reach pose"}).waitFor();
      await page.reload();
      await panel.getByText("Draft saved").waitFor();
      await panel.getByText("Request a fix").click();
      await panel.locator("li").filter({hasText:"reach pose"}).waitFor();
      await button("Show me").click();
      await panel.getByText("Saved pose restored.").waitFor();
      assert.equal(await page.getByLabel("Scrub").inputValue(),"0.5");
      assert(await count()>0);
      if (captures) {
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:join(captures,"request.png"),fullPage:true});
      }
      await button("Compare open split").click();
      const dialog=page.locator("dialog").filter({hasText:"Open split preview"});
      await dialog.waitFor({timeout:60000});
      const sheet=dialog.locator("section").first();
      const changes=await sheet.locator("canvas").evaluateAll(list=>list.map(c=>Number(c.dataset.changed)));
      console.log("Pixel changes",changes);
      assert.equal(changes.length,13);
      assert(changes.every(n=>n<=5));
      const distinct=await sheet.locator("canvas").evaluateAll(list=>new Set(list.slice(1).map(c=>c.toDataURL())).size);
      assert.equal(distinct,12);
      const cuffs=dialog.locator("section").nth(1);
      const cuffChanges=await cuffs.locator("canvas").evaluateAll(list=>list.map(c=>Number(c.dataset.changed)));
      console.log("Cuff changes",cuffChanges);
      assert.equal(cuffChanges.length,4);
      assert(cuffChanges.every(n=>n<=10));
      if (captures) {
        await page.setViewportSize({width:1440,height:4000});
        await cuffs.screenshot({path:join(captures,"cuffs.png")});
        await page.setViewportSize({width:1440,height:1900});
        await dialog.screenshot({path:join(captures,"compare.png")});
        await page.setViewportSize({width:1440,height:1000});
      }
      await dialog.getByRole("button",{name:"Close"}).click();
      for (const name of ["hands","top"]) {
        if (name==="top") {
          await pick.selectOption(await pick.locator("option").filter({hasText:"top /"}).first().getAttribute("value"));
          await panel.getByText(/top .*r0-legacy/).waitFor();
          await panel.getByLabel("Fix type").selectOption("extend-region");
          await panel.getByLabel("Fix note").fill("Find missing sweater tint.");
          await button("File request").click();
          await panel.locator("li").filter({hasText:"missing sweater"}).waitFor();
        }
        await button("Diagnose ($0)").click();
        const report=panel.locator(".cs-report");
        await report.filter({hasText:"shared texels"}).waitFor();
        const text=await report.innerText();
        assert(text.includes("finger weights") && text.includes("sweater colour matches"));
        assert(text.includes(name==="hands"?"0 top faces with mask gaps":"0 faces outside top"));
        console.log(name,text);
        await report.scrollIntoViewIfNeeded();
        if (captures) await page.screenshot({path:join(captures,"diagnosis.png"),fullPage:true});
      }
      if (shutdown) {
        // Deliberately mixed selection for the repair path, never an accepted map.
        await pick.selectOption(await pick.locator("option").filter({hasText:"mixed /"}).first().getAttribute("value"));
        await panel.getByText(/mixed .*r0-legacy/).waitFor();
        await panel.getByLabel("Fix type").selectOption("extend-region");
        await panel.getByLabel("Fix note").fill("Test the mixed selection on a disposable draft.");
        await button("File request").click();
        await panel.locator("li").filter({hasText:"mixed selection"}).waitFor();
        await button("Diagnose ($0)").click();
        await button("Rebake top draft ($0)").click();
        const result=panel.locator("li small").filter({hasText:" / done / r1-"});
        await result.waitFor({timeout:110000});
        if (captures) await page.screenshot({path:join(captures,"rebake.png"),fullPage:true});
        const rev=(await result.innerText()).split(" / ").at(-1);
        await button("Compare draft").click();
        const draft=page.locator("dialog").filter({hasText:rev});
        await draft.waitFor({timeout:60000});
        const frames=draft.locator("section").first();
        const diffs=await frames.locator("canvas").evaluateAll(list=>list.map(c=>Number(c.dataset.changed)));
        console.log("Draft changes",diffs);
        assert.equal(diffs.length,13);
        assert(diffs.every(n=>n>100));
        assert((await frames.innerText()).includes("Saved pose"));
        if (captures) {
          await page.setViewportSize({width:1440,height:1900});
          await frames.screenshot({path:join(captures,"attempt.png")});
          await page.setViewportSize({width:1440,height:1000});
        }
        await draft.getByRole("button",{name:"Close"}).click();
        const folder=join(dir,"revs",".drafts",rev);
        const {inputs:{repair}}=JSON.parse(readFileSync(join(folder,"rev.json")));
        const corrected=elementVersion(dir,topo,repair.corrected);
        assert.equal(repair.base,restored.record.labelsSha);
        assert.deepEqual(currentElements(dir,topo).labels,restored.labels);
        assert.notDeepEqual(corrected.labels,restored.labels);
        const source=readFileSync(join(dir,"revs","r0-legacy","model.glb"));
        const mesh=atlasMesh(source),code=id=>corrected.record.elements.find(e=>e.id===id).label;
        const {bits}=tintMask(mesh,corrected.labels,code("top"));
        assert.equal(hash("sha256",bits),repair.bits);
        const d=diagnose(mesh,corrected.labels,code("top"),code("hands"),[],bits);
        assert.equal(d.uncovered+d.spill+d.overlap,0);
        const worker=windowsRunner(blender,join(studio.repoRoot,".playdreams","var","characters"));
        const rgba=await worker("bake_tint",{jpeg:atlas(source).jpeg,params:Buffer.alloc(524291)});
        const glb=readFileSync(join(folder,"model.glb")),end=20+glb.readUInt32LE(12);
        const doc=JSON.parse(glb.subarray(20,end)),v=doc.bufferViews[doc.images[0].bufferView];
        const start=end+8+(v.byteOffset??0);
        const rows=inflateSync(glb.subarray(start+41,start+v.byteLength-16));
        let changed=0;
        for (let i=0;i<2048*2048;i++) {
          const painted=rows.readUInt32LE(i*4+1+(i>>11));
          if (painted!==rgba.readUInt32LE(i*4)) {
            assert(bits[i>>3]&(1<<(i&7)));
            changed++;
          }
        }
        assert(changed>=d.total);
        console.log("Rebake",d.total,changed,corrected.record.edits);
      }
      await panel.getByLabel("Assign part").selectOption("0");
      await button("Assign").click();
      await button("Save labels").click();
      await panel.getByText("The revision or labels changed.",{exact:false}).waitFor();
      assert(await button("Show me").isDisabled());
      assert(await button("Add note").isDisabled());
      assert(await button("Diagnose ($0)").isHidden());
      assert(await button("Compare draft").isHidden());
      await button("Overview").click();
      await button("Parts").click();
      assert.deepEqual(errors,[]);
      return {flood,brush,visible,through};
    } catch (e) {
      console.error(errors,await page.locator(".cs-parts").allTextContents());
      throw e;
    } finally {await shutdown?.();await page.close();}
  }});
}
