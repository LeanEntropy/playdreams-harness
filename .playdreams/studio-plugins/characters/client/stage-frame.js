// The Game look frame (plan 2026-12-23, 3.4): a game's own three.js effect on the character, in a
// frame with its own origin. It gets the three.js files, the model, the effect and the values by
// message and can load nothing else, so it never holds the session key and cannot call the studio.
//   createStage({ host, effect, glb, front, values, pose, view, load, on }) -> { frame, set, pose, view, stop }
//     effect: the source from GET extension-module    load(path): one viewer three.js file as text
//     pose: { clip, seconds }, the clip by its place in the model, -1 for the rest pose
//     view: { eye, target }    front: the model's own, from views.js    on: ready, drawn, view, check, fail
// After fail the frame is already gone: show the reason and go back to the studio view.
// `dispose()` of an effect is for the game. Here the whole frame is removed instead.
import { BEAT, STUDIO_LIGHT, collectModules, stageLink } from "./stage-bridge.js";

export const SANDBOX = "allow-scripts";
// Everything the frame may do. `script` is the digest of its one inline script. 'unsafe-inline' in
// its place would let an effect run a script in a frame inside this one, where what frameMain takes
// away is back. 'strict-dynamic' would open WebKit to any address (extension-smoke.mjs, 2026-12-23).
// No rule covers <link rel="preconnect">: in Chrome an effect can still open an empty connection to a
// server it names. No page data goes with it, but the name itself can carry a little.
const policy = script => ["default-src 'none'",`script-src 'sha256-${script}' blob:`,"style-src 'unsafe-inline'",
  "img-src blob: data:","connect-src blob:","worker-src 'none'","base-uri 'none'","form-action 'none'"].join("; ");

// Runs inside the frame: frameDoc() sends its text, so it may use nothing from this file.
function frameMain() {
  const say = (op,rest) => parent.postMessage({pd:"stage",op,...rest},"*");
  const fail = err => say("fail",{error:String(err?.message ?? err)});
  const wanted = {};
  let redraw;
  // Two ways out that the policy does not cover, taken away before the effect is loaded: WebRTC in
  // every browser, and a keepalive fetch in Firefox. The model's own pictures are blob: addresses.
  for (const name of ["RTCPeerConnection","webkitRTCPeerConnection","RTCDataChannel","RTCIceTransport","WebTransport"])
    Reflect.deleteProperty(globalThis,name);
  const load = fetch;
  globalThis.fetch = async input=>{
    const url = String(input?.url ?? input);
    if (!url.startsWith("blob:")) throw new TypeError("The preview cannot reach the network.");
    return load(url);
  };
  addEventListener("error",event=>fail(event.error ?? event.message));
  addEventListener("unhandledrejection",event=>fail(event.reason));
  addEventListener("message",event=>{
    const m = event.data;
    if (event.source!==parent || m?.pd!=="stage") return;
    if (m.op==="ping") say("pong",{n:m.n});
    else if (m.op==="init") build(m).catch(fail);
    else if (["values","pose","view"].includes(m.op)) {
      wanted[m.op] = m[m.op];
      redraw?.(m.op);
    }
  });

  async function build({files,effect,glb,light,...first}) {
    for (const [key,value] of Object.entries(first)) wanted[key] ??= value;
    const blob = text => URL.createObjectURL(new Blob([text],{type:"text/javascript"}));
    // One address per file, so every importer shares one three.js. A file's own imports come first.
    const urls = {};
    const linked = text => text.replace(/(["'])stage:([\w./-]+)\1/g,(whole,quote,path)=>quote+urlOf(path)+quote);
    const urlOf = path => urls[path] ??= blob(linked(files[path]));
    const THREE = await import(urlOf("build/three.module.js"));
    const {GLTFLoader} = await import(urlOf("examples/jsm/loaders/GLTFLoader.js"));
    const {OrbitControls} = await import(urlOf("examples/jsm/controls/OrbitControls.js"));

    const renderer = new THREE.WebGLRenderer({antialias:true});
    const canvas = renderer.domElement;
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = light.exp;
    renderer.debug.onShaderError = (gl,program,vertex,fragment)=>fail("The effect's shader did not compile: "+
      (gl.getShaderInfoLog(vertex) || gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program)));
    canvas.addEventListener("webglcontextlost",()=>fail("The graphics card dropped the preview."));
    document.body.append(canvas);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32,1,.01,100);
    scene.background = new THREE.Color(light.bg);
    const sun = new THREE.DirectionalLight(light.sun,light.sunI);
    // As the stage does: the light turns to the side this model looks to.
    sun.position.fromArray(light.dir).applyAxisAngle(new THREE.Vector3(0,1,0),Math.PI-light.front);
    scene.add(new THREE.HemisphereLight(light.sky,light.ground,light.hemi),sun);

    const gltf = await new GLTFLoader().parseAsync(glb,""), root = gltf.scene;
    scene.add(root);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root,true), extent = box.getSize(new THREE.Vector3());
    const size = extent.length(), controls = new OrbitControls(camera,canvas);
    box.getCenter(controls.target);
    camera.position.copy(controls.target);
    if (extent.z>extent.y) camera.position.addScaledVector(new THREE.Vector3(.82,.22,.53).normalize(),size*2.05);
    else camera.position.z -= Math.max(extent.y,extent.x)*2.15+extent.z/2;
    controls.update();

    const mixer = new THREE.AnimationMixer(root);
    let action, seconds = 0, queued = false, checked = false;
    const {mount} = await import(blob(linked(effect)));
    const look = await mount({root,scene,camera,size,values:{...wanted.values}});
    function apply(what) {
      if (what==="values") look.set({...wanted.values});
      if (what==="pose") {
        const clip = gltf.animations[wanted.pose.clip];
        if (action?.getClip()!==clip) {
          action?.stop();
          action = clip && mixer.clipAction(clip).play();
        }
        seconds = wanted.pose.seconds;
        if (action) action.time = seconds;
        mixer.update(0);
      }
      if (what==="view") {
        controls.removeEventListener("change",moved);
        camera.position.fromArray(wanted.view.eye);
        controls.target.fromArray(wanted.view.target);
        controls.update();
        controls.addEventListener("change",moved);
      }
    }
    function draw() {
      queued = false;
      // A hidden tab is 0 wide. The resize that shows it draws.
      if (!innerWidth || !innerHeight) return;
      look.tick(seconds);
      renderer.render(scene,camera);
      say("drawn");
      if (checked) return;
      checked = true;
      const rows = look.check?.();
      if (rows) say("check",{rows:rows.map(({ok,text})=>({ok,text}))});
    }
    function queue() {
      if (!queued) requestAnimationFrame(draw);
      queued = true;
    }
    function moved() {
      say("view",{eye:camera.position.toArray(),target:controls.target.toArray()});
      queue();
    }
    controls.addEventListener("change",moved);
    redraw = what=>{ apply(what); queue(); };
    for (const what of ["pose","view","values"]) if (wanted[what]) apply(what);
    new ResizeObserver(()=>{
      if (!innerWidth || !innerHeight) return;
      renderer.setSize(innerWidth,innerHeight);
      camera.aspect = innerWidth/innerHeight;
      camera.updateProjectionMatrix();
      queue();
    }).observe(document.documentElement);
    say("ready");
  }
  say("hello");
}

