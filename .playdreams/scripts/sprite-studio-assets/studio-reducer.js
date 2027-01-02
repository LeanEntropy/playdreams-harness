// The studio page's UI state as pure data (Task 2.2). Plain ES module, no DOM: the page's buttons
// and the host's SSE `ui` events ({ type: "ui", action, args, tabId }) both go through reduce(),
// node:test imports it directly, and the host builds the ui tools' schemas from these constants.
// State: { tab, selection: string[], filters: { gallery, images, models, sprites: {...} },
// view: { zoom, bg, onion, chat } }.
import { widthsOf } from "./studio-panes.js";

export const UI_ACTIONS = Object.freeze([
  "studio_navigate",
  "studio_select",
  "studio_filter",
  "studio_set_view",
]);
/** tab → its shell path (the studio's routes; a test pins them to SHELL_PATHS). */
export const TAB_PATHS = Object.freeze({
  sprites: "/art-studio",
  characters: "/art-studio/characters",
  gallery: "/art-studio/gallery",
  images: "/art-studio/images",
  models: "/art-studio/3d",
  settings: "/art-studio/settings",
  keys: "/art-studio/keys",
});
export const TABS = Object.freeze(Object.keys(TAB_PATHS));
/**
 * The gallery facets a filter may set; the gallery's own query keys use the same names. `from` /
 * `to` are local days (YYYY-MM-DD, "" open): the date inputs and quick ranges go through here too.
 */
export const FILTER_FACETS = Object.freeze([
  "category",
  "kind",
  "origin",
  "actor",
  "model",
  "text",
  "from",
  "to",
]);
const DATE_FACETS = new Set(["from", "to"]);
const DAY_RE = /^(\d{4}-\d{2}-\d{2})?$/;
/** The Images page facets; its controls and its list query use the same names. */
export const IMAGE_FILTER_FACETS = Object.freeze([
  "subject",
  "tag",
  "op",
  "approved",
  "model",
  "text",
  "from",
  "to",
]);
/** The Sprites clip list's facets (the takes' character, action, origin, actor, model, dates). */
export const SPRITE_FILTER_FACETS = Object.freeze([
  "character",
  "action",
  "origin",
  "actor",
  "model",
  "text",
  "from",
  "to",
]);
/** The 3D tab (`models`): the Gallery page with its kind pinned to model, so every facet but kind. */
export const MODEL_FILTER_FACETS = Object.freeze(FILTER_FACETS.filter((k) => k !== "kind"));
/** Facets a tab fixes for itself: the page always sends them and never shows their control. */
export const PINNED_FACETS = Object.freeze({ models: Object.freeze({ kind: "model" }) });
/** Which facets each filterable tab takes. studio_filter validates against this. */
export const FILTERS_BY_TAB = Object.freeze({
  gallery: FILTER_FACETS,
  images: IMAGE_FILTER_FACETS,
  models: MODEL_FILTER_FACETS,
  sprites: SPRITE_FILTER_FACETS,
});
/** The tabs rendered by the Gallery page: they share its categories (and old location links). */
const GALLERY_PAGE_TABS = new Set(["gallery", "models"]);
export const APPROVED = Object.freeze(["", "yes", "no"]);
/** The Gallery's categories (plan 2026-11-20 §2): All, In Game, Marketing, In Progress, Starred, No source, Agent output, Screenshots. */
export const CATEGORIES = Object.freeze(["", "game", "marketing", "progress", "starred", "nosource", "agent", "screenshots"]);
/** Retired `location` values old links and tool calls still send; each maps to a category. */
export const LOCATIONS = Object.freeze(["", "build", "marketing", "wip", "studio"]);
const LEGACY = Object.freeze({ build: "game", marketing: "marketing" });
/** A legacy location → its category: build → game, marketing → marketing, wip / studio → All. */
export const legacyCategory = (loc) => LEGACY[loc] ?? "";
/** `location` / `inProgress=1` (old URLs, old tool args) as `category`; an explicit category wins. */
export function withCategory(src) {
  if (!isObj(src) || has(src, "category")) return src;
  if (src.inProgress === "1") return { ...src, category: "progress" };
  return has(src, "location") ? { ...src, category: legacyCategory(src.location) } : src;
}
/** The facets with a closed vocabulary; every other facet is free text. */
export const FACET_ENUMS = Object.freeze({ category: CATEGORIES, approved: APPROVED });
export const ZOOMS = Object.freeze([1, 2, 4]);
export const BGS = Object.freeze(["checker", "dark", "light"]);
export const MAX_CLIP = 120; // an animation clip name (studio_set_view animation)
export const MAX_IDS = 200;
export const MAX_TEXT = 200;
const MAX_ID = 256;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.hasOwn(o, k);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);

