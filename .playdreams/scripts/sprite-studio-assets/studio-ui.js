// The page's one studio store (Task 2.2). Built from the URL at load, then driven by the page's own
// buttons (studio.dispatch(uiEvent(...))) and by the host's SSE `ui` events (applyUiEvent), both
// through studio-reducer.js. Controls that drive it carry data-action="<registry name>". A
// navigation to another tab loads that tab's page; the view is remembered for this browser tab.
import { installEditTarget } from "./gallery-target.js";
import { mountDividers } from "./studio-dividers.js";
import { sanitizeWidths } from "./studio-panes.js";
import { createStore, initialState, isUiEvent, pathFor, TAB_PATHS, uiEvent } from "./studio-reducer.js";

const VIEW_KEY = "ssView";
const tabOfPath = (p) => Object.keys(TAB_PATHS).find((t) => TAB_PATHS[t] === p) ?? "sprites";

function readView() {
  try {
    return JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null");
  } catch {
    return null;
  }
}

// The chat sidebar's open/folded choice (view.chat) is remembered per viewer across tabs and
// routes; with nothing saved it starts open, folded at phone width.
const CHAT_KEY = "ss.chat.open";
function readChat() {
  try {
    const v = globalThis.localStorage?.getItem(CHAT_KEY);
    if (v === "1" || v === "0") return v === "1";
  } catch {}
  return !globalThis.matchMedia?.("(max-width: 760px)").matches;
}

/** The tab this page renders. */
export const home = tabOfPath(location.pathname);

// Pane widths (view.widths, the dividers) are remembered per page and per viewer, like the fold.
const WIDTHS_KEY = `ss.widths.${home}`;
function readWidths() {
  try {
    return sanitizeWidths(JSON.parse(globalThis.localStorage?.getItem(WIDTHS_KEY) ?? "null") ?? {});
  } catch {
    return {};
  }
}

export const studio = createStore(
  initialState({
    tab: home,
    filters: Object.fromEntries(new URLSearchParams(location.search)),
    view: { ...readView(), chat: readChat(), widths: readWidths() },
  }),
);

// This tab's edit target (gallery-target.js): from ?edit=, its own sessionStorage, or asked for.
installEditTarget(studio);

const leave = (state) => location.assign(pathFor(state, { withEdit: true }));

studio.subscribe((s, prev, e) => {
  if (s.view !== prev.view)
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(s.view));
    } catch {}
  if (s.view.chat !== prev.view.chat)
    try {
      globalThis.localStorage?.setItem(CHAT_KEY, s.view.chat ? "1" : "0");
    } catch {}
  if (s.view.widths !== prev.view.widths)
    try {
      globalThis.localStorage?.setItem(WIDTHS_KEY, JSON.stringify(s.view.widths));
    } catch {}
  if (e.action === "studio_navigate" && s.tab !== home) leave(s);
});

/** An SSE `ui` event: applied only when it is well formed, known and addressed to this tab. */
export function applyUiEvent(e, tabId) {
  if (!isUiEvent(e) || e.tabId !== tabId) return false;
  // The Keys page is the owner's alone: only a navigation acts on it (the host refuses the rest).
  if (home === "keys" && e.action !== "studio_navigate") return false;
  // Navigating to the sprites tab from inside the picker returns to the clip list.
  if (e.action === "studio_navigate" && e.args.tab === home && home === "sprites" && location.search) {
    leave(studio.get());
    return true;
  }
  studio.dispatch(e);
  return true;
}

// Every page's pane dividers (gallery | detail, content | chat, the Images list | stage).
if (globalThis.document?.body) mountDividers(studio);

// The header nav's studio links are the studio_navigate buttons. Modified clicks keep the browser's
// own behaviour (new tab, new window), and the current tab's link stays a plain link.
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[data-action=studio_navigate]");
  if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  if (a.dataset.tab === home) return;
  e.preventDefault();
  studio.dispatch(uiEvent("studio_navigate", { tab: a.dataset.tab }));
});
