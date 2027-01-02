// The automatic 3D thumbnail queue (plan 2026-12-09 §7 step 8): model cards with no thumbnail get
// one rendered on a small offscreen viewer, one job at a time. It runs only when switched on
// (Settings, remembered per browser), only when the viewer runtime is already downloaded (it never
// starts a download), only within the auto budgets, and pauses in a hidden tab or while the drawer
// viewer is opening a model. A version that fails twice is marked failed until it changes.
//
//   queueEnabled() / setQueueEnabled(on)
//   wireModelQueue(grid, { busy })   busy() -> true while the drawer viewer is loading
import { createViewer, preflight } from "./model-viewer-core.js";
import { ensureRuntime, groupsFor } from "./model-runtime.js";
import { captureThumb, uploadThumb } from "./model-thumb-upload.js";
import { apiFetch } from "./ss-common.js";

const KEY = "pd.modelThumbQueue";
const FAILED_KEY = "pd.modelThumbFailed";
const MAX_TRIES = 2;
const enc = encodeURIComponent;
const DECODERS = new URL("./viewer/three/examples/jsm/libs/", import.meta.url).href;

export const queueEnabled = () => globalThis.localStorage?.getItem(KEY) === "1";
export const setQueueEnabled = (on) => globalThis.localStorage?.setItem(KEY, on ? "1" : "0");

const failedSet = () => {
  try {
    return new Set(JSON.parse(globalThis.localStorage?.getItem(FAILED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
};
function markFailed(sha) {
  const s = [...failedSet(), sha].slice(-500);
  globalThis.localStorage?.setItem(FAILED_KEY, JSON.stringify(s));
}

/** Pure: the cards still owed a thumbnail, in page order (each { el, pathId, sha, rev }). */
export function pendingCards(grid, failed = new Set()) {
  return [...grid.querySelectorAll(".g-model[data-model-sha]")]
    .map((el) => ({ el, pathId: el.dataset.modelPath, sha: el.dataset.modelSha, rev: el.dataset.modelRev }))
    .filter((c) => c.pathId && c.sha && c.rev && !failed.has(c.sha) && !c.el.parentElement?.querySelector("img.g-mthumb"));
}

export function wireModelQueue(grid, { busy = () => false } = {}) {
  const tries = new Map();
  let running = false;
  let viewer = null;
  let host = null;
  const wait = () => new Promise((ok) => setTimeout(ok, 400));

  async function viewerFor(rt) {
    if (viewer) return viewer;
    host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;width:256px;height:256px;";
    document.body.append(host);
    viewer = createViewer({ three: rt.three, addons: rt.addons, host, decoderBase: DECODERS });
    return viewer;
  }

  async function one(card) {
    const meta = (await apiFetch(`gallery/model-meta/${enc(card.pathId)}/${enc(card.sha)}`, { background: true })).model;
    if (meta?.status === "pending") return "later";
    if (!preflight(meta, "auto").ok) return "skip";
    const status = await apiFetch("gallery/viewer/status", { background: true });
    if (status.state !== "ready") return "stop"; // never start a download from the queue
    const rt = await ensureRuntime(groupsFor(meta));
    if (!rt.ok) return "stop";
    const v = await viewerFor(rt);
    const ticket = await apiFetch(`gallery/stream-ticket/${enc(card.pathId)}/${enc(card.sha)}`, { background: true });
    const r = await v.load({ url: ticket.url, meta, sidecars: ticket.sidecars });
    if (r.stale) return "later";
    const blob = await captureThumb(v);
    v.cancel();
    const up = await uploadThumb({ pathId: card.pathId, sha: card.sha, rev: card.rev, deps: ticket.depsDigest ?? "", mode: "create", blob });
    const img = document.createElement("img");
    img.className = "g-mthumb";
    img.alt = "";
    img.src = URL.createObjectURL(blob);
    card.el.after(img);
    card.el.dataset.thumb = up.thumb;
    return "done";
  }

  async function run() {
    if (running || !queueEnabled()) return;
    running = true;
    try {
      for (;;) {
        if (!queueEnabled() || !grid.isConnected) break;
        if (document.hidden || busy()) {
          await wait();
          continue;
        }
        const failed = failedSet();
        const card = pendingCards(grid, failed).find((c) => (tries.get(c.sha) ?? 0) < MAX_TRIES);
        if (!card) break;
        let out;
        try {
          out = await one(card);
        } catch {
          out = "error";
        }
        if (out === "stop") break;
        if (out === "skip") tries.set(card.sha, MAX_TRIES);
        if (out === "later") {
          tries.set(card.sha, (tries.get(card.sha) ?? 0) + 0.05); // a parse that never ends gives up
          await wait();
        }
        if (out === "error") {
          const n = (tries.get(card.sha) ?? 0) + 1;
          tries.set(card.sha, n);
          if (n >= MAX_TRIES) markFailed(card.sha);
        }
      }
    } finally {
      running = false;
      viewer?.dispose();
      host?.remove();
      viewer = null;
      host = null;
    }
  }

  new MutationObserver(() => run()).observe(grid, { childList: true });
  document.addEventListener("visibilitychange", () => !document.hidden && run());
  run();
}
