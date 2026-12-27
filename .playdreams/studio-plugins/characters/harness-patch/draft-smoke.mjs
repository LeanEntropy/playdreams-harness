import { execFileSync } from "node:child_process";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { coverage } from "../server/regions.mjs";
import { createServer } from "node:http";
import { mask as makeMask } from "../tests/builders.mjs";
import { hash, randomUUID } from "node:crypto";
import { join } from "node:path";

// Use only the model and mask in a disposable, single-root project.
export async function draftSmoke({handlePrivateRequest,invoke,repoRoot,browser,cacheDir,captures,resolveWriteTarget,jobs,parts}) {
  const root=makeTempDir("draft-smoke-");
  const studio={repoRoot:root,token:randomUUID(),projectGeneration:randomUUID(),projectLive:()=>true};
  const links=jobs?.links(studio);
  const server=createServer(async(req,res)=>{
    if (links && await links.handle(req,res)) return;
    if (!await handlePrivateRequest(req,res,studio)) res.writeHead(404).end();
  });
  try {
    execFileSync("git",["init","-q"],{cwd:root});
    if (browser) cpSync(cacheDir(repoRoot),cacheDir(root),{recursive:true});
    const target=resolveWriteTarget(root,{workdir:root});
    assert(target.git);
    const dir=join("art","characters","hope");
    for (const file of ["character.json","revs/r0-legacy","masks",...(jobs && browser ? ["lineage","sources","preview.webp"] : [])])
      cpSync(join(repoRoot,dir,file),join(root,dir,file),{recursive:true});
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    studio.port=server.address().port;
    const Origin="http://127.0.0.1:"+studio.port;
    const base=Origin+"/api/art-studio/plugin/characters/";
    const headers={"X-Sprite-Studio-Token":studio.token};
    const read=async path=>(await fetch(base+path,{headers})).json();
    const {character}=await read("show?id=hope");
    const path="regions?id=hope&rev=r0-legacy&sha="+character.digest.slice(7);
    const {generation,model,uvHash,sha256:mask}=await read(path);
    const args={id:"hope",kind:"outfit",payload:{model,uvHash,mask,previous:"",rev:"r0-legacy",jumper:"#56c4d5"}};
    const post=(extra={},body=JSON.stringify(args))=>fetch(base+"draft",{method:"POST",body,
      headers:{...headers,Origin,"Content-Type":"application/json","x-pd-generation":generation,...extra}});
    for (const extra of [{"X-Sprite-Studio-Token":""},{Origin:"https://invalid.example"},{"x-pd-generation":"old"},{Origin:""}])
      assert.equal((await post(extra)).status,403);
    assert.equal((await post({"Content-Type":"text/plain"})).status,415);

    assert(!existsSync(join(root,dir,"outfits")));
    assert.equal((await (await post()).json()).code,"EDIT_TARGET_REQUIRED");
    headers["X-PD-Edit-Target"]=target.checkoutId;
    assert.equal((await post({}," ".repeat(2049))).status,403);
    const first=await (await post()).json();
    assert(first.outfitRev);
    if (parts) return await parts(studio,Origin,{id:"hope",rev:"r0-legacy",model,mask,uvHash});
    if (jobs) await jobs.check({studio,headers,Origin,base,params:{model,uvHash,mask,rev:"r0-legacy",outfitRev:first.outfitRev}});
    assert.equal((await post()).status,403);
    args.payload.previous=first.outfitRev;
    args.payload.jumper="#98bf73";
    const info=await invoke("char_show",{id:"hope"},{via:"mcp",linkId:"test"},{deps:{studio}});
    assert.equal(info.character.outfit.previous,first.outfitRev);
    args.workdir=root;
    const linked=()=>invoke("char_draft",args,{via:"mcp",linkId:"test"},{deps:{studio}});
    const next=await linked();
    assert(next.outfitRev);
    assert.deepEqual((await read(path)).draft,{previous:next.outfitRev,tints:{jumper:"#98bf73"}});
    studio.projectLive=()=>false;
    args.payload.previous=next.outfitRev;
    await assert.rejects(linked());
    assert.equal((await post()).status,403);
    studio.projectLive=()=>true;
    if (browser) await viewerDrafts(browser,Origin,studio,join(root,dir,"masks",uvHash),model,uvHash,captures);
  } finally {
    links?.close();
    server.close();
    server.closeAllConnections();
    rmSync(root,{recursive:true,force:true});
  }
}

