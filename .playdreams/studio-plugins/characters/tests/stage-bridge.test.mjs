// The page's side of the Game look frame (plan 2026-12-23, 3.4 and Task 5): which modules it sends,
// which messages it believes, and when it gives up on a frame. No browser here:
// harness-patch/extension-smoke.mjs runs the real frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { STUDIO_LIGHT, collectModules, readMessage, stageLink } from "../client/stage-bridge.js";
import { SANDBOX, checkPage, createStage, frameDoc } from "../client/stage-frame.js";

const from=files=>async path=>{
  if (!Object.hasOwn(files,path)) throw Error("HTTP 404");
  return files[path];
};
const THREE_FILES={
  "build/three.module.js":'import { A, B } from \'./three.core.js\';\nexport { A } from \'./three.core.js\';\nexport const R=1;',
  "build/three.core.js":"export const A=1,B=2;\nexport const Space = 'display-p3';",
  "examples/jsm/loaders/GLTFLoader.js":'import {\n\tMesh,\n\tBone\n} from "three";\nimport { m } from "../utils/BufferGeometryUtils.js";\n/**\n * import { X } from "three/addons/loaders/Missing.js";\n */\nexport class GLTFLoader {}',
  "examples/jsm/controls/OrbitControls.js":'import { Controls } from "three";\nexport class OrbitControls {}',
  "examples/jsm/utils/BufferGeometryUtils.js":'import { BufferGeometry } from "three";\nexport const m=1;'
};

