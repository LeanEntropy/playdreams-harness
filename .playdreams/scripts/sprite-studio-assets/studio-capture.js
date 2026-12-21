// The page half of studio_screenshot and art_test_play (Phase 3): this tab's answer to a
// `capture-request`, composed here on a canvas (no browser spawn) and posted to /api/capture as a
// base64 PNG. The DOM is drawn through an SVG foreignObject of the document with its own styles;
// if the browser taints that canvas, the capture falls back to the page's own pixel sources (every
// visible canvas, img and video), which are same-origin blob URLs. Ask full for an exact DOM render.
import { DEFAULT_FPS } from "./picker-state.js";
import { apiFetch, mediaBlobUrl } from "./ss-common.js";
import { clipToViewport, MAX_STRIP_FRAMES, PLAY_LOOPS, scrubClone, stripLayout } from "./studio-capture-core.js";

const STAGE = "[data-stage], #live-img, #ss-root";
const PIXELS = "canvas, img, video";

function regionOf(scope, selector) {
  const vw = innerWidth;
  const vh = innerHeight;
  if (scope === "viewport") return { x: 0, y: 0, w: vw, h: vh };
  const el = scope === "stage" ? document.querySelector(STAGE) : document.querySelector(selector);
  if (!el) throw new Error(scope === "stage" ? "no stage on this page" : "no element matches the selector");
  const r = el.getBoundingClientRect();
  const clip = clipToViewport({ x: r.left, y: r.top, w: r.width, h: r.height }, vw, vh);
  if (!clip) throw new Error("the element is not in view");
  return clip;
}

function inlineCss() {
  let css = "";
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) css += `${rule.cssText}\n`;
    } catch {}
  }
  return css;
}

async function domImage() {
  const clone = scrubClone(document.documentElement.cloneNode(true));
  const style = document.createElement("style");
  style.textContent = inlineCss();
  clone.querySelector("head")?.append(style);
  const html = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${innerWidth}" height="${innerHeight}"><foreignObject x="${-scrollX}" y="${-scrollY}" width="${document.documentElement.scrollWidth}" height="${document.documentElement.scrollHeight}">${html}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return img;
}

function drawPixels(ctx, region, dpr) {
  for (const el of document.querySelectorAll(PIXELS)) {
    if (el.closest(".sc-panel")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || getComputedStyle(el).visibility === "hidden") continue;
    if (r.right < region.x || r.bottom < region.y || r.left > region.x + region.w || r.top > region.y + region.h) continue;
    try {
      ctx.drawImage(el, (r.left - region.x) * dpr, (r.top - region.y) * dpr, r.width * dpr, r.height * dpr);
    } catch {}
  }
}

function canvasFor(region, dpr) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(region.w * dpr));
  c.height = Math.max(1, Math.round(region.h * dpr));
  const ctx = c.getContext("2d");
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx };
}

export async function pngBase64(canvas) {
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the canvas did not encode"))), "image/png"),
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Renderers whose canvas must be drawn in the same task as their last frame (WebGL keeps no
// drawing buffer): each hook renders one frame right before the pixels are copied.
const hooks = new Set();
export const addCaptureHook = (fn) => (hooks.add(fn), () => hooks.delete(fn));
const runHooks = () => {
  for (const h of hooks)
    try {
      h();
    } catch {}
};

async function composeShot({ scope, selector }) {
  const region = regionOf(scope, selector);
  const dpr = devicePixelRatio || 1;
  let { c, ctx } = canvasFor(region, dpr);
  try {
    const dom = await domImage();
    ctx.drawImage(dom, region.x, region.y, region.w, region.h, 0, 0, c.width, c.height);
    runHooks();
    drawPixels(ctx, region, dpr);
    return { png: await pngBase64(c), width: c.width, height: c.height };
  } catch {
    ({ c, ctx } = canvasFor(region, dpr));
    runHooks();
    drawPixels(ctx, region, dpr);
    return { png: await pngBase64(c), width: c.width, height: c.height, domText: false };
  }
}

async function frameImage(url) {
  const img = new Image();
  img.src = await mediaBlobUrl(url);
  await img.decode();
  return img;
}

// Play the take for `loops` loops at its fps in a small on-page view, timing every painted frame
// change, then lay the played frames out as a strip.
async function playTake(d) {
  const enc = encodeURIComponent;
  const take = await apiFetch(`frames/${enc(d.characterId)}/${enc(d.actionId)}/${enc(d.takeId)}`);
  const saved = take.selection && !take.selection.stale ? take.selection : null;
  const all = take.frames.map((_, i) => i + 1);
  const order = (d.order ?? saved?.frames ?? all).filter((n) => take.frames[n - 1]).slice(0, MAX_STRIP_FRAMES);
  if (order.length < 2) throw new Error("the take has fewer than two frames to play");
  const fps = d.fps ?? saved?.fps ?? DEFAULT_FPS;
  const imgs = await Promise.all(order.map((n) => frameImage(take.frames[n - 1].url)));
  const w = imgs[0].naturalWidth;
  const h = imgs[0].naturalHeight;
  const view = document.createElement("canvas");
  view.width = w;
  view.height = h;
  view.setAttribute("data-capture-play", "");
  view.style.cssText = `position:fixed;right:12px;bottom:12px;width:${Math.min(256, w * 2)}px;z-index:9999;background:#808080;border:1px solid #000`;
  document.body.append(view);
  const ctx = view.getContext("2d");
  const steps = (d.loops ?? PLAY_LOOPS) * order.length;
  const intervals = [];
  await new Promise((resolve) => {
    const guard = setTimeout(resolve, (steps * 1000) / fps + 5000);
    let start = null;
    let shown = -1;
    let last = null;
    const tick = (t) => {
      start ??= t;
      const pos = Math.floor(((t - start) * fps) / 1000);
      if (pos !== shown) {
        shown = pos;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(imgs[pos % order.length], 0, 0);
        if (last !== null) intervals.push(t - last);
        last = t;
      }
      if (pos >= steps) {
        clearTimeout(guard);
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  view.remove();
  const L = stripLayout(order.length, w, h);
  const strip = document.createElement("canvas");
  strip.width = L.width;
  strip.height = L.height;
  const sctx = strip.getContext("2d");
  sctx.imageSmoothingEnabled = false;
  for (const [i, img] of imgs.entries())
    sctx.drawImage(img, (i % L.cols) * L.cellW, Math.floor(i / L.cols) * L.cellH, L.cellW, L.cellH);
  return { png: await pngBase64(strip), width: L.width, height: L.height, intervals, fps, frames: order.length };
}

/** Capture kinds: kind → async (request) → answer fields. */
export const CAPTURE_KINDS = { shot: composeShot, play: playTake };

/** Answer one capture-request addressed to this tab. */
export async function answerCapture(d, tabId, post) {
  if (!d || d.tabId !== tabId) return;
  const base = { requestId: d.requestId, tabId, viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 } };
  try {
    const run = CAPTURE_KINDS[d.kind];
    if (!run) throw new Error(`unknown capture kind ${String(d.kind).slice(0, 32)}`);
    await post("/api/capture", { ...base, ...(await run(d)) });
  } catch (e) {
    await post("/api/capture", { ...base, error: String(e?.message ?? e).slice(0, 500) }).catch(() => {});
  }
}