function facet(k, v) {
  const s = str(v, MAX_TEXT);
  if (s === null) return null;
  if (DATE_FACETS.has(k)) return DAY_RE.test(s) ? s : null;
  return Object.hasOwn(FACET_ENUMS, k) && !FACET_ENUMS[k].includes(s) ? null : s;
}

/** One tab's facets from `src`, every absent or bad one empty. */
function facetsOf(tab, raw) {
  const src = GALLERY_PAGE_TABS.has(tab) ? withCategory(raw) : raw;
  const f = {};
  for (const k of FILTERS_BY_TAB[tab]) f[k] = facet(k, has(src, k) ? src[k] : "") ?? "";
  return f;
}

function viewOf(base, patch) {
  const v = { ...base };
  if (ZOOMS.includes(patch?.zoom)) v.zoom = patch.zoom;
  if (BGS.includes(patch?.bg)) v.bg = patch.bg;
  if (typeof patch?.onion === "boolean") v.onion = patch.onion;
  if (typeof patch?.chat === "boolean") v.chat = patch.chat;
  // The Gallery's 3D viewer (gallery-model-view.js): textures and wireframe are state; frame,
  // animation and thumbnail are one-shot commands, each a counter the page reacts to on change.
  if (typeof patch?.textures === "boolean") v.textures = patch.textures;
  if (typeof patch?.wireframe === "boolean") v.wireframe = patch.wireframe;
  if (patch?.frame === true) v.frameSeq = (base.frameSeq ?? 0) + 1;
  if (typeof patch?.animation === "string" && patch.animation.length <= MAX_CLIP)
    v.animation = { name: patch.animation, seq: (base.animation?.seq ?? 0) + 1 };
  if (patch?.thumbnail === "set") v.thumbSeq = (base.thumbSeq ?? 0) + 1;
  // Pane widths (studio-panes.js): set, clamped, reset one (null) or all (resetWidths).
  v.widths = widthsOf(base.widths ?? {}, patch ?? {});
  return v;
}

// `chat`: the docked chat sidebar is open (true) or folded to its slim strip (false).
// `widths`: px per resizable pane id (studio-panes.js); an absent id is that pane's CSS default.
const DEFAULT_VIEW = Object.freeze({
  zoom: 1,
  bg: "checker",
  onion: false,
  chat: true,
  widths: Object.freeze({}),
  textures: true,
  wireframe: false,
});

/**
 * A state from what a page knows at load: its tab, the URL's facets (which belong to that tab
 * alone), a remembered view.
 */
export function initialState({ tab, filters, view, selection, edit } = {}) {
  const t = TABS.includes(tab) ? tab : TABS[0];
  const f = {};
  for (const k of Object.keys(FILTERS_BY_TAB)) f[k] = facetsOf(k, k === t ? filters : null);
  return {
    tab: t,
    selection: ids(selection),
    filters: f,
    view: viewOf(DEFAULT_VIEW, view),
    edit: editId(edit),
  };
}

