// The studio's one sanctioned overlay: an image full screen. Clicking (or Enter on) a `[data-full]`
// element in a wired scope (the Images and Gallery detail previews, reference thumbnails, chat
// image cards) opens the full-resolution media named by data-full, fetched through the
// authenticated media path (mediaBlobUrl), fit to the viewport at its natural aspect ratio on a
// dimmed backdrop. It zooms (wheel, + / -, 0 back to fit, double-click toggles fit / 100%) and
// pans by dragging while zoomed (plan 2026-11-20 §6.9). Escape, the close button or a click on the
// backdrop closes it; a click on the image does not. It is a role="dialog" aria-modal element that
// takes focus, returns focus to what opened it, and stops the page scrolling behind it. Its
// stylesheet is studio-lightbox.css; studio-layout.test.mjs allows overlay styles for
// `.ss-lightbox` and nothing else. `doc` and `load` are test seams. Opened from a page's detail
// preview with a `step` (gridStepper), ArrowLeft / ArrowRight show the previous / next image of
// that page's grid, selecting it as a click would; it stops at the ends.
import { mediaBlobUrl } from "./ss-common.js";

export const LIGHTBOX_CLASS = "ss-lightbox";
export const NOSCROLL_CLASS = "ss-noscroll";
export const MIN_ZOOM = 1; // fit
export const MAX_ZOOM = 8;
const STEP = 1.25;
let shown = null; // { box, img, opener, onKey, doc, load, step, url, view: { scale, x, y }, drag }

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

// Show `url` in the open dialog: the authenticated fetch, ignored if another image took its place.
function fill(s, url) {
  s.url = url;
  s.load(url).then(
    (u) => {
      if (shown === s && s.url === url) s.img.src = u;
    },
    () => {
      if (shown === s && s.url === url) s.img.alt = "the image failed to load";
    },
  );
}

const typing = (t) => !!(t?.isContentEditable || t?.closest?.("input, textarea, select, [contenteditable]"));

// ArrowLeft / ArrowRight: the page's step picks the neighbour (and selects it) or returns null at an end.
function browse(s, e) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || typing(e.target)) return false;
  const next = s.step(e.key === "ArrowLeft" ? -1 : 1);
  if (!next) return true;
  if (next.opener) s.opener = next.opener; // closing focuses the last image's tile
  s.img.alt = next.alt ?? "";
  s.img.removeAttribute?.("src");
  zoomTo(s, MIN_ZOOM);
  s.doc.defaultView?.dispatchEvent?.(new CustomEvent("ss:lightbox-close", { detail: { box: s.box } }));
  s.box.querySelector?.(".ss-lb-toolbar")?.remove();
  emitOpen(s.doc, s.box, next.url);
  fill(s, next.url);
  return true;
}

/** Open `url` (a media URL) full screen. → the dialog element. */
export function openLightbox(url, { opener = null, alt = "", doc = globalThis.document, load = mediaBlobUrl, step = null } = {}) {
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
  const s = { box, img, opener, doc, load, step, url, view: { scale: MIN_ZOOM, x: 0, y: 0 }, drag: null };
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
    else if (!(s.step && (k === "ArrowLeft" || k === "ArrowRight") && browse(s, e))) return;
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
  fill(s, url);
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

/** Make every `[data-full]` (an image or a reference button) inside `scope` open the lightbox.
 * `step` browses only when the opener sits inside `stepFrom` (the detail preview, not a reference). */
export function wireLightbox(scope, { stepFrom = "", step = null, ...opts } = {}) {
  if (!scope) return;
  const browsing = (el) => (step && stepFrom && el.closest?.(stepFrom) ? step : null);
  const open = (el) => openLightbox(el.dataset.full, { ...opts, opener: el, alt: labelOf(el), step: browsing(el) });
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

/** A lightbox `step` over a page grid's tiles in their on-screen order (the active filter and sort):
 * from the selected tile, the next one in `dir` whose urlOf is a URL (others are skipped); it is
 * scrolled into view and selected, as a click would. Null at an end: no wrap. */
export function gridStepper({ grid, tiles, attr, current, select, urlOf }) {
  return (dir) => {
    const list = [...grid.querySelectorAll(tiles)];
    const at = list.findIndex((t) => t.dataset[attr] === current());
    if (at < 0) return null;
    for (let i = at + dir; i >= 0 && i < list.length; i += dir) {
      const url = urlOf(list[i]);
      if (!url) continue;
      list[i].scrollIntoView?.({ block: "nearest" });
      select([list[i].dataset[attr]]);
      return { url, opener: list[i], alt: list[i].getAttribute?.("title") ?? "" };
    }
    return null;
  };
}
