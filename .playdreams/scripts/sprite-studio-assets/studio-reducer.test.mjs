import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "../playdreams-mcp/action-registry.mjs";
import { SHELL_PATHS } from "../sprite-studio-shell.mjs";
import { clampWidth, PANES, sanitizeWidths } from "./studio-panes.js";
import {
  createStore,
  FILTER_FACETS,
  FILTERS_BY_TAB,
  IMAGE_FILTER_FACETS,
  initialState,
  isUiEvent,
  MODEL_FILTER_FACETS,
  PINNED_FACETS,
  pathFor,
  reduce,
  SPRITE_FILTER_FACETS,
  snapshot,
  TAB_PATHS,
  UI_ACTIONS,
  uiEvent,
} from "./studio-reducer.js";

/** The event the host sends over SSE for a tool call: the ui handler's own return value. */
async function mcpEvent(action, args, tabId = "tab_1") {
  const sent = [];
  const hub = {
    focusedTab: () => tabId,
    hasTab: (t) => t === tabId,
    sendTo: (_t, _ev, data) => {
      sent.push(data);
      return 1;
    },
  };
  await invoke(action, args, { via: "mcp" }, { deps: { hub } });
  assert.equal(sent.length, 1);
  return sent[0];
}

test("the reducer gives the same state for a button event and an MCP event", async () => {
  const steps = [
    ["studio_filter", { location: "build", kind: "sprite", text: "hero" }],
    ["studio_select", { ids: ["art_1", "art_9"] }],
    ["studio_set_view", { zoom: 4, bg: "dark", onion: true }],
    ["studio_navigate", { tab: "sprites" }],
    // On Sprites a filter is the clip list's: a Gallery facet (kind) changes nothing there.
    ["studio_filter", { kind: "" }],
    ["studio_filter", { action: "walk", from: "2026-12-01", to: "2026-12-02" }],
  ];
  let viaButton = initialState({ tab: "gallery" });
  let viaMcp = initialState({ tab: "gallery" });
  for (const [action, args] of steps) {
    const fromButton = uiEvent(action, args);
    const fromMcp = await mcpEvent(action, args);
    assert.ok(isUiEvent(fromButton) && isUiEvent(fromMcp), action);
    viaButton = reduce(viaButton, fromButton);
    viaMcp = reduce(viaMcp, fromMcp);
    assert.deepEqual(viaButton, viaMcp, action);
  }
  assert.deepEqual(viaMcp, {
    tab: "sprites",
    selection: [],
    filters: {
      gallery: {
        category: "game",
        kind: "sprite",
        origin: "",
        actor: "",
        model: "",
        text: "hero",
        from: "",
        to: "",
      },
      images: { subject: "", tag: "", op: "", approved: "", model: "", text: "", from: "", to: "" },
      models: { category: "", origin: "", actor: "", model: "", text: "", from: "", to: "" },
      sprites: {
        character: "",
        action: "walk",
        origin: "",
        actor: "",
        model: "",
        text: "",
        from: "2026-12-01",
        to: "2026-12-02",
      },
    },
    view: {
      zoom: 4,
      bg: "dark",
      onion: true,
      chat: true,
      widths: {},
      textures: true,
      wireframe: false,
    },
    edit: null,
  });
});

test("the reducer ignores unknown actions and malformed events, and never mutates", () => {
  const s = Object.freeze(initialState({ tab: "gallery" }));
  for (const e of [
    null,
    { type: "ui", action: "studio_open", args: {} },
    { type: "chat", action: "studio_select", args: { ids: ["a"] } },
    { type: "ui", action: "studio_select", args: "nope" },
    { type: "ui", action: "__proto__", args: {} },
  ]) {
    assert.equal(isUiEvent(e), false, JSON.stringify(e));
    assert.equal(reduce(s, e), s);
  }
  const next = reduce(s, uiEvent("studio_filter", { kind: "sprite", colour: "red" }));
  assert.equal(next.filters.gallery.kind, "sprite");
  assert.equal(Object.hasOwn(next.filters.gallery, "colour"), false);
  assert.equal(s.filters.gallery.kind, "");
});

