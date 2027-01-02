// The Gallery's 3D viewer core (plan 2026-12-09 §4.3-§4.7): job lifecycle (identity, cancel, the
// resource policy, preflight), framing, OrbitControls (mouse and touch), the texture/wireframe
// swap, animation, capture, and full teardown. three.js arrives as an argument (model-runtime.js
// imports it once fetched), so the pure helpers here import nothing and run under node:test.
//
//   preflight / urlPolicy / rewriteOf / measure / LIMITS   re-exported from model-viewer-policy.js
//   createViewer({ three, addons, host, decoderBase, onState }) -> viewer
//     viewer.load({ url, meta }) -> Promise<{ ok } | { stale }>   (throws { code, message })
//     viewer.setTextures(on) / setWireframe(on) / frame() / play(name | null) / clips()
//     viewer.state() / renderNow() / cancel() / dispose()
import { createMaterialSwap } from "./model-materials.js";
import { measure, preflight, rewriteOf, urlPolicy } from "./model-viewer-policy.js";

export { LIMITS, measure, preflight, rewriteOf, urlPolicy } from "./model-viewer-policy.js";

const fbxScene = (group) => ({ scene: group, animations: group?.animations ?? [] });

function disposeTree(root) {
  root?.traverse?.((o) => {
    o.geometry?.dispose?.();
    for (const m of [o.material].flat()) {
      if (!m) continue;
      for (const v of Object.values(m)) {
        if (!v?.isTexture) continue;
        v.source?.data?.close?.(); // an ImageBitmap
        v.dispose();
      }
      m.dispose?.();
    }
    o.skeleton?.dispose?.();
  });
}