async function viewerDrafts(browser,origin,studio,folder,model,uvHash,captures) {
  const context=await browser.newContext({viewport:{width:1360,height:820}});
  try {
    await context.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; },studio.token);
    await context.addInitScript(()=>{
      // Observe the decoded atlas before the first tint, then each actual upload.
      const proto=CanvasRenderingContext2D.prototype, put=proto.putImageData;
      proto.putImageData=function(image,...args) {
        if (image.width===2048 && image.height===2048) {
          window.originalAtlas ??= this.getImageData(0,0,2048,2048).data;
          window.paintedAtlas=image.data.slice();
        }
        return put.call(this,image,...args);
      };
    });
    const open=async()=>{
      const page=await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(origin+"/art-studio/characters?id=hope");
      await page.locator(".cs-outfit button").first().waitFor();
      return page;
    };
    const page=await open(), other=await open();
    const button=(name,p=page)=>p.getByRole("button",{name,exact:true});
    const status=(text,p=page)=>p.locator(".cs-outfit small").filter({hasText:text}).waitFor();
    const selected=async name=>{
      await page.locator('.cs-outfit [aria-pressed="true"]').waitFor();
      assert.equal(await button(name).getAttribute("aria-pressed"),"true");
    };
    await selected("Fern");
    const canvas=page.locator(".cs-preview canvas");
    const active=join(folder,"active.json");
    const selectedMask=existsSync(active);
    const {texels,sha256}=JSON.parse(readFileSync(selectedMask ? active : join(folder,"regions.json")));
    const bits=coverage(readFileSync(join(folder,selectedMask ? sha256+".png" : "regions.png")),2048,texels).toString("base64");
    const colours={Berry:[226,118,150],Original:[255,255,255],Lagoon:[86,196,213],Fern:[152,191,115]};
    for (const name of ["Berry","Original","Lagoon","Fern"]) {
      await button(name).click();
      const changed=await page.evaluate(({bits,rgb})=>{
        const mask=atob(bits), src=window.originalAtlas, dst=window.paintedAtlas;
        let count=0;
        for (let k=0;k<2048*2048;k++) {
          const inside=mask.charCodeAt(k>>3)&(1<<(k&7));
          let different=false;
          for (let c=0;c<4;c++) {
            const i=k*4+c;
            const want=inside && c<3 ? Math.floor((src[i]*rgb[c]+127)/255) : src[i];
            if (dst[i]!==want) throw Error("Unexpected atlas byte "+i);
            if (dst[i]!==src[i]) different=true;
          }
          if (different) count++;
        }
        return count;
      },{bits,rgb:colours[name]});
      assert.equal(changed,name==="Original"?0:texels,name+" coverage");
      const expected=await canvas.screenshot();
      await button("Save draft").click();
      await status("Draft saved");
      await page.reload();
      await selected(name);
      assert(expected.equals(await canvas.screenshot()),name+" changed after reload");
      if (name==="Berry") {
        await button("Lagoon",other).click();
        await button("Save draft",other).click();
        await status("Save unconfirmed",other);
        assert(await button("Save draft",other).isDisabled());
        await other.close();
        await page.reload();
        await selected("Berry");
        if (captures) await page.screenshot({path:join(captures,"reload.png")});
      }
    }
    const rows=Buffer.alloc(2049*2048);
    rows[1]=255;
    const bytes=makeMask(rows,2048);
    const replacement=hash("sha256",bytes);
    writeFileSync(join(folder,replacement+".png"),bytes);
    writeFileSync(active,JSON.stringify({model,uvHash,sha256:replacement,
      region:"jumper",texels:1,shared:0}));
    await button("Berry").click();
    await button("Save draft").click();
    await status("Save unconfirmed");
    await page.reload();
    await status("out of date");
    await selected("Original");
    assert(await button("Save draft").isDisabled());
  } finally { await context.close(); }
}

