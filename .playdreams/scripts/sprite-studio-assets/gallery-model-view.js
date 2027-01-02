// The Gallery drawer's 3D viewer (plan 2026-12-09 §4, §6.2): mounts into the drawer's .g-mview
// host, follows the selected version, and walks the states in order: the version's facts
// (polled while the parse job runs), the preflight budget, WebGL, the runtime download, the
// stream ticket, then one viewer job. A newer open cancels the older one; closing the drawer
// tears everything down. One live viewer (one WebGL context) per page.
//
//   wireModels(drawer, versionsViewer, { win })
//   liveModel() -> { viewer, el, pathId, sha } | null   (keys, studio_set_view, capture)
import { createViewer, preflight } from "./model-viewer-core.js";
import { ensureRuntime, groupsFor, runtimeText } from "./model-runtime.js";
import { wireModelKeys } from "./model-keys.js";
import { captureThumb, showOnTile, uploadThumb } from "./model-thumb-upload.js";
import { apiFetch } from "./ss-common.js";
import { addCaptureHook } from "./studio-capture.js";
import { uiEvent } from "./studio-reducer.js";
import { studio } from "./studio-ui.js";

const enc = encodeURIComponent;
const META_POLL_MS = 500;
const META_POLLS = 120;
const DECODERS = new URL("./viewer/three/examples/jsm/libs/", import.meta.url).href;
let live = null; // { viewer, el, pathId, sha }
let seq = 0;
let unhook = null;
const thumbed = new Set(); // versions this page has already offered a first thumbnail for

export const liveModel = () => (live?.el?.isConnected ? live : null);
let opening = 0; // drawer opens in flight: the thumbnail queue waits for them
export const modelBusy = () => opening > 0;

function say(el, text, { bad = false, retry = false } = {}) {
  const msg = el.querySelector(".g-mmsg");
  if (!msg) return;
  msg.textContent = text;
  msg.classList.toggle("bad", bad);
  msg.hidden = !text;
  if (retry) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn ghost";
    b.dataset.local = "model-retry";
    b.textContent = "Retry";
    b.addEventListener("click", () => show(el));
    msg.append(b);
  }
}

