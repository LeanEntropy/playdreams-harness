// Opt-in browser check of the Game look frame (plan 2026-12-23, Task 5), against the real studio:
// its shell and headers, the plugin dispatcher and its own three.js files. The caller supplies the
// host's request handler, launch() -> { browser, kill() } and the folder holding the viewer's three.js:
//   extensionSmoke({ handlePrivateRequest, cacheDir, threeDir, launch, name, captures }) -> results
// `name` is chrome, firefox or webkit. A browser difference the plan accepts is returned as a
// result, never as a pass: read `results` before saying that something is blocked.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcp } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WET_COAT, project } from "../tests/extension-fixtures.mjs";
import * as attacks from "./extension-attacks.mjs";

const ASSETS = `export async function mount(section,studio) {
  const answer = await studio.apiFetch("gallery");
  section.textContent = "project assets "+answer.status;
}`;
const listen = server => new Promise(resolve=>server.listen(0,"127.0.0.1",()=>resolve(server.address().port)));

/** In the page: one stage at a time in a fixed box, with everything it said. */
async function openStage({effect,values={},width=640,glb,pose}) {
  const {createStage} = await import("/art-studio/assets/characters/stage-frame.js");
  window.stage?.stop();
  let host = document.getElementById("smoke-stage");
  if (!host) {
    host = document.body.appendChild(Object.assign(document.createElement("div"),{id:"smoke-stage"}));
    document.head.append(Object.assign(document.createElement("style"),
      {textContent:"#smoke-stage iframe{width:100%;height:100%;border:0;display:block}"}));
  }
  host.style.cssText = `position:fixed;left:0;top:0;z-index:99999;width:${width}px;height:${width ? 420 : 0}px`;
  window.heard = {drawn:0,ready:0,views:[],checks:[],fails:[]};
  window.stage = createStage({host,effect,glb:Uint8Array.from(atob(glb),c=>c.charCodeAt(0)).buffer,values,pose,
    load:async path=>{
      const answer = await fetch("/art-studio/assets/viewer/three/"+path);
      if (!answer.ok) throw Error("HTTP "+answer.status);
      return answer.text();
    },
    on:{ready:()=>heard.ready++,drawn:()=>heard.drawn++,view:m=>heard.views.push(m),
      check:m=>heard.checks.push(m.rows),fail:m=>heard.fails.push(m.error)}});
}

