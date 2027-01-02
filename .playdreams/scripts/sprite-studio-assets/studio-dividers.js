// Draggable dividers between the studio's side-by-side panes (studio-panes.js names them). Each is
// a focusable role="separator" sitting in the SAME grid cell as the pane it resizes (justify-self
// pins it to the shared edge), so nothing is positioned absolutely or floats. Dragging, the arrow
// keys (Shift: a big step, Home/End: the bounds) and a double-click (reset) all dispatch
// studio_set_view { widths } through the studio store, the same event a session's tool call sends;
// the store clamps, remembers per page (studio-ui.js) and the widths land as CSS custom properties
// on the grid container, which the stylesheets read (min()-capped by the viewport on resize).
import { BIG_NUDGE_PX, NUDGE_PX, PANES } from "./studio-panes.js";
import { uiEvent } from "./studio-reducer.js";

/** The dividers: the pane they resize, its grid container, and which edge they sit on. */
export const DIVIDERS = Object.freeze([
  { id: "detail", pane: ".g-drawer", box: ".app", edge: "left", cssVar: "--w-detail" },
  { id: "chat", pane: ".sc-panel", box: ".app", edge: "left", cssVar: "--w-chat" },
]);

/** A pane is open when it is in the page, not hidden and not folded to its strip. */
export const paneOpen = (el) =>
  Boolean(el) && !el.hidden && !el.classList?.contains("sc-collapsed");

function build(doc, d) {
  const sep = doc.createElement("div");
  sep.className = "pane-divider";
  sep.dataset.pane = d.id;
  sep.setAttribute("role", "separator");
  sep.setAttribute("aria-orientation", "vertical");
  sep.setAttribute("aria-label", `Resize: ${PANES[d.id].label}`);
  sep.setAttribute("aria-valuemin", String(PANES[d.id].min));
  sep.setAttribute("aria-valuemax", String(PANES[d.id].max));
  sep.tabIndex = 0;
  return sep;
}

/**
 * mountDividers(store, { doc }) → { sync() }: inserts each divider beside its pane once the pane
 * exists, shows it only while the pane is open, and applies view.widths as CSS variables.
 */
export function mountDividers(store, { doc = globalThis.document } = {}) {
  const seps = new Map();
  const widthOf = (d, pane) =>
    store.get().view.widths?.[d.id] ?? Math.round(pane?.getBoundingClientRect?.().width ?? 0);
  const set = (id, w) => store.dispatch(uiEvent("studio_set_view", { widths: { [id]: w } }));

  function wire(d, sep) {
    const pane = () => doc.querySelector(d.pane);
    let frame = 0;
    sep.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      sep.setPointerCapture?.(e.pointerId);
      sep.classList.add("dragging");
    });
    sep.addEventListener("pointermove", (e) => {
      if (!sep.classList.contains("dragging")) return;
      const r = pane()?.getBoundingClientRect?.();
      if (!r) return;
      const w = d.edge === "left" ? r.right - e.clientX : e.clientX - r.left;
      cancelAnimationFrame?.(frame);
      frame = requestAnimationFrame(() => set(d.id, w));
    });
    const stop = (e) => {
      sep.classList.remove("dragging");
      sep.releasePointerCapture?.(e.pointerId);
    };
    sep.addEventListener("pointerup", stop);
    sep.addEventListener("pointercancel", stop);
    sep.addEventListener("dblclick", () => set(d.id, null));
    sep.addEventListener("keydown", (e) => {
      const p = PANES[d.id];
      const step = e.shiftKey ? BIG_NUDGE_PX : NUDGE_PX;
      const grow = d.edge === "left" ? "ArrowLeft" : "ArrowRight";
      const shrink = d.edge === "left" ? "ArrowRight" : "ArrowLeft";
      const now = widthOf(d, pane());
      const next =
        e.key === grow
          ? now + step
          : e.key === shrink
            ? now - step
            : e.key === "Home"
              ? p.min
              : e.key === "End"
                ? p.max
                : null;
      if (next === null) return;
      e.preventDefault();
      set(d.id, next);
    });
  }

  function sync() {
    for (const d of DIVIDERS) {
      const pane = doc.querySelector(d.pane);
      let sep = seps.get(d.id);
      if (pane && !sep) {
        sep = build(doc, d);
        seps.set(d.id, sep);
        wire(d, sep);
      }
      if (!sep) continue;
      if (pane && sep.previousSibling !== pane) pane.after(sep);
      // Only on change: the observer also sees this attribute, and must not re-trigger itself.
      const hide = !paneOpen(pane);
      if (sep.hidden !== hide) sep.hidden = hide;
      sep.setAttribute("aria-valuenow", String(widthOf(d, pane)));
    }
  }

  function apply() {
    const widths = store.get().view.widths ?? {};
    for (const d of DIVIDERS) {
      const box = doc.querySelector(d.box);
      if (!box?.style) continue;
      if (widths[d.id] === undefined) box.style.removeProperty(d.cssVar);
      else box.style.setProperty(d.cssVar, `${widths[d.id]}px`);
    }
    sync();
  }

  store.subscribe((s, prev) => {
    if (s.view.widths !== prev.view.widths || s.view.chat !== prev.view.chat) apply();
  });
  // Panes arrive after this runs (the chat, a page's detail panel) and open or fold later.
  if (typeof MutationObserver === "function" && doc.body)
    new MutationObserver(sync).observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "class"],
    });
  apply();
  return { sync, apply };
}