/** The frame's whole page: the same text for every effect, and nothing about this session in it. */
export async function frameDoc() {
  // The browser hashes the script after it has turned CRLF into LF.
  const code = `(${frameMain})()`.replaceAll("\r\n","\n");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code)));
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy(btoa(String.fromCharCode(...bytes)))}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<style>html,body{margin:0;height:100%;overflow:hidden}canvas{display:block;touch-action:none}</style></head>
<body><script>${code}</script></body></html>`;
}

/** An effect may run only on a page that lets no frame leave (data-frames, sprite-studio-shell.mjs). */
export function checkPage(page=document.documentElement) {
  if (page.dataset.frames!=="none") throw Error("Reload this page first. It was opened before the project had a studio extension.");
}

export function createStage({host,effect,glb,front=0,values,pose,view,load,on}) {
  checkPage();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox",SANDBOX);
  frame.title = "Game look preview";
  let modules, timer, stopped = false;
  const send = message => frame.contentWindow?.postMessage({pd:"stage",...message},"*");
  const link = stageLink({source:()=>frame.contentWindow,send,
    init:()=>({op:"init",...modules,glb,values,pose,view,light:{...STUDIO_LIGHT,front}}),
    on:{...on,fail(message){ stop(); on.fail?.(message); }}});
  const receive = event => link.receive(event);
  function stop() {
    stopped = true;
    link.end();
    clearInterval(timer);
    removeEventListener("message",receive);
    frame.remove();
  }
  Promise.all([collectModules(effect,load),frameDoc()]).then(([found,doc])=>{
    if (stopped) return;
    modules = found;
    frame.srcdoc = doc;
    addEventListener("message",receive);
    frame.addEventListener("load",()=>link.loaded());
    timer = setInterval(()=>link.beat(),BEAT);
    host.append(frame);
  }).catch(err=>{
    if (stopped) return;
    stop();
    on.fail?.({op:"fail",error:err.message});
  });
  // What changes before the frame is ready still goes out with its init message.
  const change = (op,value) => {
    if (op==="values") values = value;
    else if (op==="pose") pose = value;
    else view = value;
    if (!stopped) send({op,[op]:value});
  };
  return {frame,stop,
    set:next=>change("values",next),
    pose:(clip,seconds)=>change("pose",{clip,seconds}),
    view:(eye,target)=>change("view",{eye,target})};
}
