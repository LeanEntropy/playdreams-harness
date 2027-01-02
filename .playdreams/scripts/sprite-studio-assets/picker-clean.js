// The background-key controller: eyedrop a colour off the focused RAW frame, choose a tolerance,
// and clean that solid background to transparent. Registers like every other workspace control
// (see picker-actions.js) — one EXTENSIONS entry, wired before the first paint. The write carries
// If-Match: page.rev and turns a conflict into a notice, never a silent retry.
import { $, EXTENSIONS, showFocus, update } from "./picker-page.js";
import { renderStrip, sizeLabel } from "./picker-view.js";
import { apiFetch, hydrateImages, mediaBlobUrl } from "./ss-common.js";

export const RECLEAN_CONFLICT = "This clip changed in another tab or from the terminal. Reload before cleaning.";

// The raw frame at a 1-based index — the media handler serves the kept raw set alongside clean.
const rawUrl = ({ characterId, actionId, takeId }, index) =>
  `/media/art-studio/${characterId}/frame/${actionId}/${takeId}/raw/${index}.png`;

const clamp = (v, hi) => Math.max(0, Math.min(hi, v));

// Draw the focused RAW frame into the canvas at natural size so a click can sample true pixels.
function loadRaw(page, canvas) {
  const url = rawUrl(page.take, page.focus);
  mediaBlobUrl(url).then(
    (u) => {
      const img = new Image();
      img.onload = () => {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d").drawImage(img, 0, 0);
      };
      img.src = u;
    },
    () => {
      /* no raw frame (an older take) — the panel stays inert, Clean stays disabled */
    },
  );
}

function paintKey(page) {
  const k = page.cleanKey;
  $(page, "#clean-swatch").style.cssText = k
    ? `display:inline-block;width:16px;height:16px;border:1px solid #0006;border-radius:3px;background:rgb(${k.r},${k.g},${k.b})`
    : "";
  $(page, "#clean-rgb").textContent = k ? `${k.r}, ${k.g}, ${k.b}` : "none";
  $(page, "#clean-run").disabled = !k;
}

function sample(page, canvas, e) {
  if (!canvas.width) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width), canvas.width - 1);
  const y = clamp(Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height), canvas.height - 1);
  const d = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
  page.cleanKey = { r: d[0], g: d[1], b: d[2] };
  paintKey(page);
}

async function runClean(page) {
  if (!page.cleanKey) return;
  const { characterId, actionId, takeId } = page.take;
  const tolerance = Number($(page, "#clean-tol").value);
  // The max output dimension. An integer goes to the server (which is the bounds gate — 16..1024);
  // a blank/invalid field omits it so the take keeps its current maxdim (default).
  const maxdim = Number.parseInt($(page, "#clean-maxdim").value, 10);
  const body = { ...page.cleanKey, tolerance };
  if (Number.isInteger(maxdim)) body.maxdim = maxdim;
  const btn = $(page, "#clean-run");
  const state = $(page, "#clean-state");
  btn.disabled = true;
  state.textContent = "cleaning…";
  try {
    const r = await apiFetch(`frames/${characterId}/${actionId}/${takeId}/reclean`, {
      method: "POST",
      ifMatch: page.rev,
      body,
    });
    page.rev = r.rev;
    // The re-clean moved the recipe hash, so the matte review is void: refetch so the stage row agrees.
    const fresh = await apiFetch(`frames/${characterId}/${actionId}/${takeId}`);
    // The clean bytes changed but their URLs did NOT, and mediaBlobUrl caches by URL — so every clean
    // frame URL is version-stamped to force a fresh fetch, then the strip, the play order and the
    // focused frame are all repainted off the new URLs. Without this the owner cleans and sees the
    // pre-clean pixels: no visible change, which is the whole point of the feature.
    const bust = (u) => `${String(u).split("?")[0]}?v=${r.rev}`;
    const frames = (fresh.frames ?? page.take.frames).map((f) => ({ ...f, url: bust(f.url) }));
    page.take = { ...page.take, ...fresh, frames };
    // The re-clean may have changed the output size (a new maxdim), so refresh the resolution chip.
    $(page, "#clean-size").textContent = fresh.cleanSize ? `${sizeLabel(fresh.cleanSize)} · ` : "";
    const strip = $(page, "#strip");
    strip.innerHTML = renderStrip({ frames, order: page.picker.order, focus: page.focus });
    hydrateImages(strip);
    update(page, page.picker); // repaints the play-order sequence off the new URLs (+ runs onUpdate)
    showFocus(page); // the focused T4 surface
    const preview = $(page, "#clean-result");
    preview.src = await mediaBlobUrl(bust(rawUrl(page.take, page.focus).replace("/raw/", "/clean/")));
    preview.hidden = false;
    state.textContent = `cleaned ${r.cleanCount} frames — matte approval cleared`;
  } catch (err) {
    state.textContent = err.code === "REVISION_CONFLICT" ? RECLEAN_CONFLICT : err.message;
  } finally {
    btn.disabled = !page.cleanKey;
  }
}

EXTENSIONS.push((page) => {
  page.cleanKey = null;
  page.cleanFocus = null;
  const canvas = $(page, "#clean-canvas");
  const tol = $(page, "#clean-tol");
  tol.addEventListener("input", () => {
    $(page, "#clean-tol-v").textContent = `${tol.value}%`;
  });
  canvas.addEventListener("click", (e) => sample(page, canvas, e));
  $(page, "#clean-run").addEventListener("click", () => runClean(page));
  paintKey(page);
  // Reload the raw canvas whenever the focused frame changes (every state change runs onUpdate).
  page.onUpdate.push((p) => {
    if (p.focus === p.cleanFocus) return;
    p.cleanFocus = p.focus;
    loadRaw(p, canvas);
  });
});