function webgl() {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

function drop() {
  live?.viewer.dispose();
  live = null;
  unhook?.();
  unhook = null;
}

async function factsOf(pathId, sha, still) {
  for (let i = 0; i < META_POLLS && still(); i++) {
    const r = await apiFetch(`gallery/model-meta/${enc(pathId)}/${enc(sha)}`);
    if (r.model?.status !== "pending") return r.model;
    await new Promise((ok) => setTimeout(ok, META_POLL_MS));
  }
  return null;
}

async function show(el) {
  const token = ++seq;
  const { modelPath: pathId, modelSha: sha } = el.dataset;
  const still = () => token === seq && el.isConnected;
  if (live && live.el !== el) drop();
  live?.viewer.cancel();
  if (!pathId || !sha) return say(el, "On a branch only: check it out to view it in 3D.");
  say(el, "Reading the model…");
  opening++;
  try {
    const meta = await factsOf(pathId, sha, still);
    if (!still()) return;
    const pf = preflight(meta, "manual");
    if (!pf.ok) return say(el, pf.text, { bad: pf.code !== "pending" });
    if (!webgl()) return say(el, "3D preview needs WebGL.", { bad: true });
    const rt = await ensureRuntime(groupsFor(meta), { onStatus: (s) => still() && say(el, runtimeText(s)) });
    if (!still()) return;
    if (!rt.ok) return say(el, runtimeText(rt), { bad: true, retry: rt.state !== "aborted" });
    const ticket = await apiFetch(`gallery/stream-ticket/${enc(pathId)}/${enc(sha)}`);
    if (!still()) return;
    if (!live) {
      const stage = el.querySelector(".g-mstage");
      const viewer = createViewer({
        three: rt.three,
        addons: rt.addons,
        host: stage,
        decoderBase: DECODERS,
        onState: (s) => {
          if (s.state === "context-lost") say(el, "The 3D preview stopped (graphics context lost).", { bad: true, retry: true });
          if (s.measured) el.dataset.measured = JSON.stringify(s.measured);
          if (s.missingTextures != null) el.dataset.missing = String(s.missingTextures);
          el.dispatchEvent(new CustomEvent("pd-model-state", { detail: s, bubbles: true }));
        },
      });
      live = { viewer, el, pathId, sha };
      unhook = addCaptureHook(() => liveModel()?.viewer.renderNow());
    }
    Object.assign(live, { pathId, sha });
    say(el, "Loading…");
    el.dataset.modelDeps = ticket.depsDigest ?? "";
    const r = await live.viewer.load({ url: ticket.url, meta, sidecars: ticket.sidecars });
    if (r.stale || !still()) return;
    say(el, fbxNote(meta, el));
    applyView(studio.get().view, {}, true);
    if (!el.dataset.modelThumb && !thumbed.has(sha)) {
      thumbed.add(sha);
      setThumb(el, "create").catch(() => thumbed.delete(sha)); // best effort: the next open retries
    }
  } catch (e) {
    if (still()) say(el, e?.message ?? "The model could not be shown.", { bad: true, retry: true });
  } finally {
    opening--;
  }
}

/** Post the current view as this version's thumbnail; the open card updates when it is the tile's. */
async function setThumb(el, mode) {
  const m = liveModel();
  if (!m || m.el !== el) return;
  const { modelPath: pathId, modelSha: sha, modelRev: rev, modelTileSha, modelDeps: deps } = el.dataset;
  const blob = await captureThumb(m.viewer);
  const r = await uploadThumb({ pathId, sha, rev, deps, mode, blob });
  el.dataset.modelThumb = r.thumb;
  if (!r.adopted && sha === modelTileSha) showOnTile(studio.get().selection[0], blob);
  if (mode === "replace") say(el, r.adopted ? "" : "Thumbnail set from this view.");
}

/** FBX is view-only: its measured counts, and how many textures it named that were not loaded. */
function fbxNote(meta, el) {
  if (meta?.format !== "fbx") return "";
  const m = JSON.parse(el.dataset.measured ?? "{}");
  const counts = m.triangles != null ? `${m.triangles.toLocaleString()} triangles (measured). ` : "";
  const n = Number(el.dataset.missing) || 0;
  const missing = n ? `${n} texture${n === 1 ? "" : "s"} it names ${n === 1 ? "was" : "were"} not loaded (outside files are never fetched).` : "";
  return `View only. ${counts}${missing}`.trim();
}

let playing = false;
/** The store's 3D view -> the live viewer and its toolbar; `force` applies everything (a new load). */
function applyView(v, was, force = false) {
  const m = liveModel();
  if (!m) return;
  if (force || v.textures !== was.textures) m.viewer.setTextures(v.textures !== false);
  if (force || v.wireframe !== was.wireframe) m.viewer.setWireframe(v.wireframe === true);
  if (!force && v.frameSeq !== was.frameSeq) m.viewer.frame();
  if (!force && v.animation?.seq !== was.animation?.seq) {
    const name = v.animation?.name;
    playing = Boolean(m.viewer.play(name === "first" ? true : name || null));
  }
  if (!force && v.thumbSeq !== was.thumbSeq)
    setThumb(m.el, "replace").catch((e) => say(m.el, e?.message ?? "The thumbnail could not be saved.", { bad: true }));
  if (force) playing = false;
  const bar = m.el.parentElement?.querySelector(".g-mbar");
  if (!bar) return;
  bar.hidden = false;
  const press = (k, on) => bar.querySelector(`[data-mview="${k}"]`)?.setAttribute("aria-pressed", String(on));
  press("textures", v.textures !== false);
  press("wireframe", v.wireframe === true);
  press("play", playing);
  const play = bar.querySelector('[data-mview="play"]');
  if (play) play.hidden = m.viewer.clips().length === 0;
}

let hover = false;
const active = () => {
  const m = liveModel();
  return Boolean(m && (hover || m.el.contains(document.activeElement)));
};

/** Mount every host the drawer paints; a version pick re-points the mounted host. */
export function wireModels(drawer, versions, { win = globalThis } = {}) {
  const seen = new WeakSet();
  const scan = () => {
    if (live && !live.el.isConnected) drop();
    for (const el of drawer.querySelectorAll(".g-mview")) {
      if (seen.has(el)) continue;
      seen.add(el);
      el.dataset.modelTileSha = el.dataset.modelSha ?? "";
      show(el);
    }
  };
  new win.MutationObserver(scan).observe(drawer, { childList: true, subtree: true });
  scan();
  drawer.addEventListener("click", (e) => {
    const ver = e.target.closest?.("[data-version]");
    const el = ver && drawer.querySelector(".g-mview");
    const st = el ? versions.state() : null;
    if (!st || el.dataset.modelPath !== st.pathId) return;
    const v = st.asset.versions.find((x) => x.sha256 === ver.dataset.version);
    if (!v || el.dataset.modelSha === v.sha256) return;
    el.dataset.modelSha = v.sha256;
    el.dataset.modelRev = v.rev ?? "";
    delete el.dataset.modelThumb;
    show(el);
  });
  win.addEventListener("pagehide", drop);
  // Full screen reuses the live viewer: the host grows, its ResizeObserver resizes the renderer.
  drawer.addEventListener("click", (e) => {
    if (!e.target.closest?.('[data-local="model-full"]')) return;
    const m = liveModel();
    if (!m) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else m.el.requestFullscreen?.().catch(() => {});
  });
  drawer.addEventListener("pointerover", (e) => (hover = Boolean(e.target.closest?.(".g-mview"))));
  drawer.addEventListener("pointerleave", () => (hover = false));
  studio.subscribe((s, prev) => {
    if (s.view !== prev.view) applyView(s.view, prev.view);
  });
  wireModelKeys(drawer, {
    isActive: active,
    getView: () => studio.get().view,
    isPlaying: () => playing,
    dispatch: (patch) => studio.dispatch(uiEvent("studio_set_view", patch)),
    win,
  });
}