// Use a disposable copy of the seeded hand, including a viewer cache supplied by the host.
export function socketSmoke({browser,repoRoot,cacheDir,controlsFile,captures,...host}) {
  return draftSmoke({...host,browser,repoRoot,cacheDir,async parts(studio,origin) {
    const dir=join("art","characters","hope","sockets");
    cpSync(join(repoRoot,dir),join(studio.repoRoot,dir),{recursive:true});
    if (controlsFile) cpSync(controlsFile,join(cacheDir(studio.repoRoot),"examples/jsm/controls/TransformControls.js"));
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    try {
      page.setDefaultTimeout(10000);
      await page.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope");
      const open=()=>page.getByText("Edit hand socket").click();
      await page.getByText("Edit hand socket").waitFor();
      await page.evaluate(async()=>{
        const {TransformControls}=await import("three/addons/controls/TransformControls.js");
        const attach=TransformControls.prototype.attach;
        TransformControls.prototype.attach=function(node) {
          window.handle=this;
          return attach.call(this,node);
        };
      });
      await open();
      await page.waitForFunction(()=>window.handle?.object?.visible);
      const {x:px,y:py}=await page.evaluate(()=>{
        const {object,camera,domElement}=window.handle;
        const p=object.getWorldPosition(object.position.clone()).project(camera);
        const rect=domElement.getBoundingClientRect();
        return {x:rect.left+rect.width*(1+p.x)/2,y:rect.top+rect.height*(1-p.y)/2};
      });
      await page.mouse.move(px,py);
      await page.mouse.down();
      await page.mouse.move(px+22,py+12,{steps:4});
      await page.mouse.up();
      await page.getByText("Unsaved offset").waitFor();
      await page.getByRole("button",{name:"Reset",exact:true}).click();
      const x=page.getByLabel("Position X",{exact:true}),z=page.getByLabel("Rotation Z",{exact:true});
      await x.fill("0.025");
      await page.getByLabel("Socket tool").selectOption("rotate");
      await z.fill("15");
      await page.getByLabel("Snap 1 cm").check();
      await page.getByRole("button",{name:"Save socket"}).click();
      await page.locator(".cs-item [role=status]").filter({hasText:/Saved/}).waitFor();
      await open();
      const lantern=page.getByLabel("Harbour lantern"), rowing=page.getByLabel("Game owns both hands");
      await page.getByLabel("Loadout name").fill("Night watch");
      await page.getByRole("button",{name:"Save loadout"}).click();
      await page.getByText("Saved loadout / Night watch").waitFor();
      await rowing.check();
      assert(await lantern.isDisabled() && !await lantern.isChecked());
      if (captures) await page.screenshot({path:join(captures,"loadout.png")});
      await page.reload();
      await page.getByRole("button",{name:/Night watch/}).click();
      assert(await lantern.isChecked() && !await rowing.isChecked());
      await open();
      assert.equal(await x.inputValue(),"0.025");
      assert.equal(await z.inputValue(),"15");
      await x.fill("1.2");
      assert(await page.getByRole("button",{name:"Save socket"}).isDisabled());
      await page.getByRole("button",{name:"Reset",exact:true}).click();
      assert.equal(await x.inputValue(),"0.025");
      assert.deepEqual(errors,[]);
    } finally { await page.close(); }
  }});
}

