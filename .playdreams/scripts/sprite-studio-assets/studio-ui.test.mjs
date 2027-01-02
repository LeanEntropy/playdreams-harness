import assert from "node:assert/strict";
import { test } from "node:test";

// studio-ui.js is the page's store module: it reads location/sessionStorage at load and registers
// a document click handler. Each case loads a fresh copy (a distinct query) over stubbed globals.
let n = 0;
async function loadPage({ pathname, search = "", local = new Map(), phone = false }) {
  const assigned = [];
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, String(v)) },
  });
  globalThis.matchMedia = () => ({ matches: phone });
  globalThis.location = { pathname, search, assign: (u) => assigned.push(u) };
  globalThis.document = { addEventListener() {} };
  const m = await import(`./studio-ui.js?case=${++n}`);
  return { ...m, assigned, store, local };
}

test("the chat fold is view state, remembered per viewer in localStorage", async () => {
  const fresh = await loadPage({ pathname: "/art-studio/gallery" });
  assert.equal(fresh.studio.get().view.chat, true, "open by default on a desktop");
  fresh.applyUiEvent(
    { type: "ui", action: "studio_set_view", args: { chat: false }, tabId: "tab_1" },
    "tab_1",
  );
  assert.equal(fresh.studio.get().view.chat, false);
  assert.equal(fresh.local.get("ss.chat.open"), "0", "the fold is saved for the next page");
  const next = await loadPage({ pathname: "/art-studio", local: fresh.local });
  assert.equal(next.studio.get().view.chat, false, "and restored on another route");
  const phone = await loadPage({ pathname: "/art-studio", phone: true });
  assert.equal(phone.studio.get().view.chat, false, "folded by default at phone width");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("blocked");
    },
  });
  globalThis.matchMedia = () => ({ matches: false });
  const blocked = await import(`./studio-ui.js?case=${++n}`);
  assert.equal(blocked.studio.get().view.chat, true, "blocked storage still renders, open");
});

const nav = (tab, tabId = "tab_1") => ({
  type: "ui",
  action: "studio_navigate",
  args: { tab },
  tabId,
});

test("a studio_navigate event to the gallery leaves the Sprites page for /art-studio/gallery", async () => {
  const p = await loadPage({ pathname: "/art-studio", search: "?route=art" });
  assert.equal(p.home, "sprites");
  assert.equal(p.applyUiEvent(nav("gallery"), "tab_1"), true);
  assert.deepEqual(p.assigned, ["/art-studio/gallery"]);
  assert.equal(p.studio.get().tab, "gallery");
});

test("an event addressed to another tab, or malformed, is ignored", async () => {
  const p = await loadPage({ pathname: "/art-studio" });
  assert.equal(p.applyUiEvent(nav("gallery", "tab_other"), "tab_1"), false);
  assert.equal(
    p.applyUiEvent({ type: "ui", action: "studio_drop", args: {}, tabId: "tab_1" }, "tab_1"),
    false,
  );
  assert.equal(p.applyUiEvent({ ...nav("gallery"), args: null }, "tab_1"), false);
  assert.deepEqual(p.assigned, []);
  assert.equal(p.studio.get().tab, "sprites");
});

test("navigating to the tab already shown stays put; from the picker it returns to the clip list", async () => {
  const list = await loadPage({ pathname: "/art-studio" });
  assert.equal(list.applyUiEvent(nav("sprites"), "tab_1"), true);
  assert.deepEqual(list.assigned, []);

  const picker = await loadPage({ pathname: "/art-studio", search: "?take=hero/run/t1" });
  assert.equal(picker.applyUiEvent(nav("sprites"), "tab_1"), true);
  assert.deepEqual(picker.assigned, ["/art-studio"]);
});

test("the gallery carries its filters into the URL and the view is remembered for the browser tab", async () => {
  const g = await loadPage({ pathname: "/art-studio/gallery", search: "?category=marketing" });
  assert.equal(g.home, "gallery");
  assert.equal(g.studio.get().filters.gallery.category, "marketing");
  assert.equal("location" in g.studio.get().filters.gallery, false, "the four categories only");
  g.applyUiEvent(
    { type: "ui", action: "studio_set_view", args: { zoom: 2 }, tabId: "tab_1" },
    "tab_1",
  );
  assert.equal(JSON.parse(g.store.get("ssView")).zoom, 2);
  g.applyUiEvent(nav("sprites"), "tab_1");
  assert.deepEqual(g.assigned, ["/art-studio"]);
});

test("an old gallery link opens its category: build is In Game, inProgress In Progress, wip All", async () => {
  for (const [search, want] of [
    ["?location=build", "game"],
    ["?inProgress=1", "progress"],
    ["?location=wip", ""],
  ]) {
    const old = await loadPage({ pathname: "/art-studio/gallery", search });
    assert.equal(old.studio.get().filters.gallery.category, want, search);
  }
});

test("the images page reads its own facets from the URL and navigates like the others", async () => {
  const p = await loadPage({ pathname: "/art-studio/images", search: "?subject=hero&op=edit" });
  assert.equal(p.home, "images");
  assert.equal(p.studio.get().filters.images.subject, "hero");
  assert.equal(p.studio.get().filters.images.op, "edit");
  p.applyUiEvent(nav("gallery"), "tab_1");
  assert.deepEqual(p.assigned, ["/art-studio/gallery"]);
});