test("initial state reads only the known facets and sane view values", () => {
  const s = initialState({
    tab: "nowhere",
    filters: { kind: "sprite", origin: "x", text: 5 },
    view: { zoom: 3, bg: "red", onion: "yes", chat: "folded" },
  });
  assert.equal(s.tab, "sprites");
  assert.deepEqual(Object.keys(s.filters.gallery), FILTER_FACETS);
  assert.deepEqual(Object.keys(s.filters.images), IMAGE_FILTER_FACETS);
  // URL facets belong to the page's own tab; "nowhere" lands on sprites, which has none.
  assert.equal(s.filters.gallery.kind, "");
  const g = initialState({ tab: "gallery", filters: { kind: "sprite", text: 5 } });
  assert.equal(g.filters.gallery.kind, "sprite");
  assert.equal(g.filters.gallery.text, "");
  assert.deepEqual(s.view, {
    zoom: 1,
    bg: "checker",
    onion: false,
    chat: true,
    widths: {},
    textures: true,
    wireframe: false,
  });
});

test("the chat sidebar folds and opens through view.chat, from a button or studio_set_view", async () => {
  let s = initialState({ tab: "gallery", view: { chat: false } });
  assert.equal(s.view.chat, false, "a remembered fold is restored");
  s = reduce(s, await mcpEvent("studio_set_view", { chat: true }));
  assert.equal(s.view.chat, true, "Jen can open it");
  s = reduce(s, uiEvent("studio_set_view", { chat: false }));
  assert.equal(s.view.chat, false, "the fold button folds it");
  s = reduce(s, uiEvent("studio_set_view", { zoom: 2 }));
  assert.equal(s.view.chat, false, "another view change leaves the fold alone");
  assert.equal(snapshot(s).view.chat, false, "studio_state reports it");
});

test("navigating to another tab clears the selection; selection is capped strings", () => {
  let s = reduce(
    initialState({ tab: "gallery" }),
    uiEvent("studio_select", { ids: ["a", 7, "b"] }),
  );
  assert.deepEqual(s.selection, ["a", "b"]);
  s = reduce(s, uiEvent("studio_navigate", { tab: "gallery" }));
  assert.deepEqual(s.selection, ["a", "b"]);
  s = reduce(s, uiEvent("studio_navigate", { tab: "sprites" }));
  assert.deepEqual(s.selection, []);
});

test("snapshot is what studio_state reports; pathFor carries the gallery facets", () => {
  const s = reduce(
    initialState({ tab: "gallery" }),
    uiEvent("studio_filter", { kind: "a b", actor: "jen" }),
  );
  assert.deepEqual(snapshot(s), {
    tab: "gallery",
    selection: [],
    filters: s.filters.gallery,
    filtersByTab: s.filters,
    view: s.view,
  });
  assert.equal(pathFor(s), "/art-studio/gallery?kind=a+b&actor=jen");
  assert.equal(pathFor({ ...s, tab: "sprites" }), "/art-studio");
});

test("the reducer's tabs are exactly the shell's routes", () => {
  assert.deepEqual(TAB_PATHS, {
    sprites: SHELL_PATHS.studio,
    characters: SHELL_PATHS.characters,
    gallery: SHELL_PATHS.gallery,
    images: SHELL_PATHS.images,
    models: SHELL_PATHS.models,
    settings: SHELL_PATHS.settings,
    keys: SHELL_PATHS.keys,
  });
  assert.deepEqual(UI_ACTIONS, [
    "studio_navigate",
    "studio_select",
    "studio_filter",
    "studio_set_view",
  ]);
});