// The ring and skinned mesh must both return to their original positions.
export function poseSmoke({browser,cacheDir,controlsFile,captures,...host}) {
  return draftSmoke({...host,browser,cacheDir,async parts(studio,origin) {
    if (controlsFile) cpSync(controlsFile,join(cacheDir(studio.repoRoot),"examples/jsm/controls/TransformControls.js"));
    cpSync(join(import.meta.dirname,"../fixtures/fox"),join(studio.repoRoot,"art/characters/fox"),{recursive:true});
    const page=await browser.newPage({viewport:{width:1440,height:1080}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    try {
      await page.addInitScript(t=>{ if (window===top) window.SS_PAGE = {linkToken:t}; },studio.token);
      for (const [id,slot] of [["hope","RightUpperArm"],["fox","Tail1"]]) {
        await page.goto(origin+"/art-studio/characters?id="+id+"&pane=rig");
        const removed=id==="hope"?"Head":"Tail8";
        const map=page.locator(".cs-map");
        await map.locator("summary").filter({hasText:/Humanoid|Quadruped/}).click();
        await map.getByLabel(removed,{exact:true}).selectOption("");
        await map.getByText("Save rig map").click();
        await map.getByText("Saved for this rig").waitFor();
        await page.reload();
        await map.getByText("Saved for this rig").waitFor();
        const box=page.locator(".cs-pose"),clip=page.getByLabel("Animation clip",{exact:true});
        const pick=box.locator("select"),slider=box.getByLabel("Rotate Z");
        const canvas=page.locator(".cs-preview canvas");
        const shot=()=>canvas.screenshot();
        const sample=async()=>{
          await clip.selectOption({index:1});
          await page.locator(".cs-transport input").first().evaluate(e=>{
            e.value=.41;
            e.dispatchEvent(new Event("input"));
          });
          return shot();
        };
        const before=await sample();
        await box.locator("summary").click();
        await box.getByText(/Drag a ring/).waitFor();
        assert.equal(await clip.inputValue(),"Rest pose");
        assert(!(await pick.locator("option").allTextContents()).some(s=>s.startsWith(removed+" ")));
        const joint=(await pick.locator("option").allTextContents()).find(s=>s.startsWith(slot+" "));
        assert(joint);
        await pick.selectOption({label:joint});
        const rest=await shot();
        await slider.fill("-48");
        assert(!rest.equals(await shot()));
        if (captures) await page.screenshot({path:join(captures,id+"-pose.png")});
        await pick.selectOption({index:0});
        await box.getByLabel("Rotate X").fill("15");
        await pick.selectOption({label:joint});
        assert.equal(await slider.inputValue(),"-48");
        await box.getByText("Reset pose").click();
        assert.equal(await slider.inputValue(),"0");
        assert(rest.equals(await shot()),id+" rest mismatch");
        const buttons=box.locator(".cs-presets button");
        if (id==="hope") {
          assert.equal(await buttons.count(),6);
          const frames=[];
          for (const button of await buttons.all()) {
            await button.click();
            const frame=await shot(),name=await button.textContent();
            assert(!rest.equals(frame) && !frames.some(f=>f.equals(frame)),name);
            frames.push(frame);
            if (["T","Reach up","Crouch"].includes(name)) {
              const report=box.locator(".cs-edges");
              assert.equal(await report.textContent(),"");
              await box.getByText("Check stretch").click();
              const first=await report.innerText();
              console.log(name,first);
              assert.match(first,/face 11045[\s\S]*v3188 .*L_Thigh[\s\S]*v4822 .*L_Forearm/);
              if (captures) await page.screenshot({path:join(captures,"stretch-"+name.replace(" ","-")+".png")});
              for (let i=1;i<12;i++) {
                await report.getByText("Next edge").click();
                const edge=await report.innerText();
                assert.notEqual(edge,first);
                if (edge.includes("R_Forearm")) {
                  console.log(name,edge);
                  if (captures) await page.screenshot({path:join(captures,"right-"+name.replace(" ","-")+".png")});
                  break;
                }
              }
              await button.click();
              assert(frame.equals(await shot()),"stretch overlay persisted");
            }
            if (captures) await page.screenshot({path:join(captures,"hope-"+name.toLowerCase().replace(" ","-")+".png")});
          }
          await box.getByText("Crouch",{exact:true}).click();
          assert(frames[2].equals(await shot()),"preset depends on previous pose");
          await box.getByText("Reset pose").click();
          assert(rest.equals(await shot()),"preset reset mismatch");
          await box.getByText("Sit",{exact:true}).click();
        } else assert.equal(await buttons.count(),0);
        await slider.fill("30");
        const loop=box.locator(".cs-loop");
        await loop.click();
        await box.locator(".cs-loop + small").filter({hasText:id==="hope"?/^Crouch$/:/^Manual pose$/}).waitFor();
        assert(!rest.equals(await shot()),id+" loop static");
        if (captures) await page.screenshot({path:join(captures,id+"-stress.png")});
        await loop.click();
        const held=await shot();
        await page.waitForTimeout(800);
        assert(held.equals(await shot()),id+" stopped pose drift");
        await loop.click();
        await box.locator(".cs-loop + small").filter({hasText:/→/}).waitFor();
        await box.getByText("Reset pose").click();
        assert(rest.equals(await shot()),id+" loop reset mismatch");
        await slider.fill("30");
        await loop.click();
        await box.locator(".cs-loop + small").filter({hasText:/→/}).waitFor();
        assert(before.equals(await sample()),id+" clip mismatch");
        assert(!await pick.isVisible());
      }
      assert.deepEqual(errors,[]);
    } finally { await page.close(); }
  }});
}

export async function animationSmoke({browser,captures,...host}) {
  return draftSmoke({...host,browser,async parts(studio,origin) {
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    try {
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.setDefaultTimeout(15000);
      await page.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope&pane=animation");
      const panel=page.locator(".cs-animation:not(.cs-face)");
      await panel.getByText("Auto-contact slip").waitFor();
      const canvas=page.getByLabel("3D preview",{exact:true});
      // The focus ring comes and goes with the focus. It is no part of the picture.
      const picture=()=>canvas.screenshot({style:".cs-layout canvas {outline:none!important}"});
      // Keep the viewport fixed across inspector heights for exact pixel comparisons.
      await canvas.evaluate(el=>el.parentElement.style.height="540px");
      const box=await canvas.boundingBox();
      await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
      await page.mouse.down();
      await page.mouse.move(box.x+box.width*.68,box.y+box.height*.46,{steps:4});
      await page.mouse.up();
      for(const label of ["walk","run"]) {
        await page.getByLabel("Animation clip",{exact:true}).selectOption({label});
        await page.getByLabel("Scrub",{exact:true}).evaluate(el=>{
          el.value=".48";
          el.dispatchEvent(new Event("input"));
        });
        const travel=panel.getByLabel("Travel (m per loop)");
        await travel.fill("2.5");
        await travel.press("Enter");
        const trail=panel.getByLabel("Show foot trails");
        const withTrail=await picture();
        if (captures) await page.screenshot({path:join(captures,label+".png")});
        await trail.uncheck();
        const clean=await picture();
        assert(!clean.equals(withTrail));
        await trail.check();
        await page.getByRole("button",{name:"Overview",exact:true}).click();
        assert(clean.equals(await picture()));
        await page.getByRole("button",{name:"Animation",exact:true}).click();
        assert(withTrail.equals(await picture()));
        const auto=panel.locator("fieldset dd");
        const before=await auto.allTextContents();
        assert.equal(before.length,4);
        await travel.fill("0");
        await panel.getByLabel("Contact height (cm)").focus();
        assert.notDeepEqual(await auto.allTextContents(),before);
      }
      await panel.getByLabel("Show foot trails").uncheck();
      const original=await picture();
      await panel.locator("summary").first().click();
      await panel.locator("select").first().selectOption({label:"walk"});
      const hold=async fraction=>{
        await page.getByLabel("Scrub",{exact:true}).evaluate((el,value)=>{
          el.value=value;
          el.dispatchEvent(new Event("input"));
        },fraction);
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        return picture();
      };
      const stop=panel.getByText("Stop preview",{exact:true});
      const repeat=panel.getByText("Repeat A → B → A",{exact:true});
      await repeat.click();
      const plain=await hold(.02);
      await panel.getByLabel("Warp speeds").check();
      await repeat.click();
      const warped=await hold(.02);
      assert(!warped.equals(plain));
      assert(!(await hold(.87)).equals(warped));
      assert((await hold(.02)).equals(warped));
      if (captures) await page.screenshot({path:join(captures,"fade.png")});
      await stop.click();
      assert(original.equals(await picture()));
      await panel.getByLabel("Upper body only").check();
      await panel.getByLabel(/Reference frame/).fill("4");
      await panel.getByText("Preview layer",{exact:true}).click();
      const layered=await hold(.48);
      assert(!layered.equals(original));
      if (captures) await page.screenshot({path:join(captures,"layer.png")});
      await panel.locator('input[type="range"]').fill("0");
      assert(original.equals(await picture()));
      await stop.click();
      assert(original.equals(await picture()));
      const compare=panel.getByText("Compare A and B",{exact:true});
      const meanRgbDifference=()=>canvas.evaluate(el=>{
        const ctx=document.createElement("canvas").getContext("2d");
        const {width:w,height:h}=el,half=Math.floor((w-1)/2);
        ctx.canvas.width=w;
        ctx.canvas.height=h;
        // Force a synchronous redraw before reading the WebGL back buffer.
        document.dispatchEvent(new Event("visibilitychange"));
        ctx.drawImage(el,0,0);
        const left=ctx.getImageData(0,0,half,h).data;
        const right=ctx.getImageData(w-half,0,half,h).data;
        return left.reduce((sum,v,i)=>sum+Math.abs(v-right[i]),0)/(half*h*3);
      });
      await compare.click();
      await hold(.48);
      assert(await meanRgbDifference()>1);
      if (captures) await page.screenshot({path:join(captures,"compare.png")});
      await panel.locator("select").first().selectOption({label:"run"});
      await compare.click();
      await page.waitForTimeout(450);
      assert(await meanRgbDifference()<.01);
      const first=await hold(.22);
      assert(await meanRgbDifference()<.01);
      assert(!first.equals(await hold(.91)));
      assert(await meanRgbDifference()<.01);
      assert(first.equals(await hold(.22)));
      await panel.getByText("Random frame ×12").click();
      const sheet=panel.getByRole("dialog"),tiles=sheet.locator("canvas");
      const labels=()=>sheet.locator(".cs-tiles div").allTextContents();
      const frames=await labels();
      assert.equal(frames.length,12);
      assert.equal(new Set(frames.filter(x=>!x.includes("→")).map(x=>x.split(" · ")[0])).size,7);
      assert.equal(frames.filter(x=>x.includes("→")).length,5);
      const pixels=()=>tiles.evaluateAll(nodes=>nodes.map(el=>{
        const data=el.getContext("2d").getImageData(0,0,el.width,el.height).data;
        let count=0;
        for(let i=0;i<data.length;i+=4) if(Math.abs(data[i]-data[0])>10) count++;
        return count;
      }));
      const before=await pixels();
      assert.equal(before.length,12);
      assert(before.every(n=>n>500));
      if (captures) await page.screenshot({path:join(captures,"sheet.png")});
      await sheet.getByText("Shuffle").click();
      assert.notDeepEqual(await labels(),frames);
      assert.notDeepEqual(await pixels(),before);
      await sheet.getByText("Close").click();
      assert(first.equals(await picture()));
      await stop.click();
      assert(original.equals(await picture()));
      const add=panel.getByText("Add at playhead",{exact:true});
      await add.click();
      const marker=panel.getByLabel("Move footL");
      await marker.fill("0.317");
      await panel.getByText("Save events",{exact:true}).click();
      await panel.getByText("Events saved").waitFor();
      if (captures) await page.screenshot({path:join(captures,"events.png")});
      await page.reload();
      const transport=page.getByLabel("Animation clip",{exact:true});
      await transport.selectOption({label:"walk"});
      await add.waitFor();
      assert.equal(await marker.count(),0);
      await transport.selectOption({label:"run"});
      assert.equal(await marker.inputValue(),"0.317");
      assert.deepEqual(errors,[]);
    } finally { await page.close(); }
  }});
}
