// The shared clip viewer (plan 2026-11-20 §6.7): one viewer for every clip on screen — the take
// workspace, the sprite editor's states, the Gallery drawer, the version viewer. The video keeps its
// aspect (object-fit: contain, full box width); only the HEIGHT is resizable, by a drag handle under
// the video (pointer events) or the keyboard on the focused handle (Up/Down 16px, Shift 64px,
// Home/End to the bounds). Bounds: 160px to 90% of the viewport height. A portrait clip
// (height / width > 1.15) starts at 70% of the viewport; square and landscape keep 260px. A height
// the owner dragged is remembered per viewer kind and orientation in localStorage; every read and
// write is in try/catch, and without storage the automatic height applies.
//
// Markup uses class names only; the height lands through the CSSOM (element.style), never as a style
// attribute in the markup. The video carries no src: the caller wires it (the take workspace fetches
// the clip with the session token; the Gallery drawer uses a ticket URL).
import { esc } from "./ss-common.js";

export const MIN_H = 160;
export const MAX_FRAC = 0.9;
export const PORTRAIT_FRAC = 0.7;
export const PORTRAIT_RATIO = 1.15;
export const LANDSCAPE_H = 260;
export const STEP = 16;
export const BIG_STEP = 64;
const KIND = /^[a-z][a-z0-9-]*$/;

/** The height bounds at a viewport height; the max never drops below the min. */
export function heightBounds(viewportH) {
  return { min: MIN_H, max: Math.max(MIN_H, Math.round((Number(viewportH) || 0) * MAX_FRAC)) };
}