test("filters are kept per tab: each tab's facets come from FILTERS_BY_TAB", () => {
  assert.deepEqual(IMAGE_FILTER_FACETS, [
    "subject",
    "tag",
    "op",
    "approved",
    "model",
    "text",
    "from",
    "to",
  ]);
  assert.deepEqual(SPRITE_FILTER_FACETS, [
    "character",
    "action",
    "origin",
    "actor",
    "model",
    "text",
    "from",
    "to",
  ]);
  assert.deepEqual(FILTERS_BY_TAB, {
    gallery: FILTER_FACETS,
    images: IMAGE_FILTER_FACETS,
    models: MODEL_FILTER_FACETS,
    sprites: SPRITE_FILTER_FACETS,
  });
  let s = initialState({ tab: "images", filters: { subject: "goblin", location: "build" } });
  assert.equal(s.filters.images.subject, "goblin");
  assert.equal(s.filters.gallery.category, "", "a URL facet belongs to the page's own tab");
  // No tab: the focused tab's vocabulary. A Gallery facet on the Images tab changes nothing.
  s = reduce(s, uiEvent("studio_filter", { approved: "yes", location: "build" }));
  assert.equal(s.filters.images.approved, "yes");
  assert.equal(s.filters.gallery.category, "");
  // With a tab, that tab's filters, whatever is focused. A legacy location maps to its category.
  s = reduce(s, uiEvent("studio_filter", { tab: "gallery", location: "build" }));
  assert.equal(s.filters.gallery.category, "game");
  s = reduce(s, uiEvent("studio_filter", { tab: "gallery", category: "progress" }));
  assert.equal(s.filters.gallery.category, "progress");
  const bad = reduce(s, uiEvent("studio_filter", { tab: "gallery", category: "wip" }));
  assert.equal(bad.filters.gallery.category, "progress", "not one of the four: ignored");
  s = reduce(s, uiEvent("studio_filter", { tab: "gallery", category: "game" }));
  const held = reduce(s, uiEvent("studio_filter", { approved: "maybe" }));
  assert.equal(held.filters.images.approved, "yes", "an enum facet keeps its value");
  assert.deepEqual(snapshot(s).filters, s.filters.images, "studio_state: the focused tab's");
  assert.equal(pathFor(s), "/art-studio/images?subject=goblin&approved=yes");
  assert.deepEqual(snapshot(initialState({ tab: "settings" })).filters, {}, "settings has none");
  // The Sprites clip list's facets come from its URL like any list page's.
  const sp = initialState({
    tab: "sprites",
    filters: { character: "hero", take: "hero/walk/t-001" },
  });
  assert.equal(snapshot(sp).filters.character, "hero");
  assert.equal(pathFor(sp), "/art-studio?character=hero");
});

test("createStore tells subscribers the new state, the old one and the event", () => {
  const store = createStore(initialState({ tab: "gallery" }));
  const seen = [];
  const off = store.subscribe((s, prev, e) => seen.push([s.selection, prev.selection, e.action]));
  store.dispatch(uiEvent("studio_select", { ids: ["x"] }));
  store.dispatch({ type: "ui", action: "studio_nope", args: {} });
  off();
  store.dispatch(uiEvent("studio_select", { ids: ["y"] }));
  assert.deepEqual(seen, [[["x"], [], "studio_select"]]);
  assert.deepEqual(store.get().selection, ["y"]);
});

test("pane widths: set and clamped, reset one or all, restored only when sane", async () => {
  let s = initialState({ tab: "images" });
  assert.deepEqual(s.view.widths, {});
  s = reduce(s, await mcpEvent("studio_set_view", { widths: { chat: 500, detail: 300 } }));
  assert.deepEqual(s.view.widths, { chat: 500, detail: 300 }, "a session sets them");
  s = reduce(s, uiEvent("studio_set_view", { widths: { chat: 99999, detail: 10 } }));
  assert.deepEqual(s.view.widths, { chat: PANES.chat.max, detail: PANES.detail.min });
  // The Images list | stage split is gone: its old "list" width is an unknown pane, ignored.
  s = reduce(s, uiEvent("studio_set_view", { widths: { detail: null, list: 400, chat: "x" } }));
  assert.deepEqual(s.view.widths, { chat: PANES.chat.max }, "null resets one");
  const same = reduce(s, uiEvent("studio_set_view", { zoom: 2 }));
  assert.equal(same.view.widths, s.view.widths, "another view change keeps the same widths object");
  s = reduce(s, uiEvent("studio_set_view", { resetWidths: true, widths: { chat: 400 } }));
  assert.deepEqual(s.view.widths, { chat: 400 }, "resetWidths clears first, then sets");
  // A remembered value (localStorage) is only ever the known panes, clamped.
  assert.deepEqual(sanitizeWidths({ chat: 1, detail: "2", evil: 5 }), { chat: PANES.chat.min });
  const restored = initialState({ tab: "gallery", view: { widths: { detail: 9000 } } });
  assert.deepEqual(restored.view.widths, { detail: PANES.detail.max });
  assert.equal(clampWidth("chat", Number.NaN), null);
});

