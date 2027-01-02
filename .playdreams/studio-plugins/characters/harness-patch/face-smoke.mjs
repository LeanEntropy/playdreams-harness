import { execFileSync } from "node:child_process";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { checkSplit,mouthStudy } from "../tests/head-split.mjs";
import { compareHead } from "./compare-head.mjs";
import assert from "node:assert/strict";
import { hash,randomUUID } from "node:crypto";
import { cpSync,readFileSync,mkdirSync,rmSync,writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { blinkStudy } from "../tests/blink-study.mjs";
import { bakeFace,buildFace } from "../server/exporters/face.mjs";
import { geometry } from "../server/inspect.mjs";
import { headOffsetDriver } from "../client/head-offset.js";
import { fixture,splitHeadFixture,movingAtlasFixture } from "../tests/builders.mjs";

export async function faceSmoke({browser,repoRoot,cacheDir,handlePrivateRequest,captures,hope=false,compare=false,cameraTest=false,registry}) {
  const root=makeTempDir("face-smoke-");
  const studio={repoRoot:root,token:randomUUID(),projectGeneration:randomUUID(),projectLive:()=>true};
  const server=createServer(async(req,res)=>{
    if (!await handlePrivateRequest(req,res,studio)) res.writeHead(404).end();
  });
  let page;
  try {
    execFileSync("git",["init","-q"],{cwd:root});
    cpSync(cacheDir(repoRoot),cacheDir(root),{recursive:true});
    const dir=join(root,"art","characters","head"),rev=join(dir,"revs","r0-legacy");
    mkdirSync(rev,{recursive:true});
    const morph=compare==="morph-greeting";
    const greeting=morph || compare==="greeting"?movingAtlasFixture():null;
    if (morph) {
      greeting.bytes=splitHeadFixture(undefined,true);
      greeting.take.keys.forEach(k=>{ k.weights={jawOpen:k.time}; });
    }
    const bytes=greeting?bakeFace(greeting.bytes,greeting.take):splitHeadFixture(undefined,true);
    const digest="sha256:"+hash("sha256",bytes);
    writeFileSync(join(dir,"character.json"),JSON.stringify({schemaVersion:1,id:"head",name:"Split head test",
      role:"player",kind:"biped",tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"}));
    writeFileSync(join(rev,"rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
      inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
    writeFileSync(join(rev,"model.glb"),bytes);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    studio.port=server.address().port;
    page=await browser.newPage({viewport:{width:1440,height:920}});
    page.setDefaultTimeout(10000);
    await page.addInitScript(token=>{ if (window===top) window.SS_PAGE = {linkToken:token}; },studio.token);
    if (compare==="review") {
      const study=mouthStudy(checkSplit(readFileSync(join(repoRoot,"art/characters/hope/revs/r0-legacy/model.glb"))),true);
      const record=JSON.parse(readFileSync(join(rev,"rev.json")));
      record.outputs.glb="sha256:"+hash("sha256",study);
      writeFileSync(join(rev,"rev.json"),JSON.stringify(record));
      writeFileSync(join(rev,"model.glb"),study);
      await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=head&pane=face");
      const panel=page.locator(".cs-face");
      const button=name=>panel.getByRole("button",{name,exact:true});
      const smile=panel.getByLabel("Frown / smile",{exact:true});
      await smile.fill("0.4");
      await button("Review expressions").click();
      assert(await button("Download ratings").isDisabled());
      assert(await button("Sadness · Unclear").isDisabled());
      await button("Joy · Reads clearly").click();
      if (captures) await page.screenshot({path:join(captures,"joy.png")});
      await button("Sadness").click();
      await button("Sadness · Unclear").click();
      if (captures) await page.screenshot({path:join(captures,"sadness.png")});
      const pending=page.waitForEvent("download");
      await button("Download ratings").click();
      const csv=readFileSync(await (await pending).path(),"utf8");
      assert(csv.includes(record.outputs.glb.slice(7)+",shore-front,Joy,Reads clearly,mouthSmileLeft=0.9"));
      assert(csv.includes(",Sadness,Unclear,") && csv.includes(",unrated,"));
      await button("Back to editing").click();
      assert.equal(await smile.inputValue(),"0.4");
      await button("Review expressions").click();
      assert.equal(await button("Joy · Reads clearly").getAttribute("aria-pressed"),"true");
      return csv.split("\r\n").length-1;
    }
    await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=head&pane=animation");
    const clip=page.getByLabel("Animation clip",{exact:true});
    await clip.waitFor();
    // Observe the actual displayed scene without exposing any production debug API.
    const observe=()=>page.evaluate(async()=>{
      const T=await import("three"),proto=T.AnimationMixer.prototype,update=proto.update;
      proto.update=function(dt) {
        const result=update.call(this,dt);
        window.sampleRoot=this.getRoot();
        return result;
      };
    });
    await observe();
    if (greeting) {
      const g=geometry(bytes).g;
      const accessor=g.accessors[g.animations.find(a=>a.name==="Greeting")?.samplers[0].output];
      const jaw=i=>bytes.readFloatLE(28+bytes.readUInt32LE(12)+g.bufferViews[accessor.bufferView].byteOffset+4*i);
      let pose;
      const driver=headOffsetDriver(g.extras.headOffset,()=>pose,q=>{pose=q;});
      async function check(t,closed) {
        const actual=await page.evaluate(()=>{
          const body=window.sampleRoot.getObjectByName("Body"),head=window.sampleRoot.getObjectByName("Head");
          return {jaw:head.morphTargetInfluences?.[0],closed:head.material.map!==body.material.map,q:body.skeleton.bones[1].quaternion.toArray()};
        });
        if (morph) assert.ok(Math.abs(actual.jaw-(t==="stop"?0:jaw(Math.round(t*100))))<1e-5,"jaw at "+t);
        else assert.equal(actual.closed,closed,"blink at "+t);
        assert.ok(actual.q.every((v,i)=>Math.abs(v-pose[i])<1e-6),"Greeting head at "+t);
      }
      async function solo(scrub,panel) {
        for (const t of [0,.5,.51,1,.5]) {
          await scrub.fill(String(t));
          driver.seek(t,()=>{pose=[0,0,0,1];});
          await check(t);
          if (captures && t===.5) await page.screenshot({path:join(captures,panel+"-solo.png")});
        }
      }
      if (morph) {
        const scrub=page.getByLabel("Scrub",{exact:true});
        await clip.selectOption({label:"Greeting"});
        await solo(scrub,"viewer");
        await clip.selectOption({label:"Rest pose"});
        pose=[0,0,0,1];
        await check("stop");
        await clip.selectOption({label:"Turn"});
        await scrub.fill("0.25");
        await page.locator(".cs-animation summary").filter({hasText:"Compare"}).click();
        await page.getByLabel(/Second clip/).selectOption({label:"Greeting"});
        await page.getByText("Play B as face over A",{exact:true}).click();
        for (const t of [0,.5,.51,1,.5]) {
          await scrub.fill(String(t));
          const angle=Math.min(t,1-t)*Math.PI/6;
          driver.seek(t,()=>{pose=[0,Math.sin(angle),0,Math.cos(angle)];});
          await check(t);
          if (captures && t===.51) await page.screenshot({path:join(captures,"animation-greeting.png")});
        }
        await page.getByText("Stop preview",{exact:true}).click();
        pose=[0,Math.sin(Math.PI/24),0,Math.cos(Math.PI/24)];
        await check("stop");
      }
      await page.locator(".cs-tabs").getByText("Face",{exact:true}).click();
      const face=page.locator(".cs-face"),time=face.getByLabel("Face time");
      await face.getByText(/Baked take . Greeting/).waitFor();
      await face.getByText(/Face timeline/).click();
      if (morph) await solo(time,"face");
      await face.getByLabel("Body layer").selectOption({label:"Turn"});
      for (const t of [0,.5,.51,1,.5]) {
        await time.fill(String(t));
        const angle=Math.min(t,1-t)*Math.PI/6;
        driver.seek(t,()=>{pose=[0,Math.sin(angle),0,Math.cos(angle)];});
        await check(t,!morph && !!g.nodes[2].extras.eyeAtlas.playback.frames[Math.round(t*100)]);
        if (morph && captures && (t===.51 || t===1))
          await page.screenshot({path:join(captures,"morph-greeting-"+t+".png")});
      }
      await face.getByText("Stop",{exact:true}).click();
      assert.equal(await time.inputValue(),"0");
      pose=[0,0,0,1];
      await check("stop",false);
      if (morph) {
        const edit=face.getByText("Edit expressions",{exact:true});
        await edit.click();
        await face.getByText(/Face timeline/).click();
        const jawSlider=face.getByLabel("jawOpen",{exact:true});
        await jawSlider.fill("0.37");
        await face.getByText("Set key",{exact:true}).click();
        await face.getByText("View baked take",{exact:true}).click();
        await time.fill("0.5");
        driver.seek(.5,()=>{pose=[0,Math.sin(Math.PI/12),0,Math.cos(Math.PI/12)];});
        await check(.5);
        await edit.click();
        await time.fill("0.25");
        assert.equal(await jawSlider.inputValue(),"0.37");
      }
      return;
    }
    const sample=()=>page.getByLabel("Scrub",{exact:true}).evaluate(el=>{
      return Array.from({length:21},(_,i)=>{
        el.value=i/20;
        el.dispatchEvent(new Event("input"));
        const root=window.sampleRoot,head=root.getObjectByName("Head"),body=root.getObjectByName("Body");
        root.updateMatrixWorld(true);
        const vertex=(m,k)=>m.localToWorld(m.getVertexPosition(k,m.position.clone())).toArray();
        return {bones:body.skeleton.bones.map(b=>b.matrixWorld.toArray()),body:[0,1,2].map(k=>vertex(body,k)),
          head:[0,1,2].map(k=>vertex(head,k)),jaw:head.morphTargetInfluences[head.morphTargetDictionary.jawOpen]};
      });
    });
    await page.evaluate(async()=>{
      const {OrbitControls}=await import("three/addons/controls/OrbitControls.js");
      const update=OrbitControls.prototype.update;
      OrbitControls.prototype.update=function(...args){
        window.orbit=this;
        return update.apply(this,args);
      };
    });
    await clip.selectOption({label:"Bob"});
    const baseline=await sample();
    await page.locator(".cs-animation summary").filter({hasText:"Compare"}).click();
    await page.getByLabel("B · Second clip").selectOption({label:"Speak"});
    if (captures) {
      await page.getByLabel("Scrub",{exact:true}).fill("0.5");
      await page.screenshot({path:join(captures,"body.png")});
    }
    await page.getByText("Play B as face over A",{exact:true}).click();
    const combined=await sample();
    combined.forEach(({bones,body,head,jaw},i)=>{
      const factor=Math.min(i,20-i)/10;
      assert.ok(Math.abs(bones[0][13]-factor/8)<1e-8);
      assert.deepEqual(bones,baseline[i].bones);
      assert.deepEqual(body,baseline[i].body);
      assert.deepEqual(head.slice(0,2),body.slice(0,2));
      assert.ok(Math.abs(jaw-factor)<1e-8);
      assert.ok(Math.abs(baseline[i].head[2][1]-head[2][1]-jaw/4)<1e-8);
      assert.equal(Math.hypot(head[2][0],head[2][2]),0);
    });
    await page.getByLabel("Scrub",{exact:true}).fill("0.5");
    if (captures) await page.screenshot({path:join(captures,"combined.png")});
    await page.getByText("Stop preview",{exact:true}).click();
    assert.deepEqual(await sample(),baseline);
    await clip.selectOption({label:"Turn"});
    const turning=await sample();
    for (const label of ["Nod","Talk"]) {
      await page.getByLabel("B · Second clip").selectOption({label});
      await page.getByText("Play B as face over A",{exact:true}).click();
      (await sample()).forEach(({bones,body,head,jaw},i)=>{
        const fraction=Math.min(i,20-i)/10;
        const angle=degrees=>fraction*degrees*Math.PI/180;
        const {sin,cos}=Math;
        const x=angle(30),y=angle(30),z=angle(40);
        assert.deepEqual(bones[0],turning[i].bones[0]);
        assert.deepEqual(body,turning[i].body);
        assert.deepEqual(head.slice(0,2),body.slice(0,2));
        assert.ok(Math.abs(jaw-(label==="Talk"?0.25+0.75*fraction:0))<1e-6);
        // World basis Rz(parent) Ry(body head) Rx(nod minus its 20 degree start).
        const expected=[
          cos(z)*cos(y),sin(z)*cos(y),-sin(y),0,
          cos(z)*sin(y)*sin(x)-sin(z)*cos(x),sin(z)*sin(y)*sin(x)+cos(z)*cos(x),cos(y)*sin(x),0,
          cos(z)*sin(y)*cos(x)+sin(z)*sin(x),sin(z)*sin(y)*cos(x)-cos(z)*sin(x),cos(y)*cos(x),0,
          0,0,0,1
        ];
        expected.forEach((v,k)=>assert.ok(Math.abs(bones[1][k]-v)<1e-6,label+" sample "+i+" matrix "+k));
        head[2].forEach((v,k)=>assert.ok(Math.abs(v-expected[4+k]*(2-jaw/4))<1e-6));
      });
      await page.getByLabel("Scrub",{exact:true}).fill("0.5");
      if (captures) await page.screenshot({path:join(captures,label+".png")});
      await page.getByText("Stop preview",{exact:true}).click();
      assert.deepEqual(await sample(),turning);
    }
    const jaw=page.getByLabel("jawOpen",{exact:true});
    const weight=()=>page.evaluate(()=>window.sampleRoot.getObjectByName("Head").morphTargetInfluences[0]);
    const camera=()=>page.evaluate(()=>[...window.orbit.object.position.toArray(),...window.orbit.target.toArray()]);
    await page.locator(".cs-views").getByRole("button",{name:"Reset"}).click();
    const opening=await camera();
    await page.locator(".cs-tabs").getByText("Face",{exact:true}).click();
    assert.equal(await page.locator(".cs-face details:nth-of-type(n+3) input:disabled").count(),51);
    assert.equal(await page.locator(".cs-face details:nth-of-type(n+3) input:enabled").count(),1);
    assert.equal(await clip.isVisible(),false);
    const face=page.locator(".cs-face");
    await page.evaluate(()=>{
      const mesh=window.sampleRoot.getObjectByName("Head");
      window.original=[mesh.geometry,mesh.material];
    });
    await face.getByText("Clean",{exact:true}).click();
    assert.ok(await page.evaluate(()=>window.sampleRoot.getObjectByName("Head").material.isMeshBasicMaterial));
    await face.getByText("Shape",{exact:true}).click();
    await jaw.fill("0.75");
    assert.ok(await page.evaluate(()=>{
      const mesh=window.sampleRoot.getObjectByName("Head");
      return mesh.material.wireframe && mesh.geometry.attributes.color.getX(2)===1;
    }));
    assert.equal(await page.getByLabel("Jaw",{exact:true}).inputValue(),"0.75");
    assert.equal(await weight(),.75);
    const front=await camera();
    assert.equal(front[4],1.5);
    assert.ok(front[2]<0);
    if (captures) await page.screenshot({path:join(captures,"sliders.png")});
    await page.locator(".cs-face").getByText("3/4",{exact:true}).click();
    const quarter=await camera();
    assert.ok(quarter[0]>0 && Math.abs(quarter[0]+quarter[2])<1e-6);
    await page.locator(".cs-face").getByText("Profile",{exact:true}).click();
    const side=await camera();
    assert.ok(side[0]>0 && Math.abs(side[2])<1e-6);
    await page.getByText("Zero sliders",{exact:true}).click();
    assert.equal(await weight(),0);
    const timeline=face.getByText(/Face timeline/),time=face.getByLabel("Face time");
    await timeline.click();
    await face.getByLabel("Body layer").selectOption({label:"Turn"});
    const key=face.getByText("Set key",{exact:true});
    await key.click();
    await time.fill("1");
    await jaw.fill("1");
    await key.click();
    const matrices=()=>page.evaluate(()=>{
      const root=window.sampleRoot;
      root.updateMatrixWorld(true);
      return root.getObjectByName("Body").skeleton.bones.map(b=>b.matrixWorld.toArray());
    });
    await time.fill("4");
    assert.equal(await weight(),1);
    for (let i=0;i<20;i++) {
      await time.fill(String(i/20));
      assert.deepEqual(await matrices(),turning[i].bones);
      const u=i/20;
      assert.ok(Math.abs(await weight()-u*u*(3-2*u))<1e-6);
    }
    await time.fill("1");
    await face.getByLabel("Head nod").fill("40");
    await key.click();
    await time.fill("0.5");
    const [hips,headMatrix]=await matrices();
    assert.deepEqual(hips,turning[10].bones[0]);
    const base=turning[10].bones[1],r=20*Math.PI/180;
    for (let i=0;i<3;i++) {
      assert.ok(Math.abs(headMatrix[4+i]-base[4+i]*Math.cos(r)-base[8+i]*Math.sin(r))<1e-6);
    }
    // Compare the exported local offset to the actual Face mixer on animated Turn.
    const localHead=()=>page.evaluate(()=>window.sampleRoot.getObjectByName("Body").skeleton.bones[1].quaternion.toArray());
    const endpoint={nod:40,turn:-32,tilt:23};
    await time.fill("1");
    for (const [axis,value] of Object.entries(endpoint)) await face.getByLabel("Head "+axis).fill(String(value));
    await key.click();
    const draft=bakeFace(bytes,{clip:{name:"Mixed",dur:4,fps:100,visemes:[],blinks:[]},
      keys:[{time:0,weights:{jawOpen:0},head:{nod:0,turn:0,tilt:0}},
        {time:1,weights:{jawOpen:1},head:endpoint}]});
    const track=geometry(draft).g.extras.headOffset;
    let local;
    const driver=headOffsetDriver(track,()=>local,q=>{local=q;});
    for (const t of [.5,.93,1,1.25,.27,.5,0,.5]) {
      await time.fill(String(t));
      const angle=Math.min(t%1,1-t%1)*Math.PI/6;
      const body=[0,Math.sin(angle),0,Math.cos(angle)];
      driver.seek(t,()=>{local=body;});
      const actual=await localHead();
      assert.ok(actual.every((v,i)=>Math.abs(v-local[i])<1e-6),"mixed head at "+t);
    }
    driver.reset();
    assert.ok(local.every((v,i)=>Math.abs(v-[0,Math.sin(Math.PI/12),0,Math.cos(Math.PI/12)][i])<1e-6));
    await face.getByText("Play",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="Face time"]').valueAsNumber>.52);
    await face.getByText("Pause",{exact:true}).click();
    await time.fill("1");
    await face.getByText("Delete key",{exact:true}).click();
    assert.equal(await weight(),0);
    await time.fill("0.5");
    assert.ok((await localHead()).every((v,i)=>Math.abs(v-local[i])<1e-6),"restored Turn after removing offset");
    await face.getByLabel("Viseme",{exact:true}).selectOption("aa");
    await face.getByText("Set viseme",{exact:true}).click();
    assert.ok(Math.abs(await weight()-.85)<1e-6);
    assert.deepEqual(await matrices(),turning[10].bones);
    assert.equal(await jaw.inputValue(),"0");
    await face.getByText("jawOpen  0.85",{exact:true}).waitFor({timeout:3000});
    const duration=face.getByLabel("Clip duration",{exact:true});
    await duration.selectOption("10");
    await time.fill("9.5");
    await face.getByText("Set viseme",{exact:true}).click();
    assert.ok(Math.abs(await weight()-.85)<1e-6);
    assert.equal(await duration.locator('option[value="4"]').isDisabled(),true);
    await face.getByLabel("New clip name").fill("Greeting");
    await face.getByText("Save clip",{exact:true}).click();
    await face.getByText(/Saved Greeting/).waitFor();
    await time.fill("0.7");
    assert.equal(await weight(),0);
    await face.getByText("aa 0.50 s",{exact:true}).click();
    await face.getByText("Delete viseme",{exact:true}).click();
    assert.equal(await weight(),0);
    await jaw.fill("1");
    await page.locator(".cs-tabs").getByText("Overview").click();
    assert.equal(await weight(),0);
    assert.ok(await page.evaluate(()=>{
      const mesh=window.sampleRoot.getObjectByName("Head");
      return mesh.geometry===window.original[0] && mesh.material===window.original[1];
    }));
    // Back where it was before Face, once the stage has its own size again.
    await page.waitForFunction(was=>[...window.orbit.object.position.toArray(),...window.orbit.target.toArray()]
      .every((v,i)=>Math.abs(v-was[i])<1e-6),opening,{timeout:3000});
    assert.equal(await clip.isVisible(),true);
    await page.locator(".cs-tabs").getByText("Face",{exact:true}).click();
    await page.reload();
    await jaw.waitFor();
    await observe();
    assert.equal(await jaw.inputValue(),"0");
    await timeline.click();
    await face.getByText("Load clip",{exact:true}).click();
    await face.getByText("Loaded Greeting.").waitFor();
    assert.equal(await duration.inputValue(),"10");
    await time.fill("10");
    await face.getByText("aa 9.50 s",{exact:true}).click();
    assert.ok(Math.abs(await weight()-.85)<1e-6);
    await face.getByText("aa 0.50 s",{exact:true}).click();
    await face.getByText("jawOpen  0.85",{exact:true}).waitFor();
    assert.equal(await jaw.inputValue(),"0");
    // Supply deterministic scores at the API boundary without camera permissions.
    await page.route("**/face-clips?*",route=>{
      const req=route.request();
      if (req.method()!=="POST") return route.continue();
      const data=req.postDataJSON();
      data.capture={device:"webcam",channels:["jawOpen"],
        samples:Array.from({length:301},(_,i)=>[Math.round(i*1000/30),i/300])};
      return route.continue({postData:JSON.stringify(data)});
    },{times:1});
    await face.getByLabel("New clip name").fill("Synthetic");
    await face.getByText("Save clip",{exact:true}).click();
    await face.getByText(/Saved Synthetic/).waitFor();
    await face.getByText("Load clip",{exact:true}).click();
    await face.getByText("Loaded Synthetic.").waitFor();
    for (const t of [10,8.25,0]) {
      await time.fill(String(t));
      assert.ok(Math.abs(await weight()-t/10)<.0001);
    }
    if (registry) {
      const linkId=randomUUID();
      const tools=registry.toolsFor({forward:(name,args,meta)=>
        registry.invoke(name,args,{...meta,via:"mcp",linkId},{deps:{studio}})});
      async function call(name,args) {
        const result=await tools.find(t=>t.name===name).handler(args);
        assert.ok(!result.isError,result.content?.[0]?.text);
        return result;
      }
      const model={id:"head",rev:"r0-legacy"};
      const {sha,supported}=await call("char_face_info",model);
      assert.equal(sha,hash("sha256",bytes));
      assert.deepEqual(supported,["jawOpen"]);
      const pins={...model,sha,workdir:root};
      const poses=args=>call("char_face_pose",{...pins,...args});
      const clips=args=>call("char_face_clip",{...pins,...args});
      const head={nod:0,turn:0,tilt:0},weights={jawOpen:.75};
      const image=await page.evaluate(()=>document.createElement("canvas").toDataURL("image/jpeg"));
      const saved=await poses({op:"save",previous:(await poses({op:"list"})).previous,image,
        pose:{name:"MCP Jaw",from:"manual",tags:[],head,weights}});
      const pose=await poses({op:"load",key:saved.poses[0].key});
      assert.deepEqual(pose.weights,weights);
      const list=await clips({op:"list"});
      assert.ok(list.clips.some(c=>c.name==="Synthetic"));
      const name="MCP Greeting";
      const added=await clips({op:"save",previous:list.previous,clip:{name,dur:10,blinks:[],
        visemes:[{time:8,name:"aa"}],keys:[{time:0,head,weights:{jawOpen:0}},
          {time:5,head,weights:pose.weights},{time:7,head,weights:{jawOpen:0}}]}});
      const key=added.clips.find(c=>c.name===name).key;
      const receipt=await clips({op:"export",key});
      assert.equal(receipt.path,"face/exports/"+receipt.sha256+".glb");
      const draft=readFileSync(join(dir,receipt.path));
      assert.equal(hash("sha256",draft),receipt.sha256);
      assert.deepEqual(readFileSync(join(rev,"model.glb")),bytes);
      await page.reload();
      await jaw.waitFor();
      await observe();
      await face.getByText("MCP Jaw",{exact:true}).click();
      assert.equal(await jaw.inputValue(),"0.75");
      if (captures) await page.screenshot({path:join(captures,"mcp-pose.png")});
      await timeline.click();
      await face.getByLabel("Saved face clips").selectOption(key);
      await face.getByText("Load clip",{exact:true}).click();
      await face.getByText("Loaded "+name+".",{exact:true}).waitFor();
      const samples=await page.evaluate(async({data,name})=>{
        const {GLTFLoader}=await import("three/addons/loaders/GLTFLoader.js");
        const {animations}=await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer,"");
        const [track]=animations.find(c=>c.name===name).tracks;
        const curve=track.createInterpolant();
        return Array.from(track.times,(t,i)=>{
          if (t!==Math.fround(i/100)) throw Error("Unexpected draft time");
          return curve.evaluate(i/100)[0];
        });
      },{data:[...draft],name});
      assert.equal(samples.length,1001);
      const maxError=await time.evaluate((slider,samples)=>{
        let error=0;
        for (const [i,value] of samples.entries()) {
          slider.value=String(i/100);
          slider.dispatchEvent(new Event("input"));
          const mesh=window.sampleRoot.getObjectByName("Head");
          error=Math.max(error,Math.abs(mesh.morphTargetInfluences[0]-value));
        }
        return error;
      },samples);
      // Float32 key times shift the steep edges of the viseme slightly.
      assert.ok(maxError<1e-5,String(maxError));
      await time.fill("8");
      assert.ok(Math.abs(await weight()-.85)<1e-6);
      if (captures) await page.screenshot({path:join(captures,"mcp-clip.png")});
      return {samples:samples.length,maxError};
    }
    const installCanvasCamera=async()=>{
      await page.evaluate(()=>{
        const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
        canvas.width=320;
        canvas.height=240;
        setInterval(()=>ctx.fillRect(0,0,320,240),33);
        navigator.mediaDevices.getUserMedia=async()=>{
          const stream=canvas.captureStream(30);
          window.cameraTrack=stream.getVideoTracks()[0];
          return stream;
        };
        // Exercise real inference on blank frames. Inject a known jaw ramp only after checking loss.
        window.Worker=class extends Worker {
          constructor(...args) {
            super(...args);
            this.addEventListener("message",({data})=>{
              if (data.error) console.error(data.error);
              if (data.time>500 && !data.scores) data.scores={jawOpen:Math.min(1,data.time/10000),
                eyeBlinkLeft:Number(data.time<3000),eyeBlinkRight:Number(data.time>7000)};
            });
          }
        };
      });
    };
    if (cameraTest && compare!=="atlas") {
      await installCanvasCamera();
      await face.getByText("Webcam",{exact:true}).click();
      const start=face.getByText("Record take",{exact:true});
      await start.click();
      await face.getByText(/Face lost/).waitFor({timeout:60000});
      await face.getByText(/Tracking .* 1\./).waitFor();
      if (captures) await page.screenshot({path:join(captures,"camera.png")});
      await face.getByText(/Recorded \d+ frames/).waitFor({timeout:16000});
      assert.equal(await page.evaluate(()=>window.cameraTrack.readyState),"ended");
      await face.getByLabel("New clip name").fill("Worker");
      await face.getByText("Save clip",{exact:true}).click();
      await face.getByText(/Saved Worker/).waitFor();
      await face.getByText("Load clip",{exact:true}).click();
      await face.getByText("Loaded Worker.").waitFor();
      await time.fill("8.25");
      assert.ok(Math.abs(await weight()-.825)<.04);
      await start.click();
      await face.getByText(/Tracking .* 1\./).waitFor();
      await face.getByText("Cancel recording").click();
      assert.equal(await page.evaluate(()=>window.cameraTrack.readyState),"ended");
    }
    if (hope || compare) {
      for (const file of ["character.json","revs/r0-legacy"]) {
        const path=join("art","characters","hope",file);
        cpSync(join(repoRoot,path),join(root,path),{recursive:true});
      }
      await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=hope&pane=face");
      await page.getByText("No ARKit shapes on this revision.").waitFor();
      assert.equal(await page.locator(".cs-face details:nth-of-type(n+3) input:disabled").count(),52);
      await page.locator(".cs-face").getByText("3/4",{exact:true}).click();
      if (captures) await page.screenshot({path:join(captures,"hope-face.png")});
      if (compare==="atlas") {
        const source=readFileSync(join(root,"art","characters","hope","revs","r0-legacy","model.glb"));
        const {glb}=checkSplit(source),end=20+glb.readUInt32LE(12);
        const json=JSON.parse(glb.subarray(20,end)),[left,right]=blinkStudy(source);
        json.nodes.find(n=>n.name==="Face").extras={eyeAtlas:{left,right,cutoff:.5}};
        const study=fixture(json,glb.subarray(end+8));
        const record=JSON.parse(readFileSync(join(rev,"rev.json")));
        record.outputs.glb="sha256:"+hash("sha256",study);
        writeFileSync(join(rev,"rev.json"),JSON.stringify(record));
        writeFileSync(join(rev,"model.glb"),study);
        await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=head&pane=face");
        await face.getByText(/Eye atlas/).waitFor();
        await observe();
        await timeline.click();
        await face.getByLabel("Body layer").selectOption({label:"walk"});
        const closed=()=>page.evaluate(()=>{
          const head=window.sampleRoot.getObjectByName("Face"),body=window.sampleRoot.getObjectByName("Hope");
          if (body.material.map.isDataTexture) throw Error("Changed body atlas");
          return head.material.map!==body.material.map;
        });
        const checkTexture=async(t,bits)=>{
          // Compare every byte to the original canvas preview, including untouched texels.
          const mismatch=await page.evaluate(state=>{
            const head=window.sampleRoot.getObjectByName("Face"),{left,right}=head.userData.eyeAtlas;
            const body=window.sampleRoot.getObjectByName("Hope"),{width,height}=body.material.map.image;
            const canvas=Object.assign(document.createElement("canvas"),{width,height});
            const ctx=canvas.getContext("2d");
            ctx.drawImage(body.material.map.image,0,0);
            const expected=ctx.getImageData(0,0,width,height).data;
            [left,right].forEach((mask,i)=>{
              if (state & (1<<i)) for (const [pixel,w,...rgb] of mask)
                rgb.forEach((c,j)=>expected[4*pixel+j]+=(c-expected[4*pixel+j])*w);
            });
            const image=head.material.map.image;
            if (!state) { ctx.clearRect(0,0,width,height); ctx.drawImage(image,0,0); }
            const actual=state?image.data:ctx.getImageData(0,0,width,height).data;
            if (actual.length!==expected.length) return "length";
            for (let i=0;i<actual.length;i++) if (actual[i]!==expected[i]) return i;
            return null;
          },bits);
          assert.equal(mismatch,null,"Unexpected RGBA byte at "+t+"s, offset "+mismatch);
        };
        const pose=()=>page.evaluate(()=>{
          const values=[];
          window.sampleRoot.traverse(node=>{ if (node.isBone) values.push(...node.matrixWorld.elements); });
          return values;
        });
        if (cameraTest) {
          await installCanvasCamera();
          await face.getByText("Webcam",{exact:true}).click();
          await face.getByText(/Only left and right blink/).waitFor();
          const guide=face.getByLabel("Guide me through 10 s of blinks");
          await guide.check();
          const start=face.getByText("Record guided take",{exact:true});
          await duration.selectOption("4");
          await start.click();
          await face.getByText("Look straight ahead",{exact:true}).waitFor({timeout:60000});
          await face.getByText("Cancel recording",{exact:true}).click();
          assert.equal(await duration.inputValue(),"4");
          assert.equal(await page.evaluate(()=>window.cameraTrack.readyState),"ended");
          await start.click();
          await face.getByText("Wink your left eye",{exact:true}).waitFor({timeout:60000});
          assert(await guide.isDisabled());
          if (captures) await page.screenshot({path:join(captures,"guide.png")});
          await face.getByText("Wink your right eye",{exact:true}).waitFor();
          await face.getByText(/Recorded \d+ frames\. Face lost on [1-9]\d* frames?\. .*0\.000 s\./).waitFor({timeout:60000});
          assert.equal(await duration.inputValue(),"10");
          assert(await guide.isEnabled());
          if (captures) await page.screenshot({path:join(captures,"summary.png")});
          assert.equal(await page.evaluate(()=>window.cameraTrack.readyState),"ended");
          await face.getByLabel("New clip name").fill("Lids");
          const post=page.waitForRequest(r=>r.method()==="POST" && r.url().includes("face-clips?"));
          await face.getByText("Save clip",{exact:true}).click();
          const {capture}= (await post).postDataJSON();
          assert.deepEqual(capture.channels,["eyeBlinkLeft","eyeBlinkRight"]);
          assert.equal(capture.samples.at(-1)[0],10000);
          await face.getByText(/Saved Lids/).waitFor();
          await page.reload();
          await face.getByText(/Eye atlas/).waitFor();
          await observe();
          await timeline.click();
          await face.getByText("Load clip",{exact:true}).click();
          await face.getByText("Loaded Lids.").waitFor();
          await face.getByLabel("Body layer").selectOption({label:"walk"});
          const checkpoints=[["2",1],["5",0],["9",2],["10",2],["0",0]],walk=new Map();
          for (const [t,state] of checkpoints) {
            await time.fill(t);
            await checkTexture(t,state);
            walk.set(t,await pose());
            if (captures && ["2","9"].includes(t)) await page.screenshot({path:join(captures,"low-recorded-"+t+".png")});
          }
          assert.notDeepEqual(walk.get("2"),walk.get("5"));
          // Resolve the saved clip and its pinned poses from disk, just like a draft export.
          const clip=await face.getByLabel("Saved face clips").inputValue();
          const query=new URLSearchParams({id:"head",rev:"r0-legacy",sha:hash("sha256",study),clip});
          const draft=await buildFace({paths:{characters:join(root,"art","characters")}},query);
          assert.equal(draft.playback,"eye-atlas");
          assert.deepEqual(draft.omittedChannels.capture,[]);
          record.outputs.glb="sha256:"+draft.sha256;
          writeFileSync(join(rev,"rev.json"),JSON.stringify(record));
          writeFileSync(join(rev,"model.glb"),draft.glb);
          await page.reload();
          await face.getByText(/Baked take . Lids/).waitFor();
          await observe();
          await timeline.click();
          assert.equal(await time.getAttribute("max"),"10");
          assert.equal(await face.getByText("Record take",{exact:true}).count(),0);
          await face.getByLabel("Body layer").selectOption({label:"walk"});
          for (const [t,state] of checkpoints) {
            await time.fill(t);
            await checkTexture(t,state);
            assert.deepEqual(await pose(),walk.get(t));
            if (captures && ["2","9"].includes(t)) await page.screenshot({path:join(captures,"low-baked-"+t+".png")});
          }
          return {samples:capture.samples.length,bones:walk.get("2").length/16,checkpoints:walk.size};
        }
        await time.fill("1");
        assert.equal(await closed(),false);
        await face.getByText("Set blink",{exact:true}).click();
        const walk=new Map();
        for (const t of ["0.2","0.6","1","1.08","0.93","2"]) {
          await time.fill(t);
          walk.set(t,await pose());
        }
        assert.notDeepEqual(walk.get("0.2"),walk.get("0.6"));
        for (const [t,state] of [["1",true],["1.08",false],["0.93",true]]) {
          await time.fill(t);
          assert.equal(await closed(),state);
          if (captures) await page.screenshot({path:join(captures,"atlas-"+t+".png")});
        }
        await face.getByText("Stop",{exact:true}).click();
        assert.equal(await closed(),false);
        await time.fill("1");
        await page.locator(".cs-tabs").getByText("Overview").click();
        assert.equal(await closed(),false);
        await page.locator(".cs-tabs").getByText("Face",{exact:true}).click();
        await time.fill("1");
        assert.equal(await closed(),true);
        await page.locator("button[data-char=hope]").filter({hasText:"Hope"}).click();
        await page.getByText("No ARKit shapes on this revision.").waitFor();
        assert.equal(await closed(),false);
        const capture={device:"webcam",channels:["eyeBlinkLeft","eyeBlinkRight"],
          samples:[[0,0,0],[200,1,0],[400,0,0],[600,0,1],[800,0,0]]};
        const draft=bakeFace(study,{clip:{name:"Winks",dur:2,fps:100,capture,visemes:[],blinks:[1]},
          keys:[{time:0,weights:{},head:{nod:0,turn:0,tilt:0}}]});
        record.outputs.glb="sha256:"+hash("sha256",draft);
        writeFileSync(join(rev,"rev.json"),JSON.stringify(record));
        writeFileSync(join(rev,"model.glb"),draft);
        await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=head&pane=face");
        await face.getByText(/Baked take . Winks/).waitFor();
        await observe();
        await timeline.click();
        assert.equal(await time.getAttribute("max"),"2");
        assert.equal(await face.getByLabel("Clip duration").isDisabled(),true);
        assert.equal(await face.getByText("Set blink",{exact:true}).count(),0);
        assert.equal(await face.getByText("Play",{exact:true}).isEnabled(),true);
        await face.getByLabel("Body layer").selectOption({label:"walk"});
        for (const [t,bits] of [["0.2",1],["0.6",2],["1",3],["1.08",0],["2",0],["0.93",3]]) {
          await time.fill(t);
          assert.deepEqual(await pose(),walk.get(t));
          assert.equal(await closed(),!!bits);
          await checkTexture(t,bits);
          if (captures && ["0.2","0.6","1","1.08"].includes(t))
            await page.screenshot({path:join(captures,"baked-"+t+".png")});
        }
        await face.getByText("Stop",{exact:true}).click();
        assert.equal(await closed(),false);
        assert.equal(await time.inputValue(),"0");
        return;
      }
      if (compare==="controls") {
        const study=mouthStudy(checkSplit(readFileSync(join(root,"art","characters","hope","revs","r0-legacy","model.glb"))),true);
        const record=JSON.parse(readFileSync(join(rev,"rev.json")));
        record.outputs.glb="sha256:"+hash("sha256",study);
        writeFileSync(join(rev,"rev.json"),JSON.stringify(record));
        writeFileSync(join(rev,"model.glb"),study);
        await page.goto("http://127.0.0.1:"+studio.port+"/art-studio/characters?id=head&pane=face");
        const smile=page.getByLabel("Frown / smile",{exact:true});
        await smile.fill("0.8");
        await face.getByText("Left",{exact:true}).click();
        await smile.fill("-0.6");
        for (const [name,w] of Object.entries({mouthSmileLeft:"0",mouthSmileRight:"0.8",mouthFrownLeft:"0.6",mouthFrownRight:"0"}))
          assert.equal(await page.getByLabel(name,{exact:true}).inputValue(),w);
        await face.getByText("Both",{exact:true}).click();
        await face.getByText("Mixed",{exact:true}).waitFor();
        const tilt=face.getByLabel("Head tilt",{exact:true});
        async function savePose(name,angle) {
          await tilt.fill(angle);
          await face.getByText("Save expression",{exact:true}).click();
          await face.getByLabel("Pose name").fill(name);
          await face.getByText("Save new",{exact:true}).click();
          await face.getByRole("button",{name,exact:true}).waitFor();
        }
        await savePose("Wry","-12");
        await smile.fill("1");
        await savePose("Happy","8");
        await page.reload();
        await tilt.waitFor();
        await page.evaluate(async()=>{
          const {OrbitControls}=await import("three/addons/controls/OrbitControls.js");
          const orbitUpdate=OrbitControls.prototype.update;
          OrbitControls.prototype.update=function(...args) {
            window.orbit=this;
            return orbitUpdate.apply(this,args);
          };
          const T=await import("three"),proto=T.Bone.prototype,update=proto.updateMatrixWorld;
          proto.updateMatrixWorld=function(...args) {
            if (/^(head|face)$/i.test(this.name)) {
              window.restHead??=this.quaternion.clone();
              window.headJoint=this;
            }
            return update.apply(this,args);
          };
        });
        await face.getByText("Front",{exact:true}).click();
        await face.getByRole("button",{name:"Wry",exact:true}).click();
        const degrees=()=>page.evaluate(()=>window.restHead.clone().normalize().angleTo(window.headJoint.quaternion.clone().normalize())*180/Math.PI);
        assert.ok(Math.abs(await degrees()-12)<.001);
        assert.equal(await tilt.inputValue(),"-12");
        assert.equal(await face.getByLabel("mouthFrownLeft",{exact:true}).inputValue(),"0.6");
        if (captures) await page.screenshot({path:join(captures,"pose-wry.png")});
        await face.getByLabel("Mix poses",{exact:true}).fill("50");
        assert.equal(await tilt.inputValue(),"-2");
        assert.equal(await face.getByLabel("mouthSmileRight",{exact:true}).inputValue(),"0.9");
        assert.deepEqual(await face.locator("img").evaluateAll(images=>images.map(i=>i.naturalWidth)),[128,128]);
        if (captures) await page.screenshot({path:join(captures,"pose-mix.png")});
        await timeline.click();
        const layer=face.getByLabel("Body layer");
        const walk=await layer.locator("option").evaluateAll(opts=>opts.findIndex(o=>/walk/i.test(o.text)));
        assert.ok(walk>0);
        await layer.selectOption({index:walk});
        await duration.selectOption("10");
        await key.click();
        await time.fill("2");
        await face.getByRole("button",{name:"Happy",exact:true}).click();
        await key.click();
        await time.fill("1");
        await face.getByLabel("Graph blendshape").selectOption("mouthSmileLeft");
        await face.getByLabel("Viseme",{exact:true}).selectOption("E");
        await face.getByText("Set viseme",{exact:true}).click();
        await face.getByLabel("New clip name").fill("Harbour hello");
        await face.getByText("Save clip",{exact:true}).click();
        await face.getByText(/Saved Harbour hello/).waitFor();
        await timeline.scrollIntoViewIfNeeded();
        await face.getByText("Face timeline",{exact:false}).waitFor();
        if (captures) await page.screenshot({path:join(captures,"timeline.png")});
        const cameraState=()=>page.evaluate(()=>{
          const {object,target}=window.orbit;
          const head=window.headJoint.getWorldPosition(target.clone());
          return {fov:object.fov,distance:object.position.distanceTo(target),error:target.distanceTo(head),
            offset:object.position.clone().sub(head).toArray()};
        });
        const close=await cameraState();
        await page.getByLabel("Lighting",{exact:true}).selectOption("morning");
        const game=face.getByText("In game",{exact:true});
        await game.click();
        for (const [view,distance] of [["shore",6.3],["chase",Math.hypot(17,4.3)]]) {
          await face.getByLabel("Game camera").selectOption(view);
          for (const t of ["0.12","0.39","0.77"]) {
            await time.fill(t);
            const state=await cameraState();
            assert.equal(state.fov,55);
            assert.ok(state.error<1e-6 && Math.abs(state.distance-distance)<1e-6,JSON.stringify(state));
          }
          await game.scrollIntoViewIfNeeded();
          if (captures) await page.screenshot({path:join(captures,view+".png")});
        }
        await face.getByText("Texture",{exact:true}).click();
        const restored=await cameraState();
        assert.equal(restored.fov,close.fov);
        assert.ok(restored.offset.every((v,i)=>Math.abs(v-close.offset[i])<1e-6));
        await game.click();
        await page.locator(".cs-tabs").getByText("Overview").click();
        assert.equal((await cameraState()).fov,close.fov);
        assert.ok(await degrees()<.001,"Restoration error in degrees "+await degrees());
        await page.locator(".cs-tabs").getByText("Face",{exact:true}).click();
        await face.getByLabel("Expression preset").selectOption({label:"Joy"});
        assert.equal(await smile.inputValue(),"0.9");
        await face.getByText("Zero sliders",{exact:true}).click();
        await smile.fill("1");
        for (const mode of ["Texture","Clean","Shape"]) {
          await face.getByText(mode,{exact:true}).click();
          if (captures) await page.screenshot({path:join(captures,"control-"+mode+".png")});
        }
        await game.click();
        await page.locator("button[data-char=hope]").filter({hasText:"Hope"}).click();
        await page.getByText("No ARKit shapes on this revision.").waitFor();
        assert.equal((await cameraState()).fov,close.fov);
        return;
      }
      if (compare) return await compareHead(page,readFileSync(join(root,"art","characters","hope","revs","r0-legacy","model.glb")),captures,compare);
    }
  } finally {
    await page?.close();
    server.close();
    server.closeAllConnections();
    rmSync(root,{recursive:true,force:true});
  }
}
