// The studio's one sanctioned overlay: an image full screen. Clicking (or Enter on) a `[data-full]`
// element in a wired scope (the Images and Gallery detail previews, reference thumbnails, chat
// image cards) opens the full-resolution media named by data-full, fetched through the
// authenticated media path (mediaBlobUrl), fit to the viewport at its natural aspect ratio on a
// dimmed backdrop. It zooms (wheel, + / -, 0 back to fit, double-click toggles fit / 100%) and
// pans by dragging while zoomed (plan 2026-11-20 §6.9). Escape, the close button or a click on the
// backdrop closes it; a click on the image does not. It is a role="dialog" aria-modal element that
// takes focus, returns focus to what opened it, and stops the page scrolling behind it. Its
// stylesheet is studio-lightbox.css; studio-layout.test.mjs allows overlay styles for
// `.ss-lightbox` and nothing else. `doc` and `load` are test seams.
import { mediaBlobUrl } from "./ss-common.js";

export const LIGHTBOX_CLASS = "ss-lightbox";
export const NOSCROLL_CLASS = "ss-noscroll";
export const MIN_ZOOM = 1; // fit
export const MAX_ZOOM = 8;
const STEP = 1.25;
let shown = null; // { box, img, opener, onKey, doc, view: { scale, x, y }, drag }

/** The open lightbox's zoom and pan ({ scale, x, y }), or null. */
export const lightboxView = () => (shown ? { ...shown.view } : null);

/** Close the open lightbox, if any; focus goes back to what opened it. */
export function closeLightbox() {
  if (!shown) return false;
  const { box, opener, onKey, doc } = shown;
  shown = null;
  doc.defaultView?.dispatchEvent?.(new CustomEvent("ss:lightbox-close", { detail: { box } }));
  doc.removeEventListener("keydown", onKey, true);
  box.remove();
  doc.documentElement.classList.remove(NOSCROLL_CLASS);
  opener?.focus?.();
  return true;
}

const clamp = (s) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s));

function paint(s) {
  const { scale, x, y } = s.view;
  if (s.img.style) s.img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  s.box.classList[scale > MIN_ZOOM ? "add" : "remove"]("zoomed");
}

function zoomTo(s, scale) {
  const next = clamp(Math.round(scale * 1000) / 1000);
  s.view = next === MIN_ZOOM ? { scale: next, x: 0, y: 0 } : { ...s.view, scale: next };
  paint(s);
}

// 100%: the image's natural width over the width it is shown at when fitted.
const natural = (img) => {
  const r = Number(img.naturalWidth) / Number(img.clientWidth);
  return Number.isFinite(r) && r > 1 ? r : 2;
};

function wireZoom(s) {
  const { box, img } = s;
  const wheel = (e) => {
    e.preventDefault?.();
    zoomTo(s, e.deltaY < 0 ? s.view.scale * STEP : s.view.scale / STEP);
  };
  box.addEventListener("wheel", wheel, { passive: false }); // preventDefault: the page never scrolls
  img.addEventListener("dblclick", () =>
    zoomTo(s, s.view.scale > MIN_ZOOM ? MIN_ZOOM : natural(img)),
  );
  img.addEventListener("pointerdown", (e) => {
    if (s.view.scale <= MIN_ZOOM || (e.button ?? 0) !== 0) return;
    e.preventDefault?.();
    s.drag = { x: e.clientX - s.view.x, y: e.clientY - s.view.y };
  });
  box.addEventListener("pointermove", (e) => {
    if (!s.drag) return;
    s.view = { ...s.view, x: e.clientX - s.drag.x, y: e.clientY - s.drag.y };
    paint(s);
  });
  const stop = () => {
    s.drag = null;
  };
  for (const t of ["pointerup", "pointercancel"]) box.addEventListener(t, stop);
}

/** Open `url` (a media URL) full screen. → the dialog element. */
export function openLightbox(url, { opener = null, alt = "", doc = globalThis.document, load = mediaBlobUrl } = {}) {
  closeLightbox();
  const box = doc.createElement("div");
  box.className = LIGHTBOX_CLASS;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Image, full screen. Scroll or press + and - to zoom, drag to pan, Escape to close.");
  box.tabIndex = -1;
  const img = doc.createElement("img");
  img.alt = alt;
  const close = doc.createElement("button");
  close.className = "ss-lb-close";
  close.setAttribute("type", "button");
  close.setAttribute("aria-label", "Close");
  close.textContent = "×";
  box.append(img, close);
  // The backdrop and the close button close; a click on the image does not (it is zoomed instead).
  box.addEventListener("click", (e) => {
    if (e.target === box || e.target === close) closeLightbox();
  });
  const s = { box, img, opener, doc, view: { scale: MIN_ZOOM, x: 0, y: 0 }, drag: null };
  s.onKey = (e) => {
    const k = e.key;
    if (k === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the detail panel's own Esc must not also fire
      return closeLightbox();
    }
    if (k === "+" || k === "=") zoomTo(s, s.view.scale * STEP);
    else if (k === "-" || k === "_") zoomTo(s, s.view.scale / STEP);
    else if (k === "0") zoomTo(s, MIN_ZOOM);
    else return;
    e.preventDefault();
  };
  doc.addEventListener("keydown", s.onKey, true);
  wireZoom(s);
  doc.documentElement.classList.add(NOSCROLL_CLASS);
  doc.body.append(box);
  box.focus();
  shown = s;
  paint(s);
  // A studio plugin may add controls to the open image (lib/studio-plugins.mjs): `toolbar` is its slot.
  emitOpen(doc, box, url);
  load(url).then(
    (u) => {
      if (shown?.box === box) img.src = u;
    },
    () => {
      img.alt = "the image failed to load";
    },
  );
  return box;
}

function emitOpen(doc, box, url) {
  const view = doc.defaultView;
  if (!view?.dispatchEvent || typeof CustomEvent !== "function") return;
  const imageId = /\/(i-\d{3,6})(?:\.png)?(?:[?#]|$)/.exec(String(url))?.[1] ?? null;
  const toolbar = doc.createElement("div");
  toolbar.className = "ss-lb-toolbar";
  view.dispatchEvent(new CustomEvent("ss:lightbox-open", { detail: { imageId, src: url, toolbar } }));
  if (toolbar.childNodes?.length) box.append(toolbar);
}

const target = (e) => e.target?.closest?.("[data-full]") ?? null;
const labelOf = (el) => el.alt ?? el.getAttribute?.("aria-label") ?? el.attrs?.["aria-label"] ?? "";

/** Make every `[data-full]` (an image or a reference button) inside `scope` open the lightbox. */
export function wireLightbox(scope, opts = {}) {
  if (!scope) return;
  const open = (el) => openLightbox(el.dataset.full, { ...opts, opener: el, alt: labelOf(el) });
  scope.addEventListener("click", (e) => {
    const el = target(e);
    if (!el) return;
    e.preventDefault();
    open(el);
  });
  scope.addEventListener("keydown", (e) => {
    const el = target(e);
    if (!el || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    open(el);
  });
}