test("studio_set_view's schema takes widths and resetWidths and refuses bad ones", async () => {
  const run = (args) => mcpEvent("studio_set_view", args);
  assert.deepEqual((await run({ widths: { chat: 420 } })).args, { widths: { chat: 420 } });
  assert.deepEqual((await run({ resetWidths: true })).args, { resetWidths: true });
  await assert.rejects(run({ widths: { chat: 10 } }), /below minimum/);
  await assert.rejects(run({ widths: { chat: 412.5 } }), /whole number/);
  await assert.rejects(run({ widths: { gallery: 400 } }), /not allowed|unknown|additional/i);
  assert.deepEqual((await run({ widths: { chat: null } })).args, { widths: { chat: null } });
});

test("edit (the tab's edit target) is route state: set by the page only, carried on navigation", () => {
  assert.equal(initialState({ tab: "gallery" }).edit, null);
  assert.equal(initialState({ tab: "gallery", edit: "w-0123456789ab" }).edit, "w-0123456789ab");
  assert.equal(initialState({ tab: "gallery", edit: "C:/repo" }).edit, null, "only a checkout id");
  const s = reduce(initialState({ tab: "sprites" }), { type: "edit", id: "w-main" });
  assert.equal(s.edit, "w-main");
  assert.equal(reduce(s, { type: "edit", id: "../x" }), s, "a bad id is ignored");
  assert.equal(reduce(s, { type: "edit", id: null }).edit, null);
  // A host ui event can never set it: studio_set_view and friends leave it alone.
  assert.equal(reduce(s, uiEvent("studio_set_view", { edit: "w-0123456789ab" })).edit, "w-main");
  const nav = reduce(s, uiEvent("studio_navigate", { tab: "gallery" }));
  assert.equal(pathFor(nav), "/art-studio/gallery", "replaceState paths never carry it");
  assert.equal(pathFor(nav, { withEdit: true }), "/art-studio/gallery?edit=w-main");
  assert.equal(
    pathFor(reduce(s, uiEvent("studio_navigate", { tab: "settings" })), { withEdit: true }),
    "/art-studio/settings?edit=w-main",
  );
  assert.equal("edit" in snapshot(s), false, "studio_state is unchanged");
});

test("the 3D viewer's view: textures and wireframe are state, frame and animation one-shot counters", async () => {
  let s = initialState({ tab: "gallery" });
  s = reduce(s, await mcpEvent("studio_set_view", { textures: false, wireframe: true }));
  assert.equal(s.view.textures, false);
  assert.equal(s.view.wireframe, true);
  s = reduce(s, uiEvent("studio_set_view", { frame: true }));
  s = reduce(s, uiEvent("studio_set_view", { frame: true }));
  assert.equal(s.view.frameSeq, 2);
  s = reduce(s, uiEvent("studio_set_view", { animation: "Walk" }));
  assert.deepEqual(s.view.animation, { name: "Walk", seq: 1 });
  s = reduce(s, uiEvent("studio_set_view", { animation: "x".repeat(500), textures: "no" }));
  assert.equal(s.view.animation.seq, 1, "an over-long name is ignored");
  assert.equal(s.view.textures, false, "a non-boolean is ignored");
  s = reduce(s, await mcpEvent("studio_set_view", { thumbnail: "set" }));
  assert.equal(s.view.thumbSeq, 1);
});

test("the 3D tab (models): the Gallery's facets without kind, kind pinned to model, categories shared", () => {
  assert.deepEqual(
    MODEL_FILTER_FACETS,
    FILTER_FACETS.filter((k) => k !== "kind"),
  );
  assert.deepEqual(PINNED_FACETS, { models: { kind: "model" } });
  assert.equal(TAB_PATHS.models, "/art-studio/3d");
  let s = initialState({
    tab: "models",
    filters: { location: "build", kind: "image", text: "tree" },
  });
  assert.equal(
    s.filters.models.category,
    "game",
    "an old location link maps to its category here too",
  );
  assert.equal(s.filters.models.text, "tree");
  assert.equal(Object.hasOwn(s.filters.models, "kind"), false, "kind is not a 3D-tab facet");
  s = reduce(s, uiEvent("studio_filter", { kind: "video", category: "starred" }));
  assert.equal(s.filters.models.category, "starred");
  assert.equal(Object.hasOwn(s.filters.models, "kind"), false);
  assert.equal(pathFor(s), "/art-studio/3d?category=starred&text=tree");
  s = reduce(s, uiEvent("studio_navigate", { tab: "models" }));
  assert.equal(s.tab, "models");
});
