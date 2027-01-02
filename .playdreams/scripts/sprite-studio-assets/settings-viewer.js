// The Settings page's 3D viewer row (plan 2026-12-09 §5.4): whether the pinned three.js runtime
// is on this machine, and a Download now button for a box that will be offline later. The same
// status and fetch routes the Gallery uses; nothing is imported here (deps.load is a no-op).
import { queueEnabled, setQueueEnabled } from "./gallery-model-queue.js";
import { ensureRuntime, runtimeText } from "./model-runtime.js";
import { apiFetch, esc } from "./ss-common.js";

const mb = (n) => `${(Number(n) / (1024 * 1024)).toFixed(1)} MB`;

/** Pure: the row's markup from a viewer status; `busy` while a download runs. */
export function renderViewerSection(s, busy = false, auto = false) {
  const line =
    s.state === "ready"
      ? `The 3D viewer (three.js) is downloaded on this machine (${esc(mb(s.total))}).`
      : esc(runtimeText(s));
  const btn =
    s.state === "ready"
      ? ""
      : `<button class="btn" type="button" id="st-viewer-fetch" data-local="viewer-fetch"${busy ? " disabled" : ""}>Download now</button>`;
  return `<h2>3D viewer</h2><p class="st-msg">Models (.glb) open in the Gallery with a 3D viewer that is fetched once from a pinned, hash-checked copy and kept in .playdreams/var/cache/viewer.</p><div class="st-actions"><span class="st-msg" id="st-viewer-msg" role="status">${line}</span>${btn}</div><label class="st-msg"><input type="checkbox" id="st-viewer-auto" data-local="viewer-auto"${auto ? " checked" : ""}> Make thumbnails for 3D models automatically while the Gallery is open (this browser)</label>`;
}

export async function mountViewerSection(host, { call = apiFetch } = {}) {
  if (!host) return;
  const show = (s, busy) => {
    host.innerHTML = renderViewerSection(s, busy, queueEnabled());
  };
  try {
    show(await call("gallery/viewer/status"));
  } catch {
    host.innerHTML = `<h2>3D viewer</h2><p class="st-msg">The viewer status could not be read.</p>`;
    return;
  }
  host.addEventListener("change", (e) => {
    if (e.target.id === "st-viewer-auto") setQueueEnabled(e.target.checked);
  });
  host.addEventListener("click", async (e) => {
    if (e.target.id !== "st-viewer-fetch") return;
    const r = await ensureRuntime([], { onStatus: (s) => show(s, true), deps: { apiFetch: call, load: async () => ({}) } });
    show(r.ok ? await call("gallery/viewer/status") : { ...r, state: r.state ?? "failed" });
  });
}
