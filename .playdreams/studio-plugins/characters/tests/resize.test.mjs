import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clampSize, loadSize, saveSize, keyStep, limits, presets, defaultSize, initialSize, storageKey, viewerResize } from "../client/resize.js";
// The harness keeps ONE resize module: 0.169.0's resize.js plus the 0.168 harness viewer-size.js
// behaviour (the cs.viewerSize key, a Fit default that never runs past the fold, double-click resets).

const memory = () => { const map = new Map(); return { getItem:k => map.get(k) ?? null, setItem:(k,v) => map.set(k,String(v)), removeItem:k => map.delete(k), map }; };

test("viewer size clamps to limits and available space", () => {
  assert.deepEqual(clampSize({w:10,h:99999}),{w:limits.minW,h:limits.maxH});
  assert.deepEqual(clampSize({w:900,h:500},{w:700}),{w:700,h:500});
  assert.deepEqual(clampSize({w:900,h:500},{w:100}),{w:limits.minW,h:500});
  assert.deepEqual(clampSize({w:NaN,h:undefined}),defaultSize);
  assert(defaultSize.w + 222 + 310 + 24 < 1920 - 240 && defaultSize.h < 1080 - 400, "default fits a 1080p screen with the side panels");
  assert(presets.S.w < presets.M.w && presets.M.w < presets.L.w);
  // Ported from viewer-size.test.mjs: rounding, and the room the viewer has.
  assert.deepEqual(clampSize({w:640.4,h:480.6}),{w:640,h:481});
  assert.deepEqual(clampSize({w:5000,h:900},{w:800}),{w:800,h:900});
});

test("the harness keeps its storage key and the Fit default", () => {
  assert.equal(storageKey,"cs.viewerSize");
  assert.deepEqual(initialSize,{fit:true});
});

test("size persists per browser and ignores bad data", () => {
  const storage = memory();
  assert.deepEqual(loadSize(storage),initialSize,"nothing chosen: Fit");
  saveSize(storage,{w:500.4,h:9999});
  assert.deepEqual(JSON.parse(storage.getItem(storageKey)),{w:500,h:limits.maxH});
  assert.deepEqual(loadSize(storage),{w:500,h:limits.maxH});
  saveSize(storage,{fit:true});
  assert.deepEqual(loadSize(storage),{fit:true});
  storage.setItem(storageKey,"{broken");
  assert.deepEqual(loadSize(storage),initialSize,"a corrupt value falls back to the default");
  saveSize(storage,null);
  assert.equal(storage.getItem(storageKey),null);
  const throwing = { getItem() { throw new Error(); }, setItem() { throw new Error(); } };
  assert.deepEqual(loadSize(throwing),initialSize);
  saveSize(throwing,{w:400,h:400});
});

test("arrow keys move only the handle's own edge", () => {
  const s = {w:600,h:500};
  assert.deepEqual(keyStep(s,"w","ArrowRight",false),{w:616,h:500});
  assert.deepEqual(keyStep(s,"w","ArrowDown",false),null);
  assert.deepEqual(keyStep(s,"h","ArrowUp",true),{w:600,h:436});
  assert.deepEqual(keyStep(s,"wh","ArrowLeft",false),{w:584,h:500});
  assert.deepEqual(keyStep(s,"wh","Home",false),{w:limits.minW,h:limits.minH});
  assert.deepEqual(keyStep(s,"h","End",false),{w:600,h:limits.maxH});
  assert.equal(keyStep(s,"w","a",false),null);
});

// Minimal DOM stand-in: enough for handles, ARIA, pointer drag and the toolbar group.
function fakeDom() {
  class El {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.listeners = {}; this.isConnected = true;
      const props = {}; this.style = { setProperty:(k,v) => props[k] = v, getPropertyValue:k => props[k] ?? "", props }; }
    append(...c) { this.children.push(...c); }
    setAttribute(k,v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    addEventListener(t,f) { (this.listeners[t] ??= []).push(f); }
    removeEventListener(t,f) { this.listeners[t] = (this.listeners[t] ?? []).filter(x => x !== f); }
    fire(t,e={}) { for (const f of [...(this.listeners[t] ?? [])]) f({ preventDefault(){}, button:0, ...e }); if (t === "click") this.onclick?.(); }
    getBoundingClientRect() { return { top:120, bottom:640 }; }
    get clientWidth() { return 1400; }
  }
  globalThis.document = { createElement:tag => new El(tag) };
  const layout = new El("div"), parent = new El("div"), viewport = new El("div");
  viewport.parentElement = parent;
  const win = { innerHeight:1000, getComputedStyle:() => ({ gridTemplateColumns:"222px 600px 554px", columnGap:"12px" }), addEventListener(){} };
  return { El, layout, viewport, win };
}