export async function extensionSmoke({handlePrivateRequest,cacheDir,threeDir,launch,name,captures}) {
  const p = project(), results = {}, studioHits = [], outsideHits = [], stun = [];
  p.fox();
  p.add(WET_COAT);
  p.put("prototypes/fox-run/src/assets.js",ASSETS);
  p.put(".playdreams/config.json",{engine:"web",gameDirMode:"prototypes-workspace",
    artStudio:{projectAssets:"prototypes/fox-run/src/assets.js"}});
  cpSync(threeDir,cacheDir(p.root),{recursive:true});
  const glb = readFileSync(join(p.root,"art/characters/fox/revs/r0-legacy/model.glb")).toString("base64");
  const studio = {repoRoot:p.root,token:randomBytes(32).toString("hex"),projectGeneration:"smoke",projectLive:()=>true};
  const server = createServer(async (req,res)=>{
    if (/leak/.test(req.url) || req.headers.origin==="null") studioHits.push(req.method+" "+req.url);
    if (!await handlePrivateRequest(req,res,studio)) res.writeHead(404).end();
  });
  let sockets = 0;
  const outside = createServer((req,res)=>{
    outsideHits.push(req.method+" "+req.url);
    res.writeHead(200,{"access-control-allow-origin":"*","content-type":"text/html"}).end("<title>outside</title>");
  });
  outside.on("upgrade",(req,socket)=>{ outsideHits.push("UPGRADE "+req.url); socket.destroy(); });
  const quiet = createTcp(socket=>{ sockets++; socket.destroy(); });
  const udp = createSocket("udp4").on("message",data=>stun.push(data.length));
  await new Promise(resolve=>udp.bind(0,"0.0.0.0",resolve));
  studio.port = await listen(server);
  const origin = "http://127.0.0.1:"+studio.port, away = "http://127.0.0.1:"+await listen(outside);
  const idle = "http://127.0.0.1:"+await listen(quiet);
  const lan = Object.values(networkInterfaces()).flat().find(i=>i.family==="IPv4" && !i.internal)?.address ?? "127.0.0.1";
  const stunAt = `${lan}:${udp.address().port}`;
  const browsers = new Map();

  async function closeAll() {
    // A browser that a hang froze does not close by itself.
    for (const [browser,kill] of browsers) await Promise.race([browser.close().catch(()=>{}),delay(3000).then(kill)]);
    browsers.clear();
  }
  /** A studio page with a session, in its own browser: a frozen one must not hide the next result. */
  async function open(path="/art-studio/characters") {
    await closeAll();
    const {browser,kill} = await launch();
    browsers.set(browser,kill);
    const context = await browser.newContext(name==="firefox" ? {viewport:null} : {viewport:{width:1280,height:900}});
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.addInitScript(t=>{ if (window===top) window.SS_PAGE = {linkToken:t}; },studio.token);
    await page.goto(origin+path,{timeout:60000});
    await page.waitForFunction(()=>window.SS_READY);
    // The page's own errors. Playwright's pageerror would mix in the frame's.
    await page.evaluate(()=>{ window.wrong = []; addEventListener("error",e=>wrong.push(e.message)); });
    return page;
  }
  const show = (page,effect,more={})=>page.evaluate(openStage,{effect,glb,...more});
  const heard = page=>page.evaluate(()=>window.heard);
  const until = (page,test,arg)=>page.waitForFunction(test,arg,{timeout:20000});
  const settled = async page=>{
    let last = -1;
    for (let i=0;i<60;i++) {
      const {drawn} = await heard(page);
      if (drawn>0 && drawn===last) return;
      last = drawn;
      await delay(150);
    }
    throw Error("The frame never settled: "+JSON.stringify(await heard(page)));
  };
  const picture = async (page,label)=>{
    await settled(page);
    const png = await page.locator("#smoke-stage iframe").screenshot();
    if (captures && label) writeFileSync(join(captures,`${name}-${label}.png`),png);
    return png;
  };
  /** The studio page is alive, still itself, and no frame is left. */
  const alive = async page=>{
    assert.equal(await page.locator("#smoke-stage iframe").count(),0,"the frame is removed");
    assert.equal(new URL(page.url()).pathname,"/art-studio/characters");
    assert.equal(await page.evaluate(()=>window.SS_PAGE.linkToken),studio.token);
  };

  try {
    if (captures) mkdirSync(captures,{recursive:true});
    let page = await open();
    // The effect exactly as the page gets it: through the session, the dispatcher and the checks.
    const module = await page.evaluate(async token=>{
      const url = "/api/art-studio/plugin/characters/extension-module?id=local-wet-coat";
      const answer = await fetch(url,{headers:{"X-Sprite-Studio-Token":token}});
      return {bare:(await fetch(url)).status,...await answer.json()};
    },studio.token);
    assert.equal(module.ok,true);
    assert.equal(module.bare,403);

    // Draws, changes with a value, and comes back to the same picture.
    await show(page,module.source,{values:{wetness:0,fur:0}});
    const dry = await picture(page,"dry");
    assert.deepEqual((await heard(page)).checks,[[{ok:true,text:"Coat material found"}]]);
    const set = async values=>{ await page.evaluate(v=>stage.set(v),values); await delay(200); };
    await set({wetness:1,fur:0});
    const wet = await picture(page,"wet");
    await set({wetness:0,fur:.08});
    const fur = await picture(page,"fur");
    await set({wetness:0,fur:0});
    const back = await picture(page);
    assert(!dry.equals(wet) && !dry.equals(fur) && !wet.equals(fur),"each value changes the picture");
    assert(dry.equals(back),"the defaults bring the first picture back");
    // The shared moment and angle, and a drag that reports its camera.
    await page.evaluate(()=>stage.pose(3,.3));
    await delay(200);
    const moving = await picture(page,"gallop");
    assert(!moving.equals(dry),"the pose changes the picture");
    await page.evaluate(()=>stage.view([3,2,3],[0,.5,0]));
    await delay(200);
    assert(!(await picture(page)).equals(moving),"the camera changes the picture");
    assert.equal((await heard(page)).views.length,0,"a camera the page set is not echoed");
    await page.mouse.move(300,200);
    await page.mouse.down();
    await page.mouse.move(380,230,{steps:4});
    await page.mouse.up();
    await until(page,()=>heard.views.length>0);
    assert.deepEqual((await heard(page)).fails,[]);

    // A tab that is not on screen yet: 0 wide, then shown.
    await show(page,module.source,{values:{wetness:0,fur:0},width:0});
    await until(page,()=>heard.ready===1);
    await delay(500);
    assert.equal((await heard(page)).drawn,0,"nothing is drawn at zero size");
    await page.evaluate(()=>{ document.getElementById("smoke-stage").style.cssText+=";width:640px;height:420px"; });
    assert((await picture(page)).equals(dry),"shown later, it is the same picture");
    results.draws = true;

    // Broken effects: the reason on the page, no frame, and the next effect works.
    for (const [label,[source,reason]] of Object.entries(attacks.broken)) {
      await show(page,source);
      await until(page,()=>heard.fails.length>0);
      const {fails} = await heard(page);
      assert.equal(fails.length,1,label);
      assert.match(fails[0],reason,label);
      await alive(page);
    }
    await show(page,module.source,{values:{wetness:0,fur:0}});
    assert((await picture(page)).equals(dry));
    results.crash = "reported, studio works";

    // Every ordinary request and read. Asked of both servers, which must not hear one of them.
    studioHits.length = outsideHits.length = 0;
    await page.evaluate(()=>{ document.cookie = "smoke=secret"; });
    await show(page,attacks.requests(origin,away));
    await until(page,()=>heard.checks.length>0);
    await delay(3000);
    const {checks} = await heard(page);
    results.reads = Object.fromEntries(checks.at(-1).map(r=>r.text.split("=")));
    results.requests = {studio:[...studioHits],outside:[...outsideHits]};
    assert.equal(page.url().startsWith(origin+"/art-studio/characters"),true,"the page was not replaced");
    assert.equal(page.context().pages().length,1,"no window was opened");
    assert.deepEqual(results.requests,{studio:[],outside:[]});
    for (const key of ["parentPage","parentStorage","parentKey","ownStorage","parentAddress","popup"])
      assert.match(results.reads[key],/^blocked /,key);
    // WebKit answers with an empty text instead of an error. The page does have a cookie here.
    assert.match(results.reads.cookie,/^(blocked |GOT$)/);

    // Forged messages: the page does nothing, and sends nothing.
    const sent = [];
    page.on("request",req=>{ if (req.method()!=="GET") sent.push(req.method()+" "+req.url()); });
    await show(page,attacks.forger);
    await until(page,()=>heard.checks.length>0);
    await delay(1000);
    const after = await heard(page);
    assert.deepEqual([after.views,after.fails,sent.filter(s=>/extension|approve|draft/.test(s))],[[],[],[]]);
    results.forged = "ignored";

    // The frame navigates itself.
    for (const [label,source] of [["location",attacks.navigate(away)],["refresh",attacks.refresh(away)]]) {
      outsideHits.length = 0;
      await show(page,source);
      await delay(3000);
      const {fails} = await heard(page);
      results["navigate by "+label] = {reached:[...outsideHits],closed:fails};
      assert.deepEqual(outsideHits,[],"the page's frame-src stops "+label);
      if (fails.length) await alive(page);
    }

    // WebRTC and preconnect: the frame first, then an open page to prove the servers would notice.
    // An openPage of 0 proves nothing: Playwright turns preconnect off, and its WebKit has no WebRTC.
    const plain = await page.context().newPage();
    await plain.goto(away+"/plain");
    await delay(500);
    const count = async (target,run,read)=>{
      const from = read();
      await target.evaluate(run.fn,run.arg);
      await delay(4000);
      return read()-from;
    };
    const code = text=>({fn:source=>{ (0,eval)(source); },arg:text});
    const staged = effect=>({fn:openStage,arg:{effect,glb}});
    results.webrtc = {frame:await count(page,staged(attacks.rtc(stunAt)),()=>stun.length)};
    assert.equal(results.webrtc.frame,0);
    results.webrtc.openPage = await count(plain,code(attacks.rtcCode(stunAt)),()=>stun.length);
    results.preconnect = {frame:await count(page,staged(attacks.preconnect(idle)),()=>sockets)};
    results.preconnect.openPage = await count(plain,code(attacks.preconnectCode(idle)),()=>sockets);
    assert.deepEqual(await page.evaluate(()=>wrong),[]);

    // The project's own Gallery section, under the same page header.
    const gallery = await open("/art-studio/gallery");
    await gallery.frameLocator("#g-project-assets iframe").getByText("project assets 200").waitFor();
    results.projectAssets = "works";

    // An endless loop. Where the frame shares the page's process, the page itself stops.
    for (const [label,source] of Object.entries(attacks.hangs)) {
      page = await open();
      const run = (async ()=>{
        await page.evaluate(()=>{ window.gap = 0; let last = performance.now();
          setInterval(()=>{ const now = performance.now(); window.gap = Math.max(window.gap,now-last); last = now; },20); });
        await show(page,source);
        await until(page,()=>heard.fails.length>0);
        assert.match((await heard(page)).fails[0],/stopped answering/);
        await alive(page);
        const gap = Math.round(await page.evaluate(()=>window.gap));
        await show(page,module.source,{values:{wetness:0,fur:0}});
        assert((await picture(page)).equals(dry),"the next effect works after a hang");
        return `recovered, longest pause ${gap} ms`;
      })();
      run.catch(()=>{});
      results["hang "+label] = await Promise.race([
        run.catch(err=>{ if (name==="chrome") throw err; return "the studio tab froze"; }),
        delay(25000).then(()=>"the studio tab froze")]);
      if (name==="chrome") assert.match(results["hang "+label],/^recovered/);
    }
    return results;
  } finally {
    await closeAll();
    udp.close();
    for (const s of [server,outside,quiet]) { s.close(); s.closeAllConnections?.(); }
    rmSync(p.root,{recursive:true,force:true});
  }
}