// `edit`: this browser tab's edit target, a checkout id (gallery-target.js owns it and dispatches
// { type: "edit", id }). Page-only: no host ui event can set it, and studio_state never reports it.
const EDIT_ID_RE = /^w-(main|[0-9a-f]{12})$/;
const editId = (v) => (typeof v === "string" && EDIT_ID_RE.test(v) ? v : null);

/** The tab a studio_filter acts on: its own `tab`, else the page's tab, else the gallery. */
export const filterTab = (state, args) =>
  Object.hasOwn(FILTERS_BY_TAB, args?.tab)
    ? args.tab
    : Object.hasOwn(FILTERS_BY_TAB, state.tab)
      ? state.tab
      : "gallery";

function ids(v) {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID)
    .slice(0, MAX_IDS);
}

/** A well-formed ui event naming a known action. The page drops anything else. */
export function isUiEvent(e) {
  return isObj(e) && e.type === "ui" && UI_ACTIONS.includes(e.action) && isObj(e.args);
}

/** The event a page button dispatches: the same shape the host sends, minus the tab id. */
export const uiEvent = (action, args = {}) => ({ type: "ui", action, args });

/** The next state. Unknown or malformed events return `state` itself; nothing is mutated. */
export function reduce(state, e) {
  if (isObj(e) && e.type === "edit") {
    const id = editId(e.id);
    if (id === null && e.id !== null) return state; // not a checkout id
    return id === (state.edit ?? null) ? state : { ...state, edit: id };
  }
  if (!isUiEvent(e)) return state;
  const a = e.args;
  if (e.action === "studio_navigate") {
    if (!TABS.includes(a.tab)) return state;
    return a.tab === state.tab ? state : { ...state, tab: a.tab, selection: [] };
  }
  if (e.action === "studio_select") {
    if (!Array.isArray(a.ids)) return state;
    return { ...state, selection: ids(a.ids) };
  }
  if (e.action === "studio_filter") {
    // Only the target tab's own facets apply; a facet of another tab's vocabulary is ignored here
    // (studio_filter refuses it at the host, where the session can be told).
    const tab = filterTab(state, a);
    const own = { ...state.filters[tab] };
    const args = GALLERY_PAGE_TABS.has(tab) ? withCategory(a) : a;
    for (const k of FILTERS_BY_TAB[tab])
      if (has(args, k)) {
        const v = facet(k, args[k]);
        if (v !== null) own[k] = v;
      }
    return { ...state, filters: { ...state.filters, [tab]: own } };
  }
  return { ...state, view: viewOf(state.view, a) };
}

/**
 * The part of a page's POST /api/state answer the reducer owns (studio_state reads it): `filters`
 * is the focused tab's facets under their own names ({} on a tab with none), `filtersByTab` all.
 */
export const snapshot = (state) => ({
  tab: state.tab,
  selection: [...state.selection],
  filters: { ...(state.filters[state.tab] ?? {}) },
  filtersByTab: Object.fromEntries(Object.entries(state.filters).map(([k, v]) => [k, { ...v }])),
  view: { ...state.view },
});

/**
 * The URL a navigation lands on; a filterable tab carries its set facets in its query. `withEdit`
 * (a same-tab navigation) also carries the tab's edit target, never an address-bar rewrite.
 */
export function pathFor(state, { withEdit = false } = {}) {
  const base = TAB_PATHS[state.tab] ?? TAB_PATHS.sprites;
  const q = new URLSearchParams();
  const own = state.filters[state.tab] ?? {};
  if (Object.hasOwn(FILTERS_BY_TAB, state.tab))
    for (const k of FILTERS_BY_TAB[state.tab]) if (own[k]) q.set(k, own[k]);
  if (withEdit && state.edit) q.set("edit", state.edit);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** One store per page: get(), dispatch(event), subscribe(fn(state, prev, event)) → unsubscribe. */
export function createStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get: () => state,
    dispatch(e) {
      const prev = state;
      const next = reduce(state, e);
      if (next === prev) return state;
      state = next;
      for (const fn of [...subs]) fn(state, prev, e);
      return state;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
