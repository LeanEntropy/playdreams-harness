// The suggested loop on open, and the live seam readout. A take with no usable saved selection starts
// on the server's suggested order (already looping via picker-play.js); the readout scores the CURRENT
// order's wrap with the same metric the server used (seam-core.js), recomputed only when the endpoints
// move. Registers like every other workspace control — one EXTENSIONS entry, wired before first paint.
import { $, EXTENSIONS, update } from "./picker-page.js";
import { MIN_FRAMES } from "./picker-state.js";
import { renderSeamReadout } from "./picker-view.js";
import { premultipliedMad } from "./seam-core.js";
import { apiFetch, mediaBlobUrl } from "./ss-common.js";

// A clean frame URL -> its RGBA pixels, decoded once through an offscreen canvas. The pixels never
// change for a URL (a re-clean version-stamps the URL), so the cache key moves with the bytes.
const pixelCache = new Map();
function framePixels(url) {
  let p = pixelCache.get(url);
  if (!p) {
    p = mediaBlobUrl(url).then(
      (blobUrl) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            const c = document.createElement("canvas");
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            const g = c.getContext("2d");
            g.drawImage(img, 0, 0);
            resolve(g.getImageData(0, 0, c.width, c.height));
          };
          img.onerror = () => reject(new Error("frame failed to load"));
          img.src = blobUrl;
        }),
    );
    pixelCache.set(url, p);
    p.catch(() => pixelCache.delete(url)); // a failed load is forgotten and retried on the next order
  }
  return p;
}

// The two frames that make the wrap, or null when there is no loop to score.
function endpointsOf(picker) {
  const { order } = picker;
  if (order.length < MIN_FRAMES) return null;
  return { first: order[0], last: order[order.length - 1] };
}

async function refreshSeam(page) {
  const ends = endpointsOf(page.picker);
  const key = ends ? `${ends.first}:${ends.last}` : "";
  if (key === page.seamKey) return; // the wrap is unchanged, so is its score — do not redraw or refetch
  page.seamKey = key;
  const el = $(page, "#seam-read");
  if (!ends) {
    el.innerHTML = renderSeamReadout(null);
    return;
  }
  try {
    const [last, first] = await Promise.all([
      framePixels(page.take.frames[ends.last - 1].url),
      framePixels(page.take.frames[ends.first - 1].url),
    ]);
    if (page.closed || page.seamKey !== key) return; // a newer order superseded this compute
    const same = last.width === first.width && last.height === first.height;
    el.innerHTML = renderSeamReadout(same ? premultipliedMad(last.data, first.data) : null);
  } catch {
    if (!page.closed && page.seamKey === key)
      el.innerHTML = '<span class="seam">seam unavailable</span>';
  }
}

// The best window, computed server-side over the clean frames. Seeded ONLY when the picker opened
// empty — never over a restored saved selection, never over picks the owner has already begun. It is
// a starting point in a filmstrip, not a decision, so it saves nothing on its own.
async function seedFromSuggestion(page) {
  const { characterId, actionId, takeId } = page.take;
  try {
    const { order } = await apiFetch(`suggest/${characterId}/${actionId}/${takeId}`);
    if (page.closed || page.picker.order.length > 0) return;
    if (!Array.isArray(order) || order.length < MIN_FRAMES) return;
    update(page, { ...page.picker, order });
  } catch {
    /* no suggestion (too few clean frames, or a read error) — the picker just opens empty */
  }
}

EXTENSIONS.push((page) => {
  page.seamKey = null;
  page.onUpdate.push(refreshSeam);
  if (!page.take.selection || page.take.selection.stale) seedFromSuggestion(page);
});