export function createViewer({ three: T, addons: A, host, decoderBase, onState = () => {} }) {
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.NeutralToneMapping;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  host.appendChild(canvas);
  const scene = new T.Scene();
  const bg = getComputedStyle(host).backgroundColor;
  scene.background = new T.Color(bg && bg !== "rgba(0, 0, 0, 0)" ? bg : "#2a2a2a");
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new A.RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  const camera = new T.PerspectiveCamera(45, 1, 0.01, 1000);
  const controls = new A.OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.screenSpacePanning = true;
  const clock = new T.Clock();
  const view = { textures: true, wireframe: false }; // session state, kept across models
  let current = null;
  let seq = 0;
  let raf = 0;
  let disposed = false;

  const size = () => {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const resize = new ResizeObserver(size);
  resize.observe(host);
  size();

  const tick = () => {
    raf = requestAnimationFrame(tick);
    if (document.hidden) return;
    controls.update();
    current?.mixer?.update(clock.getDelta());
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(tick);

  function teardown(job) {
    if (!job) return;
    job.abort.abort();
    job.draco?.dispose();
    job.ktx2?.dispose();
    if (job.mixer) {
      job.mixer.stopAllAction();
      if (job.root) job.mixer.uncacheRoot(job.root);
    }
    job.swap?.dispose();
    if (job.root) {
      scene.remove(job.root);
      disposeTree(job.root);
    }
    job.root = null;
  }

  const cancel = () => {
    teardown(current);
    current = null;
  };

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    cancel();
    onState({ state: "context-lost" });
  });

  function frame() {
    const root = current?.root;
    if (!root) return;
    const box = new T.Box3().setFromObject(root);
    if (box.isEmpty()) return;
    const c = box.getCenter(new T.Vector3());
    const s = box.getSize(new T.Vector3());
    const max = Math.max(s.x, s.y, s.z, 1e-6);
    const dist = (max / (2 * Math.tan((camera.fov * Math.PI) / 360))) * 1.4;
    camera.near = Math.max(dist / 1000, 1e-4);
    camera.far = dist * 100;
    camera.position.copy(c).add(new T.Vector3(1, 0.7, 1).normalize().multiplyScalar(dist));
    camera.updateProjectionMatrix();
    controls.target.copy(c);
    controls.update();
  }

  async function load(args) {
    cancel();
    const job = { id: ++seq, abort: new AbortController() };
    current = job;
    const live = () => job === current && !disposed;
    try {
      return await run(job, live, args);
    } catch (e) {
      if (!live()) return { stale: true }; // superseded or closed: its abort is not an error
      if (job.policy?.refused.length || job.decoderPolicy?.refused.length) e = outside(); // what broke it
      if (job === current) current = null;
      throw e;
    }
  }

  const outside = () =>
    Object.assign(new Error("This model asks for an outside resource, so it was not shown."), { code: "OUTSIDE" });

  async function run(job, live, { url, meta, sidecars }) {
    const res = await fetch(url, { signal: job.abort.signal, credentials: "omit" });
    if (!res.ok) throw Object.assign(new Error("the model could not be read"), { code: "FETCH" });
    const buf = await res.arrayBuffer();
    if (!live()) return { stale: true };
    const manager = new T.LoadingManager();
    const rewrite = rewriteOf(sidecars);
    const policy = urlPolicy(new Set([url]), { rewrite });
    job.policy = policy;
    manager.setURLModifier(policy.modify);
    const loader = new A.GLTFLoader(manager);
    loader.setMeshoptDecoder(A.MeshoptDecoder);
    const decoders = meta?.extensions?.decoders ?? [];
    // Decoders fetch their pinned runtime files AND the model's KTX2 textures: their manager allows
    // the model policy plus the decoderBase prefix, nothing else.
    const decoderPolicy = urlPolicy(new Set([url]), { prefixes: [decoderBase], rewrite });
    job.decoderPolicy = decoderPolicy;
    const decoderManager = new T.LoadingManager();
    decoderManager.setURLModifier(decoderPolicy.modify);
    if (decoders.includes("draco") && A.DRACOLoader) {
      job.draco = new A.DRACOLoader(decoderManager).setDecoderPath(`${decoderBase}draco/gltf/`);
      loader.setDRACOLoader(job.draco);
    }
    if (decoders.includes("ktx2") && A.KTX2Loader) {
      job.ktx2 = new A.KTX2Loader(decoderManager).setTranscoderPath(`${decoderBase}basis/`).detectSupport(renderer);
      loader.setKTX2Loader(job.ktx2);
    }
    const fbx = meta?.format === "fbx";
    // FBX (view-only): its texture paths are refused like any outside URL, but they only cost the
    // textures (counted and reported), never the whole view.
    const gltf = fbx
      ? fbxScene(new A.FBXLoader(manager).parse(buf, ""))
      : await new Promise((ok, bad) => loader.parse(buf, "", ok, bad));
    const root = gltf.scene ?? gltf.scenes?.[0];
    if (!live()) {
      disposeTree(root);
      return { stale: true };
    }
    if (!fbx && (policy.refused.length || decoderPolicy.refused.length)) {
      disposeTree(root);
      throw outside();
    }
    root.traverse((o) => {
      if (o.isSkinnedMesh) o.frustumCulled = false;
    });
    scene.add(root);
    job.root = root;
    job.clips = gltf.animations ?? [];
    job.mixer = job.clips.length ? new T.AnimationMixer(root) : null;
    job.swap = createMaterialSwap(root, (side) => new T.MeshStandardMaterial({ color: 0xb8b8b8, roughness: 0.9, metalness: 0, side }));
    job.swap.setTextures(view.textures);
    job.swap.setWireframe(view.wireframe);
    frame();
    const extra = fbx ? { measured: measure(root), missingTextures: policy.refused.length } : {};
    onState({ state: "ready", clips: job.clips.map((c) => c.name || "untitled"), ...extra });
    return { ok: true };
  }

  function play(name) {
    const job = current;
    if (!job?.mixer) return null;
    job.mixer.stopAllAction();
    if (name === null || name === false) return null;
    const clip = typeof name === "string" ? job.clips.find((c) => c.name === name) : job.clips[0];
    if (!clip) return null;
    job.mixer.clipAction(clip).play();
    return clip.name || "untitled";
  }

  return {
    load,
    frame,
    play,
    cancel,
    canvas,
    clips: () => (current?.clips ?? []).map((c) => c.name || "untitled"),
    setTextures: (on) => (view.textures = current?.swap ? current.swap.setTextures(on) : on !== false),
    setWireframe: (on) => (view.wireframe = current?.swap ? current.swap.setWireframe(on) : on === true),
    state: () => ({ ...view, loaded: Boolean(current?.root) }),
    renderNow: () => renderer.render(scene, camera), // capture draws the canvas in this same task
    dispose() {
      disposed = true;
      cancel();
      cancelAnimationFrame(raf);
      resize.disconnect();
      controls.dispose();
      scene.environment?.dispose();
      room.dispose?.();
      pmrem.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}