export function clampHeight(h, viewportH) {
  const { min, max } = heightBounds(viewportH);
  const n = Math.round(Number(h));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

/** "portrait" when height / width exceeds 1.15, else "landscape" (square counts as landscape). */
export function orientationOf(width, height) {
  const w = Number(width);
  const h = Number(height);
  return w > 0 && h > 0 && h / w > PORTRAIT_RATIO ? "portrait" : "landscape";
}

/** The automatic height: 70% of the viewport for a portrait clip, else today's 260px — clamped. */
export function initialHeight({ width, height } = {}, viewportH) {
  const portrait = orientationOf(width, height) === "portrait";
  return clampHeight(portrait ? viewportH * PORTRAIT_FRAC : LANDSCAPE_H, viewportH);
}

/** The next height for a key on the focused handle, or null for a key the handle ignores. */
export function keyHeight(key, { shift = false } = {}, h, viewportH) {
  const { min, max } = heightBounds(viewportH);
  const step = shift ? BIG_STEP : STEP;
  if (key === "ArrowDown") return clampHeight(h + step, viewportH);
  if (key === "ArrowUp") return clampHeight(h - step, viewportH);
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

export function separatorAria(h, viewportH) {
  const { min, max } = heightBounds(viewportH);
  return {
    role: "separator",
    "aria-orientation": "horizontal",
    "aria-valuenow": String(clampHeight(h, viewportH)),
    "aria-valuemin": String(min),
    "aria-valuemax": String(max),
  };
}

export const storageKey = (kind, orientation) => `ss.clipViewer.${kind}.${orientation}`;

/** The remembered height, or null when none, junk, or the storage throws. */
export function storedHeight(storage, kind, orientation) {
  try {
    const raw = storage?.getItem(storageKey(kind, orientation));
    if (raw == null || !/^\d{1,5}$/.test(String(raw))) return null;
    return Number(raw);
  } catch {
    return null;
  }
}

export function rememberHeight(storage, kind, orientation, h) {
  try {
    if (!storage) return false;
    storage.setItem(storageKey(kind, orientation), String(Math.round(h)));
    return true;
  } catch {
    return false;
  }
}

/** A stored height (clamped to today's viewport) wins over the automatic one. */
export function viewerHeight({ storage, kind, width, height, viewportH }) {
  const stored = storedHeight(storage, kind, orientationOf(width, height));
  return stored == null ? initialHeight({ width, height }, viewportH) : clampHeight(stored, viewportH);
}

/**
 * The viewer's markup. `kind` names the remembered-height slot; `width`/`height` (the server's
 * metadata, when known) size it before the video's own metadata arrives.
 */
export function renderClipViewer({ kind, videoId = "", emptyId = "", clip = "", width, height, tag = "clip", viewportH = 800 } = {}) {
  if (!KIND.test(String(kind ?? ""))) throw new Error("clip-viewer: kind must be a lower-case slug");
  const h = initialHeight({ width, height }, viewportH);
  const aria = Object.entries(separatorAria(h, viewportH))
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");
  const dims = Number(width) > 0 && Number(height) > 0 ? ` data-w="${Number(width)}" data-h="${Number(height)}"` : "";
  const id = videoId ? `id="${esc(videoId)}" ` : "";
  const src = clip ? ` data-clip="${esc(clip)}"` : "";
  const empty = emptyId ? `<p class="empty" id="${esc(emptyId)}">Loading the source clip&hellip;</p>` : "";
  return `<div class="clip-viewer" data-kind="${kind}"${dims}><div class="stage checker cv-box">${tag ? `<span class="stage-tag">${esc(tag)}</span>` : ""}<video ${id}class="cv-video" playsinline muted controls preload="metadata"${src}></video>${empty}</div><div class="cv-handle" ${aria} tabindex="0" aria-label="Resize the clip height"></div></div>`;
}

function safeStorage(win) {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}

/** Wires one rendered viewer: automatic/stored height, drag, keyboard, viewport resize. */
function wire(el, { win, storage }) {
  const box = el.querySelector(".cv-box");
  const video = el.querySelector("video");
  const handle = el.querySelector(".cv-handle");
  if (!box || !handle || el.dataset.cvWired) return;
  el.dataset.cvWired = "1";
  const kind = el.dataset.kind;
  const vh = () => win.innerHeight || 800;
  let dims = { width: Number(el.dataset.w) || 0, height: Number(el.dataset.h) || 0 };
  let h = 0;
  const apply = (next) => {
    h = clampHeight(next, vh());
    box.style.height = `${h}px`;
    for (const [k, v] of Object.entries(separatorAria(h, vh()))) handle.setAttribute(k, v);
  };
  const remember = () => rememberHeight(storage, kind, orientationOf(dims.width, dims.height), h);
  apply(viewerHeight({ storage, kind, ...dims, viewportH: vh() }));
  video?.addEventListener("loadedmetadata", () => {
    if (!(video.videoWidth > 0 && video.videoHeight > 0)) return;
    dims = { width: video.videoWidth, height: video.videoHeight };
    apply(viewerHeight({ storage, kind, ...dims, viewportH: vh() }));
  });
  let drag = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add("dragging");
    drag = { y: e.clientY, h };
  });
  handle.addEventListener("pointermove", (e) => {
    if (drag) apply(drag.h + (e.clientY - drag.y));
  });
  const stop = (e) => {
    if (!drag) return;
    drag = null;
    handle.classList.remove("dragging");
    handle.releasePointerCapture?.(e.pointerId);
    remember();
  };
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
  handle.addEventListener("keydown", (e) => {
    const next = keyHeight(e.key, { shift: e.shiftKey }, h, vh());
    if (next == null) return;
    e.preventDefault();
    apply(next);
    remember();
  });
  const onResize = () => {
    if (!el.isConnected) return win.removeEventListener?.("resize", onResize);
    apply(h);
  };
  win.addEventListener?.("resize", onResize);
}

/** mountClipViewer(root) wires every viewer in (or at) root; safe to call again after a repaint. */
export function mountClipViewer(root, { win = globalThis, storage = safeStorage(win) } = {}) {
  const els = root?.matches?.(".clip-viewer") ? [root] : [...(root?.querySelectorAll?.(".clip-viewer") ?? [])];
  for (const el of els) wire(el, { win, storage });
  return { count: els.length };
}