test("handles resize by pointer and keyboard, with ARIA and persistence", () => {
  const { El, layout, viewport, win } = fakeDom();
  const storage = memory();
  const sizer = viewerResize(layout,viewport,{storage,win});
  const [gw,gh,gwh] = viewport.children;
  assert.deepEqual(viewport.children.map(g => g.dataset.axis),["w","h","wh"]);
  for (const g of viewport.children) {
    assert.equal(g.tabIndex,0);
    assert.equal(g.getAttribute("role"),"separator");
    assert.match(g.getAttribute("aria-label"),/Resize viewer/);
  }
  const fit = {w:1400-222-310-24,h:1000-120-0-16};
  assert.equal(layout.style.props["--cs-view-w"],fit.w+"px","the default fits the window");
  assert.equal(viewport.style.props["--cs-view-h"],fit.h+"px");
  gwh.fire("pointerdown",{clientX:0,clientY:0,pointerId:1});
  gwh.fire("pointermove",{clientX:-100,clientY:40});
  assert.deepEqual(sizer.size,{w:fit.w-100,h:fit.h+40});
  assert.equal(storage.getItem(storageKey),null,"no write while dragging");
  gwh.fire("pointerup");
  assert.deepEqual(JSON.parse(storage.getItem(storageKey)),{w:fit.w-100,h:fit.h+40});
  gw.fire("pointerdown",{clientX:0,clientY:0});
  gw.fire("pointermove",{clientX:5000,clientY:300});
  gw.fire("pointerup");
  assert.equal(sizer.size.w,1400-222-310-24,"width stops where the side panel keeps 310 px");
  assert.equal(sizer.size.h,fit.h+40);
  gh.fire("keydown",{key:"ArrowDown",shiftKey:false});
  assert.equal(gh.getAttribute("aria-valuenow"),String(fit.h+56));
  gh.fire("dblclick");
  assert.equal(storage.getItem(storageKey),null,"double-click a handle resets and forgets the size");
  assert.deepEqual(sizer.size,fit);
  const tools = new El("div");
  const group = sizer.controls(tools);
  const buttons = group.children.filter(c => c.tag === "button");
  assert.deepEqual(buttons.map(b => b.attrs["aria-label"]),["Small viewer","Medium viewer","Large viewer","Fit viewer to the window","Reset viewer size"]);
  buttons[0].fire("click");
  assert.deepEqual(sizer.size,presets.S);
  buttons[3].fire("click");
  assert.deepEqual(loadSize(storage),{fit:true});
  assert.deepEqual(sizer.size,{w:1400-222-310-24,h:1000-120-0-16});
  buttons[4].fire("click");
  assert.equal(storage.getItem(storageKey),null);
  assert.deepEqual(sizer.size,fit,"reset returns to Fit");
  delete globalThis.document;
});

// The strips around the stage appear after the first Fit, and Settings moves the stage down.
function strips({ size, observed=true, scrollTop=0, columns="222px 600px 554px" }={}) {
  const { El, layout, viewport, win } = fakeDom();
  const box = { top:250, below:80 }, section = new El("section"), strip = new El("div"), scroller = new El("div");
  let writes = 0, notify;
  viewport.getBoundingClientRect = () => ({ top:box.top - scrollTop, bottom:box.top - scrollTop + 100 });
  viewport.parentElement.getBoundingClientRect = () => ({ bottom:box.top - scrollTop + 100 + box.below });
  viewport.parentElement.children.push(strip,viewport);
  viewport.parentElement.parentElement = scroller;
  viewport.closest = () => section;
  scroller.scrollTop = scrollTop;
  const { setProperty } = viewport.style;
  viewport.style.setProperty = (k,v) => { writes++; setProperty(k,v); };
  win.innerHeight = 720;
  win.getComputedStyle = el => el === scroller ? { overflowY:"auto" } : { gridTemplateColumns:columns, columnGap:"12px" };
  const seen = [];
  if (observed) win.ResizeObserver = class { constructor(run) { notify = run; } observe(el) { seen.push(el); } };
  const storage = memory();
  if (size) storage.setItem(storageKey,JSON.stringify(size));
  const sizer = viewerResize(layout,viewport,{storage,win});
  return { box, sizer, seen, section, strip, viewport, height:() => sizer.size.h, shown:() => viewport.style.props["--cs-view-h"],
    writes:() => writes, notify:() => notify() };
}