test("every module goes in once, each relative import renamed to the file it means",async()=>{
  const {files,effect}=await collectModules('// Copied from "my game".\nimport * as THREE from "three";const words=["import","from"];',from(THREE_FILES));
  assert.deepEqual(Object.keys(files).sort(),Object.keys(THREE_FILES).sort());
  assert.equal(files["build/three.module.js"],
    "import { A, B } from 'stage:build/three.core.js';\nexport { A } from 'stage:build/three.core.js';\nexport const R=1;");
  assert.match(files["examples/jsm/loaders/GLTFLoader.js"],/from "stage:examples\/jsm\/utils\/BufferGeometryUtils\.js"/);
  assert.match(files["examples/jsm/loaders/GLTFLoader.js"],/from "stage:build\/three\.module\.js"/);
  assert.match(effect,/^import \* as THREE from "stage:build\/three\.module\.js";const words=\["import","from"\];$/m);
  assert.equal(effect.split("\n").length,2,"line numbers stay the game's");
  const old='/* import a from "./old.js" */ const b="/*"; // from "./b.js"\nimport "three"; const c="*/";';
  assert.equal((await collectModules(old,from(THREE_FILES))).effect,old.replace('"three"','"stage:build/three.module.js"'));
  for (const text of Object.values(files)) assert.doesNotMatch(text,/^(import|export)[^;]*from\s*["']\.\.?\//m);
});

test("an import the frame cannot satisfy fails with its name",async()=>{
  const run=(effect,over={})=>collectModules(effect,from({...THREE_FILES,...over}));
  await assert.rejects(run('import x from "lodash";'),/"lodash"/);
  await assert.rejects(run('import x from "./util.js";'),/"\.\/util\.js"/);
  await assert.rejects(run('import x from "three/addons/../../secret.js";'),/secret\.js/);
  await assert.rejects(run('import x from "three/addons/loaders/Nope.js";'),/examples\/jsm\/loaders\/Nope\.js/);
  await assert.rejects(run("",{"build/three.core.js":'import x from "node-only";'}),/"node-only"/);
  await assert.rejects(run("",{"build/three.core.js":'const x=1; import y from "./late.js";'}),/three\.core\.js/);
  await assert.rejects(run("",{"build/three.core.js":'const x=()=>import("./late.js");'}),/three\.core\.js/);
  await assert.rejects(run("",{"build/three.core.js":'import x from "../../../etc.js";'}),/etc\.js/);
});

test("only the seven plain messages are read, with their values checked",()=>{
  const read=m=>readMessage({pd:"stage",...m});
  assert.deepEqual(read({op:"hello",extra:1}),{op:"hello"});
  assert.deepEqual(read({op:"ready"}),{op:"ready"});
  assert.deepEqual(read({op:"drawn"}),{op:"drawn"});
  assert.deepEqual(read({op:"pong",n:3}),{op:"pong",n:3});
  assert.equal(read({op:"pong",n:"3"}),null);
  const view={eye:[1,2,3],target:[0,0,0]};
  assert.deepEqual(read({op:"view",...view}),{op:"view",...view});
  for (const bad of [{eye:[1,2]},{eye:[1,2,NaN]},{eye:[1,2,Infinity]},{eye:[1,2,1e9]},{eye:["1",2,3]},
    {eye:{0:1,1:2,2:3,length:3}},{eye:[0,0,0]},{target:null}])
    assert.equal(read({op:"view",...view,...bad}),null,JSON.stringify(bad));
  const rows=Array.from({length:40},(_,i)=>({ok:i,text:"<b>\u202e"+"x".repeat(500),href:"https://x"}));
  const check=read({op:"check",rows});
  assert.equal(check.rows.length,16);
  assert.deepEqual(Object.keys(check.rows[0]),["ok","text"]);
  assert.deepEqual([check.rows[0].ok,check.rows[1].ok],[false,false],"only true passes");
  assert(check.rows[0].text.length<=200 && !check.rows[0].text.includes("\u202e"));
  assert.equal(read({op:"check",rows:"x"}),null);
  assert.equal(read({op:"fail",error:"a\nb\u0000c"}).error,"a b c");
  assert.equal(read({op:"fail",error:{}}).error,"The effect failed.");
  for (const op of ["save","approve","set","init","ping","fetch","__proto__","constructor",undefined,{}])
    assert.equal(read({op}),null,String(op));
  for (const data of [null,"hello",7,[],{op:"hello"},{pd:"ext",op:"hello"}]) assert.equal(readMessage(data),null);
  assert.equal(readMessage({pd:"stage",get op(){ throw Error("trap"); }}),null);
});

function link() {
  const sent=[], heard=[], win={}, clock={now:0};
  const on=Object.fromEntries(["ready","drawn","view","check","fail"].map(k=>[k,m=>heard.push([k,m])]));
  const l=stageLink({source:()=>win,send:m=>sent.push(m),init:()=>({op:"init",glb:1}),on,now:()=>clock.now});
  return {l,sent,heard,win,clock,
    say:(data,source=win,origin="null")=>l.receive({source,origin,data:{pd:"stage",...data}}),
    wait(ms,answer) {
      for (let t=0;t<ms;t+=250) {
        clock.now+=250;
        l.beat();
        const last=sent.at(-1);
        if (answer && last?.op==="ping") l.receive({source:win,origin:"null",data:{pd:"stage",op:"pong",n:last.n}});
      }
    }};
}

test("the model is sent once, and only to the frame itself",()=>{
  const s=link();
  s.say({op:"hello"},{});
  s.say({op:"hello"},s.win,"http://127.0.0.1:1");
  assert.deepEqual(s.sent,[]);
  s.say({op:"hello"});
  s.say({op:"hello"});
  assert.deepEqual(s.sent,[{op:"init",glb:1}]);
  s.say({op:"ready"},{});
  assert.deepEqual(s.heard,[]);
  s.say({op:"ready"});
  assert.deepEqual(s.heard,[["ready",{op:"ready"}]]);
});

test("no message reaches a write: only the five callbacks run, and nothing else is ever sent",()=>{
  const s=link();
  s.say({op:"hello"});
  for (const op of ["ready","drawn","save","approve","publish","POST","extension-values","set","init","fetch"])
    s.say({op,values:{wetness:1},route:"/api/approve/x",url:"/api/approve/x"});
  assert.deepEqual(s.heard.map(([k])=>k),["ready","drawn"]);
  assert.deepEqual(s.sent.map(m=>m.op),["init"]);
  for (const file of ["stage-bridge.js","stage-frame.js"]) {
    const code=readFileSync(new URL("../client/"+file,import.meta.url),"utf8");
    assert.doesNotMatch(code,/\bfetch\s*\(|XMLHttpRequest|apiFetch|sendBeacon|WebSocket|localStorage|sessionStorage/,file);
  }
});

test("a frame that stops answering is dropped after 2.5 s, and said so once",()=>{
  const s=link();
  s.say({op:"hello"});
  s.wait(10000,true);
  assert.deepEqual(s.heard,[]);
  s.wait(2250,false);
  assert.deepEqual(s.heard,[]);
  s.wait(1000,false);
  assert.deepEqual(s.heard.map(([k])=>k),["fail"]);
  assert.match(s.heard[0][1].error,/stopped answering/);
  s.say({op:"ready"});
  s.wait(5000,false);
  assert.equal(s.heard.length,1,"nothing is heard after the end");
});

test("chatter is not an answer: only a pong to the last ping keeps a frame alive",()=>{
  const s=link();
  s.say({op:"hello"});
  for (let i=0;i<14;i++) { s.wait(250,false); s.say({op:"drawn"}); s.say({op:"pong",n:1e6}); }
  assert.equal(s.heard.at(-1)[0],"fail");
});

test("a frame that never starts is dropped, and a page that was asleep does not blame the frame",()=>{
  const slow=link();
  slow.wait(9750,false);
  assert.deepEqual(slow.heard,[]);
  slow.wait(500,false);
  assert.match(slow.heard[0][1].error,/did not start/);
  const asleep=link();
  asleep.say({op:"hello"});
  asleep.wait(1000,true);
  asleep.clock.now+=60000;
  asleep.l.beat();
  assert.deepEqual(asleep.heard,[]);
  asleep.wait(2250,false);
  assert.deepEqual(asleep.heard,[]);
  asleep.wait(1000,false);
  assert.equal(asleep.heard.length,1);
});

test("a frame that navigates away is dropped",()=>{
  const s=link();
  s.l.loaded();
  s.say({op:"hello"});
  s.l.loaded();
  assert.match(s.heard[0][1].error,/left its page/);
});

test("the frame document is fixed, locked down and holds no session data",async ()=>{
  assert.equal(SANDBOX,"allow-scripts");
  const doc=await frameDoc();
  assert.equal(doc,await frameDoc());
  assert.equal(doc.split("</script>").length,2);
  const [policy,...more]=[...doc.matchAll(/http-equiv="Content-Security-Policy" content="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(more,[]);
  const code=/<script>([\s\S]*)<\/script>/.exec(doc)[1];
  assert(!code.includes("\r"),"the browser hashes LF text");
  const rules=Object.fromEntries(policy.split("; ").map(r=>[r.split(" ")[0],r.split(" ").slice(1).join(" ")]));
  assert.equal(rules["default-src"],"'none'");
  // Its own script and blobs. Never 'unsafe-inline' or 'strict-dynamic': see stage-frame.js.
  assert.equal(rules["script-src"],`'sha256-${createHash("sha256").update(code).digest("base64")}' blob:`);
  assert.equal(rules["connect-src"],"blob:");
  assert.equal(rules["img-src"],"blob: data:");
  for (const key of ["worker-src","base-uri","form-action"]) assert.equal(rules[key],"'none'",key);
  assert(doc.indexOf("Content-Security-Policy")<doc.indexOf("<script"));
  assert.doesNotMatch(doc,/token|pageKey|ssPage|http:|https:/i);
});

test("no effect starts on a page that was opened before the project had an extension",()=>{
  for (const frames of [undefined,"sketchfab"]) assert.throws(()=>checkPage({dataset:{frames}}),/Reload this page/);
  checkPage({dataset:{frames:"none"}});
  assert.match(String(createStage),/^function createStage\([^\n]*\n\s*checkPage\(\);/,"before anything else");
});

test("the frame turns the light to the model's front, as the stage does",()=>{
  const read=file=>readFileSync(new URL("../client/"+file,import.meta.url),"utf8");
  const turn=file=>/applyAxisAngle\(new THREE\.Vector3\(0,1,0\),(Math\.PI[^)]*)\)/.exec(read(file))[1];
  assert.equal(turn("viewer.js"),"Math.PI-front");
  assert.equal(turn("stage-frame.js"),"Math.PI-light.front");
  assert.match(read("stage-frame.js"),/light:\{\.\.\.STUDIO_LIGHT,front\}/);
  assert.match(read("look-stage.js"),/front:opened\.front/);
});

test("the frame is lit like the stage's studio preset",()=>{
  const viewer=readFileSync(new URL("../client/viewer.js",import.meta.url),"utf8");
  const preset=/studio: \{ sky: (\w+), ground: (\w+), hemi: ([\d.]+), sun: (\w+), sunI: ([\d.]+), dir: \[([^\]]+)\], bg: (\w+), exp: ([\d.]+)/.exec(viewer);
  const [sky,ground,hemi,sun,sunI,,bg,exp]=preset.slice(1).map(Number);
  assert.deepEqual(STUDIO_LIGHT,{sky,ground,hemi,sun,sunI,dir:preset[6].split(",").map(Number),bg,exp});
});
