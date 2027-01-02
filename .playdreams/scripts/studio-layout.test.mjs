// The studio layout the owner asked for, held in code: every studio page (the Art Studio
// shells AND the Companion site that is the studio's Home) has its navigation as ONE row in the top
// header and no left sidebar; the chat is a docked right column that folds (view.chat) and never
// floats; the Gallery detail is a docked column beside the grid with no backdrop or overlay.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writePage } from "./companion-page.mjs";
import { appendEvent } from "./decision-companion.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildSite } from "./render-companion-site.mjs";
import { createChatModel } from "./sprite-studio-assets/studio-chat-model.js";
import {
  createStore,
  initialState,
  TAB_PATHS,
  uiEvent,
} from "./sprite-studio-assets/studio-reducer.js";
import { renderShell, SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { COMPANION_HOME, STUDIO_GEAR, STUDIO_KEYS, STUDIO_NAV } from "./studio-nav.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const asset = (dir, name) => readFileSync(join(HERE, dir, name), "utf8");
// A stylesheet's rules without its comments (which may well say "no backdrop").
const rules = (dir, name) => asset(dir, name).replace(/\/\*[\s\S]*?\*\//g, "");
const SIDEBAR =
  /class="sidebar"|<aside class="sidebar|sidebar-foot|class="nav-tree|class="icon-btn menu"/;

/** The header of a page, and the assertions every studio page owes. */
function assertOneRowHeader(html, where, expected = STUDIO_NAV) {
  assert.doesNotMatch(html, SIDEBAR, `${where}: no left sidebar markup and no nav menu button`);
  const header = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1];
  assert.ok(header, `${where}: a top header`);
  assert.equal((html.match(/<nav\b/g) ?? []).length, 1, `${where}: exactly one nav, in the header`);
  const nav = /<nav class="top-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(header)?.[1];
  assert.ok(nav !== undefined, `${where}: the nav is in the header`);
  assert.doesNotMatch(nav, /<(details|ul|ol|li|div|section)\b/, `${where}: a flat row of links`);
  const labels = [...nav.matchAll(/<span class="t">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(
    labels,
    expected.map((n) => n.label),
    `${where}: the nav is STUDIO_NAV, in order`,
  );
  return header;
}

test("the nav is data: its tabs are the reducer's tabs and its links the shell routes", () => {
  assert.deepEqual(
    STUDIO_NAV.map((n) => n.label),
    ["Gallery", "Images", "3D", "Sprites", "3D Character Studio"],
    "the studio has no Home entry; Gallery is its landing page; the gear is not a page link",
  );
  // The Keys link sits beside the gear in the top bar (Keys stage 5), a page link like the gear.
  const all = [...STUDIO_NAV, STUDIO_GEAR, STUDIO_KEYS];
  for (const n of all.filter((x) => x.tab)) assert.equal(TAB_PATHS[n.tab], n.href, n.id);
  assert.deepEqual(
    all
      .filter((n) => n.tab)
      .map((n) => n.href)
      .sort(),
    Object.values(SHELL_PATHS).sort(),
    "every shell route has one nav entry, the gear or the Keys link (the nav order is the label assertion above)",
  );
});

test("every Art Studio route: one-row header nav, no left sidebar, the active route marked", () => {
  for (const route of Object.keys(SHELL_PATHS)) {
    const header = assertOneRowHeader(renderShell({ route }), route);
    assert.equal((header.match(/class="nav-item[^"]*\bactive\b/g) ?? []).length, 1, route);
    // The gear is a top-bar control after the theme toggle (not a nav link), an icon whose label
    // stays for screen readers.
    assert.match(
      header,
      /<a id="nav-settings" class="nav-item nav-gear[^"]*"[^>]*title="Settings"/,
    );
    assert.match(
      header,
      /class="theme-toggle"[\s\S]*id="nav-settings"/,
      `${route}: gear after theme`,
    );
  }
});

test("every Companion page (Home included): one-row header nav and no left sidebar", () => {
  const root = makeTempDir("studio-layout-");
  const dir = join(root, "docs", "companion");
  try {
    writePage(
      { slug: "mood", title: "Mood", author: "jen", status: "review", blocks: [] },
      dir,
      () => "2026-06-03T00:00:00Z",
    );
    appendEvent(
      { agent: "civi", round: 2, optionId: "A", payloadKind: "image", payloadRef: "art/a.png" },
      join(dir, "decisions.events"),
      () => "2026-06-04T00:00:00Z",
    );
    const idx = readFileSync(buildSite(dir, { now: () => "2026-06-05T00:00:00Z" }), "utf8");
    const pages = readdirSync(dir).filter((f) => f.endsWith(".html"));
    for (const p of [
      "index.html",
      "mood.html",
      "round-2.html",
      "your-feedback.html",
      "gallery.html",
    ])
      assert.ok(pages.includes(p), `${p} is built`);
    // The Companion site keeps its own Home link in front of the studio nav.
    // Its top bar is its own, so the gear stays at the end of its nav row.
    const withHome = [COMPANION_HOME, ...STUDIO_NAV, STUDIO_GEAR];
    for (const p of pages) assertOneRowHeader(readFileSync(join(dir, p), "utf8"), p, withHome);
    assert.match(idx, /id="nav-home" class="nav-item active" href="index\.html"/, "Home is active");
    assert.match(idx, /<section class="browse"/, "the entries live in Home's content");
    assert.match(idx, /href="mood\.html"/, "every entry is still reachable from Home");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the header rules keep the nav one row at every width, in both stylesheets", () => {
  for (const [dir, name] of [
    ["companion-assets", "companion.css"],
    ["sprite-studio-assets", "sprite-studio-dark.css"],
  ]) {
    const css = rules(dir, name);
    const navRules = [...css.matchAll(/([^{}]*\.top-nav)\s*\{([^}]*)\}/g)].map((m) => m[2]);
    assert.ok(
      navRules.some((d) => /flex-direction:row/.test(d) && /flex-wrap:nowrap/.test(d)),
      name,
    );
    for (const d of navRules)
      assert.doesNotMatch(d, /flex-direction:column|display:none|position:(absolute|fixed)/, name);
    assert.doesNotMatch(css, /\.sidebar\s*\{|\.nav-open/, `${name}: no sidebar or nav-menu rules`);
  }
});

test("the detail panel and the chat are docked columns: no backdrop, no overlay, no float", () => {
  const gallery = asset("sprite-studio-assets", "gallery.js");
  const markup = /root\.innerHTML = `([\s\S]*?)`;/.exec(gallery)?.[1] ?? "";
  assert.match(markup, /<aside class="g-drawer"/);
  assert.doesNotMatch(markup, /backdrop|scrim|overlay|<dialog|aria-modal/, "no dimming element");
  assert.doesNotMatch(gallery, /showModal|inert/, "the grid stays usable beside the detail");
  const gcss = rules("sprite-studio-assets", "sprite-studio-gallery.css");
  const drawer = [...gcss.matchAll(/\.g-drawer[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(
    drawer.some((d) => /grid-column:2/.test(d)),
    "the detail is grid column 2",
  );
  for (const d of drawer) assert.doesNotMatch(d, /position:(fixed|absolute)|z-index/, d);
  assert.doesNotMatch(gcss, /backdrop|scrim/);
  const ccss = rules("sprite-studio-assets", "studio-chat.css");
  const panel = [...ccss.matchAll(/\.sc-panel[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(
    panel.some((d) => /grid-column: 3/.test(d)),
    "the chat is grid column 3",
  );
  for (const d of panel) assert.doesNotMatch(d, /position: (fixed|absolute)|z-index|inset:/, d);
});

test("the Images detail is the Gallery's docked panel: column 2, no backdrop, overlay or float", () => {
  const page = asset("sprite-studio-assets", "images.js");
  const markup = /root\.innerHTML = `([\s\S]*?)`;/.exec(page)?.[1] ?? "";
  assert.match(markup, /<aside class="g-drawer im-detail"/, "the Gallery's drawer class");
  assert.match(
    page,
    /document\.querySelector\("\.app"\)\?\.append\(detail\)/,
    "docked in the grid",
  );
  assert.match(page, /new CustomEvent\("ss:panel"/, "takes turns with the chat at narrow width");
  assert.doesNotMatch(markup, /backdrop|scrim|overlay|<dialog|aria-modal/, "no dimming element");
  assert.doesNotMatch(page, /showModal|inert|position:\s*fixed/, "the grid stays usable");
  const css = rules("sprite-studio-assets", "sprite-studio-images.css");
  assert.doesNotMatch(css, /position:(fixed|absolute)|z-index|backdrop|scrim|inset:/);
  const view = asset("sprite-studio-assets", "images-view.js");
  assert.doesNotMatch(view, /backdrop|scrim|<dialog|aria-modal|position:\s*fixed/);
  // The shell's root holds only its first-paint skeleton (studio-first-paint.test.mjs), never a modal.
  const shellRoot = /<div class="content" id="ss-root">([\s\S]*?)<\/div>\s*<\/div>\s*<aside/.exec(
    renderShell({ route: "images" }),
  )?.[1];
  assert.match(shellRoot, /^<div class="ss-skeleton" data-skeleton/);
  assert.doesNotMatch(shellRoot, /backdrop|scrim|overlay|<dialog|aria-modal/);
});

// --- a minimal DOM, enough for the chat frame to build and its fold controls to be clicked ---
class FakeNode {
  constructor(tag) {
    Object.assign(this, { tagName: tag, className: "", children: [], attrs: {}, dataset: {} });
    Object.assign(this, { style: {}, hidden: false, listeners: {}, textContent: "" });
  }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => names().includes(c),
      toggle: (c, force) => {
        const on = force ?? !names().includes(c);
        this.className = [...names().filter((x) => x !== c), ...(on ? [c] : [])].join(" ");
        return on;
      },
    };
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  append(...n) {
    this.children.push(...n);
  }
  replaceChildren(...n) {
    this.children = n;
  }
  addEventListener(t, f) {
    this.listeners[t] = [...(this.listeners[t] ?? []), f];
  }
  click() {
    for (const f of this.listeners.click ?? []) f({ preventDefault() {} });
  }
  find(cls) {
    if (this.className.split(" ").includes(cls)) return this;
    for (const c of this.children) {
      const hit = c instanceof FakeNode ? c.find(cls) : null;
      if (hit) return hit;
    }
    return null;
  }
  focus() {}
  scrollTo() {}
}

test("the chat folds and opens from its own controls and from studio_set_view, never floating", async () => {
  const app = new FakeNode("div");
  let narrow = false;
  globalThis.document = {
    createElement: (t) => new FakeNode(t),
    querySelector: () => app,
    body: app,
  };
  globalThis.window = new EventTarget();
  globalThis.matchMedia = (q) => ({ matches: q.includes("1200") ? narrow : false });
  const { chatView } = await import("./sprite-studio-assets/studio-chat-view.js");
  const store = createStore(initialState({ tab: "gallery", view: { chat: true } }));
  chatView({ model: createChatModel(), on: { send() {} }, store });
  const panel = app.find("sc-panel");
  const folded = () => panel.classList.contains("sc-collapsed");
  assert.ok(panel && app.children.includes(panel), "docked into the page grid, not the body");
  assert.equal(folded(), false);
  app.find("sc-close").click();
  assert.equal(folded(), true, "the fold button folds it to the strip");
  assert.equal(store.get().view.chat, false, "as view state");
  app.find("sc-tab").click();
  assert.equal(folded(), false, "the strip opens it again");
  store.dispatch(uiEvent("studio_set_view", { chat: false }));
  assert.equal(folded(), true, "studio_set_view { chat: false } folds it");
  store.dispatch(uiEvent("studio_set_view", { chat: true }));
  assert.equal(folded(), false);
  narrow = true;
  const detail = (open) =>
    window.dispatchEvent(new CustomEvent("ss:panel", { detail: { who: "detail", open } }));
  detail(true);
  assert.equal(folded(), true, "narrow: the detail opening folds the chat to its strip");
  assert.equal(store.get().view.chat, true, "a layout turn, not the viewer's choice");
  detail(false);
  assert.equal(folded(), false, "and the chat comes back when the detail closes");
});

// The DOM side (a separator between each pair of open panes, drag / keys / reset) is
// sprite-studio-assets/studio-dividers.test.mjs; this pins the layout rule for them.
test("pane dividers are grid items beside their pane, never positioned; widths are capped", () => {
  const ccss = rules("sprite-studio-assets", "studio-chat.css");
  const div = [...ccss.matchAll(/\.pane-divider[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(div.some((d) => /justify-self: start/.test(d) && /cursor: col-resize/.test(d)));
  for (const d of div) assert.doesNotMatch(d, /position: (fixed|absolute)|z-index|inset:/, d);
  assert.match(ccss, /\.pane-divider\[data-pane="chat"\]\{grid-column: 3;\}/, "the chat's column");
  assert.match(ccss, /\.pane-divider\[data-pane="detail"\]\{grid-column: 2;\}/, "the detail's");
  // A remembered width can never push the page wide: each is min()-capped by the viewport.
  assert.match(ccss, /\.sc-panel\{[^}]*width: min\(var\(--w-chat, 380px\), 50vw\)/);
  const gcss = rules("sprite-studio-assets", "sprite-studio-gallery.css");
  assert.match(gcss, /\.g-drawer\{[^}]*width:min\(var\(--w-detail,[^;]*\),50vw\)/);
  // The Images page has no list | stage split any more: its detail is the Gallery's drawer.
  const icss = rules("sprite-studio-assets", "sprite-studio-images.css");
  assert.doesNotMatch(icss, /\.im-ws|\.im-stage|--w-list/);
  assert.match(
    asset("sprite-studio-assets", "studio-ui.js"),
    /mountDividers\(studio\)/,
    "every page",
  );
});
