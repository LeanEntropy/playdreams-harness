import { matches } from "../server/schema.mjs";
import { readJson } from "../server/node-compat.mjs";
import { strandFaces } from "../tests/strand-mask.mjs";
import { cpSync,readFileSync,readdirSync } from "node:fs";
import { probeStrand } from "../tests/strand-probe.mjs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { draftSmoke } from "./draft-smoke.mjs";
import { geometry } from "../server/inspect.mjs";
import { topology } from "../server/topology.mjs";
import { saveElements } from "../server/elements.mjs";
import { saveSelection } from "../server/selections.mjs";
import { png } from "../server/png.mjs";
const schema = readJson("schemas/spring.json");

export function retargetSmoke({browser,cacheDir,blender,enableCharacterJobs,captures,...host}) {
  return draftSmoke({...host,cacheDir,browser,async parts(studio,origin,pins) {
    const parent=join(studio.repoRoot,"art","characters",pins.id,"revs",pins.rev,"model.glb");
    const source=readFileSync(parent);
    const page=await browser.newPage({viewport:{width:1440,height:1080}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const shutdown=await enableCharacterJobs(studio,{blender,allowRigDrafts:true,reviewed:[pins],pageActor:{type:"human",name:"studio-ui",via:"studio-ui"},actorForLink:()=>null});
    try {
      page.setDefaultTimeout(15000);
      await page.addInitScript(t=>{ if (window===top) window.SS_PAGE = {linkToken:t}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope&pane=rig");
      await page.getByText("Save rig map",{exact:true}).click();
      await page.getByText("Saved for this rig").waitFor();
      const box=page.locator(".cs-strand").filter({hasText:"Edit bones and weights"});
      await box.locator("summary").click();
      await box.getByLabel("Operation").selectOption("retarget");
      const start=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/job-rig"));
      await box.getByText("Create draft ($0)").click();
      const job=await (await start).json();
      assert.equal(job.state,"running");
      await page.waitForFunction(id=>Object.keys(sessionStorage).some(k=>k.startsWith("cs-rig/") &&
        k.endsWith("/pending") && sessionStorage.getItem(k)===id),job.id);
      await page.reload();
      await page.getByText("Review recovered rig draft").click({timeout:60000});
      const summary=page.locator(".cs-rig").getByText(/Nod-v1 \/ CC0-1\.0 \/ Head joint #48 \/ map [a-f0-9]{12}/);
      await summary.waitFor();
      const clips=page.getByLabel("Animation clip");
      assert.equal(await clips.locator("option").count(),9);
      await clips.selectOption({label:"Nod-v1"});
      await page.waitForFunction(()=>document.querySelector('[aria-label="Scrub"]').valueAsNumber>0.25);
      await page.getByRole("button",{name:"Pause",exact:true}).click();
      await summary.scrollIntoViewIfNeeded();
      if (captures) await page.screenshot({path:join(captures,"retarget.png")});
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").waitFor();
      assert.equal(await clips.locator("option").count(),8);
      assert.deepEqual(readFileSync(parent),source);
      assert.deepEqual(errors,[]);
    } finally { await page.close(); await shutdown(); }
  }});
}

export function chainSmoke({browser,cacheDir,controlsFile,blender,enableCharacterJobs,captures,probe,weightsOnly=false,...host}) {
  return draftSmoke({...host,cacheDir,browser,async parts(studio,origin,pins) {
    if (controlsFile) cpSync(controlsFile,join(cacheDir(studio.repoRoot),"examples/jsm/controls/TransformControls.js"));
    const characters=join(studio.repoRoot,"art","characters"),dir=join(characters,pins.id);
    const source=readFileSync(join(dir,"revs",pins.rev,"model.glb"));
    const topo=topology(source),{positions,indices}=topo.primitives[0],{g,data}=geometry(source);
    const {JOINTS_0,WEIGHTS_0}=g.meshes[0].primitives[0].attributes;
    const faces=strandFaces(topo.primitives[0],v=>{
      for(let k=v*4;k<v*4+4;k++)
        if(data[WEIGHTS_0][k] && g.nodes[g.skins[0].joints[data[JOINTS_0][k]]].name==="Curl") return true;
      return false;
    });
    const labelsSha=saveElements(dir,topo,{previous:null,elements:[{id:"hair",name:"Hair",label:1}],
      labels:Buffer.alloc(topo.faces,1)});
    await saveSelection({paths:{characters},canWrite:()=>true},
      new URLSearchParams({id:pins.id,rev:pins.rev,sha:pins.model}),{
        labelsSha,topoHash:topo.topoHash,mode:"region",faces,visibleOnly:false,
        view:{camera:[0,1,2],target:[0,1,0],fov:45,clip:"",time:0,restPose:true},
        png:png(Buffer.of(1,2,3,255),1,1).toString("base64")});
    const page=await browser.newPage({viewport:{width:1440,height:1080}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const shutdown=await enableCharacterJobs(studio,{blender,allowRigDrafts:true,reviewed:[pins],pageActor:{type:"human",name:"studio-ui",via:"studio-ui"},actorForLink:()=>null});
    try {
      page.setDefaultTimeout(14000);
      await page.addInitScript(t=>{ if (window===top) window.SS_PAGE = {linkToken:t}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope&pane=rig");
      const box=page.locator(".cs-strand").filter({hasText:"Edit bones and weights"}),weights=page.getByLabel("Bone weights");
      const snap=async name=>{ if (captures) await page.screenshot({path:join(captures,name+".png")}); };
      await box.locator("summary").click();
      const operation=box.getByLabel("Operation");
      if (weightsOnly) {
        for(const op of ["paint","smooth","normalize"]) {
          await operation.selectOption(op);
          await box.getByLabel(op==="paint"?"Target bone":"Review bone").selectOption({label:"Tie"});
          await box.getByText(/1,516 vertices/).waitFor();
          if (op==="paint") await box.getByLabel("Strength (%)").fill("35");
          const influence=page.locator(".cs-heat p"),before=await influence.innerText();
          assert.match(before,/Tie .*1,590 vertices/);
          await page.getByText("Frame influence").click();
          if(op==="paint") await snap("weights-before");
          await box.getByText("Create draft ($0)").click();
          if (op==="normalize") {
            await page.waitForFunction(()=>Object.keys(sessionStorage).some(k=>k.startsWith("cs-rig/") && k.endsWith("/pending")));
            await page.reload();
            await page.getByText("Review recovered rig draft").click({timeout:60000});
          }
          const summary={paint:"Painted Tie at 35.0% strength",smooth:"Smoothed selected weights",normalize:"Normalised selected weights"};
          await page.locator(".cs-rig").getByText(summary[op]).waitFor({timeout:60000});
          if (op==="normalize") await weights.selectOption({label:"Tie"});
          const after=await influence.innerText();
          console.log(op,before,after);
          assert.match(after,/Tie /);
          if(op==="paint") {
            assert.notEqual(before,after);
            await snap("weights-after");
          }
          const clips=page.getByLabel("Animation clip");
          assert.equal(await clips.locator("option").count(),8);
          for(let index=1;index<=7;index++) {
            await clips.selectOption({index});
            await page.waitForFunction(()=>document.querySelector('[aria-label="Scrub"]').valueAsNumber>0.05);
          }
          await page.getByRole("button",{name:"Back to parent"}).click();
          await box.locator("summary").click();
        }
        assert.deepEqual(errors,[]);
        assert.deepEqual(readFileSync(join(dir,"revs",pins.rev,"model.glb")),source);
        return;
      }
      await operation.selectOption("reparent");
      const destination=box.getByLabel("New parent"),create=box.getByText("Create draft ($0)");
      await box.getByLabel("Existing bone").selectOption({label:"Tie"});
      assert(!await destination.locator("option").evaluateAll(opts=>opts.some(o=>o.value==="Curl")));
      await box.getByLabel("Existing bone").selectOption({label:"Curl"});
      assert(await create.isDisabled());
      assert(!await destination.locator("option").evaluateAll(opts=>opts.some(o=>["Tie","Curl"].includes(o.value))));
      await destination.selectOption({label:"Head"});
      await weights.selectOption({label:"Curl"});
      await page.getByText("Frame influence").click();
      const influence=page.locator(".cs-heat p"),before=await influence.innerText();
      assert.match(before,/^Tie .*Curl/);
      await orbit(page,await page.locator("figure canvas").boundingBox(),1);
      await snap("reparent-before");
      await create.click();
      await page.getByText("Moved Curl under Head").waitFor({timeout:60000});
      await weights.selectOption({label:"Curl"});
      assert.equal(await influence.innerText(),before.replace(/^Tie/,"Head"));
      await snap("reparent-after");
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").click();
      await operation.selectOption("rest");
      const bone=box.getByLabel("Existing bone");
      await bone.selectOption({label:"Tie"});
      await box.getByText("Show endpoints",{exact:true}).click();
      const branchPoint=box.getByLabel("Rest point");
      await branchPoint.selectOption({label:"Head"});
      await weights.selectOption({label:"Tie"});
      const tieBefore=await influence.innerText();
      await page.getByText("Frame influence").click();
      await snap("branch-before");
      await box.getByText("Show endpoints",{exact:true}).click();
      const branchPoints=[[.001,1.406,.105],[.012,1.317,.177]];
      for(const [i,label] of ["Head","Tail"].entries()) {
        await branchPoint.selectOption({label});
        for(const [k,axis] of [..."XYZ"].entries()) {
          const field=box.getByLabel("Rest "+axis);
          await field.fill(String(branchPoints[i][k]));
          await field.press("Tab");
        }
      }
      await dragTailX(page,box);
      branchPoints[1][0]=Number(await box.getByLabel('Rest X').inputValue());
      await page.getByText("Frame influence").click();
      await snap("branch-placement");
      await create.click();
      await page.getByText("Adjusted rest pose of Tie").waitFor({timeout:60000});
      await weights.selectOption({label:"Tie"});
      assert.equal(await influence.innerText(),tieBefore);
      await snap("branch-after");
      await page.getByLabel("Show Tie axis at draft length").uncheck();
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").click();
      await operation.selectOption("rest");
      await bone.selectOption({label:"Curl"});
      await box.getByText("Show endpoints",{exact:true}).click();
      const point=box.getByLabel("Rest point");
      await point.selectOption({label:"Head"});
      await weights.selectOption({label:"Curl"});
      await orbit(page,await page.locator("figure canvas").boundingBox(),1);
      await snap("rest-before");
      const points=[[.0005,1.29,.177],[.03,1.19,.19]];
      for(const [i,label] of ["Head","Tail"].entries()) {
        await point.selectOption({label});
        for(const [k,axis] of [..."XYZ"].entries()) {
          const field=box.getByLabel("Rest "+axis);
          await field.fill(String(points[i][k]));
          await field.press("Tab");
        }
      }
      await snap("rest-placement");
      await create.click();
      await page.getByText("Adjusted rest pose of Curl").waitFor({timeout:60000});
      await weights.selectOption({label:"Curl"});
      assert.equal(await influence.innerText(),before);
      await snap("rest-after");
      await page.getByLabel("Show Curl axis at draft length").uncheck();
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").click();
      await operation.selectOption("rename");
      await box.getByLabel("Existing bone").selectOption({label:"Curl"});
      await box.getByLabel("New name").fill("PonytailTip");
      await weights.selectOption({label:"Curl"});
      await page.getByText("Frame influence").click();
      await snap("rename-before");
      await box.getByText("Create draft ($0)").click();
      await page.getByText("Renamed Curl to PonytailTip").waitFor({timeout:60000});
      await weights.selectOption({label:"PonytailTip"});
      await snap("rename-after");
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").click();
      await operation.selectOption("add");
      await box.getByLabel("New name").fill("HairAnchor");
      await box.getByText("Place bone").click();
      await box.getByLabel("Rest point").selectOption({label:"Tip"});
      await box.getByLabel("Rest Z").fill("0.1044");
      await box.getByLabel("Rest Z").press("Tab");
      await snap("anchor-place");
      await box.getByText("Create draft ($0)").click();
      await page.getByText("Added HairAnchor under Head").waitFor({timeout:60000});
      await page.getByText(/Joint tree .*81/).waitFor();
      await page.getByRole("button",{name:"Back to parent"}).click();
      await box.locator("summary").click();
      await operation.selectOption("remove");
      await box.getByLabel("Existing bone").selectOption({label:"Head"});
      await box.getByText("Create draft ($0)").click();
      await box.getByText(/Removal failed/).waitFor({timeout:60000});
      await operation.selectOption("chain");
      await box.getByLabel("Fit from").selectOption({label:"Tie"});
      await box.getByText("Fit strand",{exact:true}).click();
      await box.getByText(/988 faces .*1638 vertices .*122 pinned/).waitFor();
      const x=box.getByLabel("Rest X");
      assert(Math.abs(Number(await x.inputValue())-.040)<.002);
      for(const [axis,value] of Object.entries({X:"0",Y:"1.4057",Z:"0.1044"})) {
        const field=box.getByLabel("Rest "+axis);
        await field.fill(value);
        await field.press("Tab");
      }
      await box.getByLabel("Transfer selected weights").check();
      await snap("strand-fit");
      await box.locator("summary").click();
      await page.getByText("Unsaved: Bone endpoints. Discard and close the editor?").waitFor();
      await page.getByRole("button",{name:"Discard",exact:true}).click();
      await weights.selectOption({label:"Curl"});
      await snap("strand-before");
      await weights.selectOption("");
      await box.locator("summary").click();
      await box.getByText("Fit strand",{exact:true}).click();
      await box.getByText(/988 faces .*1638 vertices .*122 pinned/).waitFor();
      for(const [axis,value] of Object.entries({X:"0",Y:"1.4057",Z:"0.1044"})) {
        const field=box.getByLabel("Rest "+axis);
        await field.fill(value);
        await field.press("Tab");
      }
      if (controlsFile) assert.doesNotMatch(await box.innerText(),/Gizmo unavailable/);
      await box.getByText("Create draft ($0)").click();
      await page.getByText(/Rig draft \/ r1-/).waitFor({timeout:60000});
      await page.getByText(/Joint tree .*84/).waitFor();
      await weights.selectOption({label:"Strand2"});
      await snap("strand-draft");
      const game=page.getByText(/Game skeleton .*52 bones/);
      await game.click();
      for (const [label,file] of [[/Target hierarchy/,"target"],[/Proposed removals .*41 of 84/,"removals"]]) {
        const toggle=page.getByText(label);
        await toggle.click();
        await game.evaluate(el=>el.scrollIntoView({block:"start"}));
        await snap("skeleton-"+file);
        await toggle.click();
      }
      await game.click();
      assert.match(await page.locator(".cs-heat p").innerText(),/Strand1 .*Strand2/);
      await weights.selectOption("");
      const toggle=page.getByLabel("Spring preview"),clip=page.getByLabel("Animation clip");
      await toggle.check();
      await page.getByLabel("Stiffness").press("ArrowRight");
      const download=page.waitForEvent("download");
      await page.getByText("Save settings JSON").click();
      const settings=JSON.parse(readFileSync(await (await download).path()));
      assert(matches(schema,settings));
      assert.equal(settings.stiffness,950);
      assert.equal(settings.colliders.length,5);
      assert.equal(settings.joints.length,settings.lengths.length);
      await page.getByText("Save spring revision",{exact:true}).click();
      await page.getByText(/Saved \/ r2-/).waitFor();
      await page.reload();
      await page.getByText("Reopen rig draft").click();
      await page.getByText(/Saved \/ r2-/).waitFor();
      assert(await toggle.isChecked());
      assert.equal(await page.getByLabel("Stiffness").inputValue(),"950");
      await snap("strand-restored");
      if(probe) {
        const drafts=join(dir,"revs",".drafts");
        const revisions=readdirSync(drafts).filter(name=>/^r1-[a-f0-9]{64}$/.test(name));
        const byOp=new Map(revisions.map(id=>{
          const rev=JSON.parse(readFileSync(join(drafts,id,"rev.json")));
          assert.equal(rev.clips.length,7);
          const {op,from}=rev.inputs.edit;
          return [op==='rest'?op+from:op,id];
        }));
        assert.equal(revisions.length,6);
        assert.deepEqual([...byOp.keys()].sort(),["add","chain","rename","reparent","restCurl","restTie"]);
        for(const [key,expected] of [["restCurl",points],["restTie",branchPoints]]) {
          const {inputs}=JSON.parse(readFileSync(join(drafts,byOp.get(key),"rev.json")));
          inputs.edit.points.forEach((point,i)=>point.forEach((x,k)=>assert(Math.abs(x-expected[i][k])<.000006)));
        }
        const bytes=readFileSync(join(drafts,byOp.get("chain"),"model.glb"));
        const child=readFileSync(join(drafts,byOp.get("chain")+".spring"),"utf8");
        const saved=JSON.parse(readFileSync(join(drafts,child+".json")));
        assert.deepEqual(saved.settings,settings);
        const reports=await probeStrand(probe,bytes,faces,settings,saved);
        console.table(reports.map(({peak,...report})=>({...report,...peak,edge:peak.edge.join("-")})));
        assert(reports.some(r=>r.mode==="mixer" && r.frames>0));
        assert(reports.every(r=>r.mode==="mixer" || r.frames===0),"spring strand clears sweater");
        assert(reports.every(r=>r.headFrames===0),"strand clears head");
        assert(reports.every(r=>r.stretch<1.7),"upper strand stays below 1.7 times bind length");
        assert(reports.every(r=>r.maxGap<1e-6),"strand seams stay closed");
        assert(reports.filter(r=>r.mode==="loop").every(r=>Math.max(r.stepDeg,r.wrapDeg)<8),
          "continuous joint steps stay below eight degrees including wrap");
      }
      for (const name of ["walk","run"]) {
        await clip.selectOption({label:name});
        await page.waitForFunction(()=>document.querySelector('[aria-label="Scrub"]').valueAsNumber>0.05);
        const offsets=[];
        for (const t of [.15,.35,.55,.75,.95]) {
          await page.getByLabel("Scrub").evaluate((el,t)=>{
            el.value=t;
            el.dispatchEvent(new Event("input"));
          },t);
          const status=await page.locator(".cs-spring small").first().innerText();
          offsets.push(Number(status.split(" ")[2]));
          if (t===.55 && name==="run") {
            const canvas=page.locator("figure canvas");
            await snap("strand-spring");
            const moving=await canvas.screenshot();
            await toggle.uncheck();
            await snap("strand-mixer");
            const baked=await canvas.screenshot();
            assert(!moving.equals(baked));
            await toggle.check();
            assert(moving.equals(await canvas.screenshot()),"repeatable paused spring pose");
            await toggle.uncheck();
            assert(baked.equals(await canvas.screenshot()),"repeatable mixer pose");
            await toggle.check();
            if(captures) {
              const {x,y,width,height}=await canvas.boundingBox();
              await orbit(page,{x,y,width,height},1);
              await snap("strand-side-spring");
              await toggle.uncheck();
              await snap("strand-side-mixer");
              await toggle.check();
              for(const percent of [45,50,55,60,65]) {
                await page.getByLabel("Scrub").evaluate((el,value)=>{
                  el.value=value;
                  el.dispatchEvent(new Event("input"));
                },percent/100);
                await page.screenshot({path:join(captures,"run-"+percent+".png"),
                  clip:{x:x+width*.25,y,width:width*.5,height:height*.5}});
              }
              const bounds={x,y,width,height};
              await captureWrap(page,clip,captures,bounds,"wrap-");
              await toggle.uncheck();
              await captureWrap(page,clip,captures,bounds,"mixer-wrap-");
              await toggle.check();
              await orbit(page,bounds,-1);
            }
          }
        }
        console.log(name,"tip offsets (cm)",offsets);
        assert(offsets.every(Number.isFinite) && Math.max(...offsets)-Math.min(...offsets)>.01);
      }
      await toggle.uncheck();
      await page.locator(".cs-transport").getByText("Animation only").waitFor();
      await clip.selectOption({index:0});
      await page.locator(".cs-tabs").getByText("Sources",{exact:true}).click();
      await page.getByText("Edit rig",{exact:true}).waitFor();
      await page.getByText(/Weighted parent \/ r1-/).waitFor();
      await snap("strand-lineage");
      await page.locator(".cs-tabs").getByText("Rig",{exact:true}).click();
      await page.locator(".cs-rig").getByText("Back to parent").click();
      if (captures) {
        await clip.selectOption({label:"run"});
        const bounds=await page.locator("figure canvas").boundingBox();
        await orbit(page,bounds,1);
        await captureWrap(page,clip,captures,bounds,"original-wrap-");
      }
      await weights.selectOption({label:"Tie"});
      assert.deepEqual(errors,[]);
      assert.deepEqual(readFileSync(join(dir,"revs",pins.rev,"model.glb")),source);
    } catch (error) {
      console.log(errors,await page.locator(".cs-rig").innerText().then(s=>s.slice(0,650)));
      throw error;
    } finally { await page.close(); await shutdown(); }
  }});
}

async function orbit(page,{x,y,width,height},direction) {
  await page.mouse.move(x+width/2,y+height/2);
  await page.mouse.down();
  await page.mouse.move(x+width/2+direction*height/4,y+height/2,{steps:5});
  await page.mouse.up();
}

async function captureWrap(page,clip,captures,{x,y,width,height},prefix) {
  // Step the real viewer clock across the run cut. Seeking would
  // reset the simulation and hide any impulse on the first frame.
  await clip.evaluate(el=>{
    // Cancel any native tick and clear its timestamp before taking over.
    document.querySelector('[aria-label="Scrub"]').dispatchEvent(new Event("input"));
    const raf=window.requestAnimationFrame;
    const queue=new Map();
    let id=0;
    window.requestAnimationFrame=callback=>{ queue.set(++id,callback); return id; };
    window.runFrame=ms=>{
      const batch=[...queue.values()];
      queue.clear();
      for(const fn of batch) fn(ms);
    };
    window.resumeFrames=()=>{
      window.requestAnimationFrame=raf;
      delete window.runFrame;
      delete window.resumeFrames;
    };
    el.dispatchEvent(new Event("change"));
    window.runFrame(0);
  });
  for(const frame of [74,75,76,77,78]) {
    await page.evaluate(i=>window.runFrame(i*1000/120),frame);
    const fraction=Number(await page.getByLabel("Scrub").inputValue());
    assert(Math.abs(fraction-frame%76/76)<.001,`${prefix}${frame} at ${fraction}`);
    await page.screenshot({path:join(captures,prefix+frame+".png"),
      clip:{x:x+width*.25,y,width:width*.5,height:height*.5}});
  }
  await page.getByLabel("Scrub").evaluate(el=>{
    el.dispatchEvent(new Event("input"));
    window.resumeFrames();
  });
}

// Positive X arrow for the fixed Hope fixture and default endpoint camera.
async function dragTailX(page,box) {
  const {x,y,width,height}=await page.locator("figure canvas").boundingBox();
  const start=x+width/2+142*height/697,top=y+height/2+212*height/697;
  await page.mouse.move(start,top);
  await page.mouse.down();
  await page.mouse.move(start+32,top,{steps:6});
  await page.mouse.up();
  assert(Number(await box.getByLabel("Rest X").inputValue())>.017,"Tail moved along X");
  assert.equal(Number(await box.getByLabel("Rest Y").inputValue()),1.317);
  assert.equal(Number(await box.getByLabel("Rest Z").inputValue()),.177);
}