test("in one column Fit leaves the inspector's tabs in sight", () => {
  assert.equal(strips().shown(),"374px");
  assert.equal(strips({columns:"310px 310px"}).shown(),"374px");
  assert.equal(strips({columns:"none"}).shown(),"290px","84 px less: two rows of tabs");
});

test("Fit follows the strips below the stage and everything above it", () => {
  const s = strips();
  assert.deepEqual(s.seen,[s.strip,s.section],"the other strips and the whole section, not the stage itself");
  assert.equal(s.shown(),"374px");
  s.box.below += 60;
  s.notify();
  assert.equal(s.shown(),"314px","a strip appeared below");
  s.box.below -= 60;
  s.box.top += 130;
  s.notify();
  assert.equal(s.shown(),"244px","only the position changed");
  const before = s.writes();
  s.notify();
  assert.equal(s.writes(),before,"the same size writes nothing, so the observer cannot trigger itself");
  delete globalThis.document;
});

test("a scrolled page gives the same Fit height", () => {
  const s = strips({ scrollTop:400 });
  assert.equal(s.shown(),"374px");
  s.box.top += 130;
  s.notify();
  assert.equal(s.shown(),"244px");
  delete globalThis.document;
});

test("a chosen size is kept, and Fit works without ResizeObserver", () => {
  const chosen = strips({ size:{w:500,h:600} }), writes = chosen.writes();
  chosen.box.below += 60;
  chosen.notify();
  assert.equal(chosen.shown(),"600px");
  assert.equal(chosen.writes(),writes);
  assert.equal(strips({ observed:false }).shown(),"374px");
  delete globalThis.document;
});

test("Fit width leaves room for the columns beside the stage", () => {
  const { layout, viewport, win } = fakeDom();
  const width = columns => {
    win.getComputedStyle = () => ({ gridTemplateColumns:columns, columnGap:"12px" });
    return viewerResize(layout,viewport,{storage:memory(),win}).size.w;
  };
  assert.equal(width("222px 600px 554px"),1400-222-310-24,"list, stage, inspector");
  assert.equal(width("1066px 322px"),1400-310-12,"compact: stage, inspector");
  assert.equal(width("1400px"),1400,"one column");
  assert.equal(width("none"),1400,"stacked");
  delete globalThis.document;
});

test("the inspector may be as tall as the window has room below the header", () => {
  const { layout, viewport, win } = fakeDom();
  viewport.parentElement.getBoundingClientRect = () => ({ top:80, bottom:700 });
  viewerResize(layout,viewport,{storage:memory(),win});
  assert.equal(layout.style.props["--cs-room"],1000-80-16+"px");
  delete globalThis.document;
});

test("main view wires the resizer and keeps the renderer in step", () => {
  const main = readFileSync(new URL("../client/main.js",import.meta.url),"utf8");
  const viewer = readFileSync(new URL("../client/viewer.js",import.meta.url),"utf8");
  assert.match(main,/<div class="cs-viewport"><figure><\/figure><\/div>/);
  assert.match(main,/viewerResize\(layout,layout\.querySelector\("\.cs-viewport"\)\)/);
  assert.match(main,/class="cs-viewport">.*\s*<div class="cs-transport"[^]*<div class="cs-budget"/,"the play bar is directly under the stage");
  assert.match(main,/sizer\.controls\(tools\)/);
  assert.match(viewer,/new ResizeObserver\(resize\)/);
  assert.equal(main.includes("viewer-size.js"),false,"one resize module");
  // Harness adaptation (0a086588): the chat settles before three.js and the model download start.
  assert.match(main,/await globalThis\.SS_CHAT_SETTLED;\s*if \(signal\.aborted\) return;\s*runtime = await import\("\.\/viewer\.js"\);/);
  const manifest = JSON.parse(readFileSync(new URL("../plugin.json",import.meta.url),"utf8"));
  assert.ok(manifest.assets.includes("resize.js") && !manifest.assets.includes("viewer-size.js"),"served as a plugin asset");
  assert.ok(manifest.sha256["client/resize.js"] && !manifest.sha256["client/viewer-size.js"],"pinned like the other client files");
  assert.match(viewer,/renderer\.setSize\(w,h,false\);\s*camera\.aspect = w\/h;\s*camera\.updateProjectionMatrix\(\);/);
});
