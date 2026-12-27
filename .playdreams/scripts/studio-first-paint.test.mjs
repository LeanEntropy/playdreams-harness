// Load order on every Art Studio page: the interface and the chat paint first, the content after.
// The shell's own HTML carries the layout (a per-route skeleton in #ss-root and the chat frame), the
// page's module graph is preloaded flat instead of discovered import by import, the chat opens its
// live stream without waiting for its history, images load as they scroll into view, and the 3D
// runtime and model downloads wait until the chat has settled. Routes come from the route table.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderShell, SHELL_ASSETS, SHELL_PATHS } from "./sprite-studio-shell.mjs";

const ROUTES = Object.keys(SHELL_PATHS);
const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
// Comments out, so a sentence about a call never satisfies (or breaks) an assertion about code.
const code = (rel) =>
  src(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const headOf = (html) => html.slice(0, html.indexOf("</head>"));

test("the shell HTML holds no render-blocking script and no data fetch before first paint", () => {
  assert.ok(ROUTES.length >= 7, "the route table is enumerated");
  for (const route of ROUTES) {
    const html = renderShell({ route });
    for (const tag of html.match(/<script\b[^>]*>/g)) {
      const typed = /type="(module|importmap)"/.test(tag);
      // A classic inline script runs where it stands: allowed only if it fetches nothing.
      if (!typed) {
        const body = html.slice(
          html.indexOf(tag) + tag.length,
          html.indexOf("</script>", html.indexOf(tag)),
        );
        assert.doesNotMatch(tag, /\bsrc=/, `${route}: a classic external script blocks parsing`);
        assert.doesNotMatch(
          body,
          /fetch\(|XMLHttpRequest|\/api\//,
          `${route}: an inline script fetches data`,
        );
      }
    }
    assert.doesNotMatch(headOf(html), /<link[^>]+\/api\//, `${route}: the head links data`);
  }
});

test("every route's shell paints its layout skeleton and the chat frame before any script runs", () => {
  for (const route of ROUTES) {
    const html = renderShell({ route });
    const root = /<div class="content" id="ss-root"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<aside/.exec(
      html,
    );
    assert.ok(root, `${route}: #ss-root is followed by the chat frame`);
    assert.match(root[1], /data-skeleton/, `${route}: #ss-root holds a skeleton`);
    assert.match(root[1], /class="screen-title"/, `${route}: the skeleton carries the page title`);
    assert.match(root[1], /ss-skel/, `${route}: the skeleton has placeholder blocks`);
    const chat = /<aside class="sc-panel"[^>]*id="sc-panel"[^>]*>/.exec(html);
    assert.ok(chat, `${route}: the chat frame is in the shell HTML`);
    assert.match(chat[0], /data-skeleton/, `${route}: the chat frame is marked as the placeholder`);
    assert.match(
      html,
      /class="sc-dot"[^>]*data-state="connecting"/,
      `${route}: it shows connecting`,
    );
    assert.ok(
      html.indexOf('id="sc-panel"') <
        html.indexOf('<script type="module" src="/art-studio/assets/studio-chat.js">'),
      "frame before the chat module",
    );
  }
});

test("every route preloads the chat's module graph flat, before the page script, allowlisted only", () => {
  for (const route of ROUTES) {
    // After the shell's markup (its stylesheets are fetched first), before any module script.
    const html = renderShell({ route });
    const head = html.slice(html.indexOf("</head>"), html.indexOf('<script type="module"'));
    const pre = [
      ...head.matchAll(/<link rel="modulepreload" href="\/art-studio\/assets\/([^"]+)"[^>]*>/g),
    ].map((m) => m[1]);
    assert.ok(pre.length >= 10, `${route}: the module graph is preloaded (${pre.length})`);
    for (const name of [
      "studio-chat.js",
      "studio-chat-view.js",
      "studio-chat-model.js",
      "ss-common.js",
    ])
      assert.ok(pre.includes(name), `${route}: preloads ${name}`);
    for (const name of pre)
      assert.ok(Object.hasOwn(SHELL_ASSETS, name), `${route}: ${name} is allowlisted`);
    assert.equal(new Set(pre).size, pre.length, `${route}: no duplicate preload`);
  }
  const gallery = renderShell({ route: "gallery" });
  assert.match(
    gallery,
    /modulepreload" href="\/art-studio\/assets\/gallery-view\.js"/,
    "the page's own graph too",
  );
});

test("the chat opens its live stream at once, never chained behind the history fetch", () => {
  const chat = code("./sprite-studio-assets/studio-chat.js");
  const hist = chat.indexOf('"/api/chat/history"');
  assert.ok(hist > 0, "the history fetch exists");
  assert.doesNotMatch(chat, /\.(finally|then)\(\s*connectLive\s*\)/, "live waits on history");
  const start = chat.indexOf("export function startChat");
  const call = chat.indexOf("connectLive();", start);
  assert.ok(call > start && call < hist, "connectLive() is called before the history fetch starts");
});

test("live events that arrive before the history are held, then applied once, after it", async () => {
  const { applyEvent, createChatModel, mergeHistory } = await import(
    "./sprite-studio-assets/studio-chat-model.js"
  );
  const ctx = { tabId: "tab_1", now: 1000 };
  const model = createChatModel();
  const reply = {
    kind: "reply",
    chatId: "c1",
    linkId: "l1",
    text: "done",
    at: "2026-12-15T10:00:01Z",
  };
  const later = {
    kind: "reply",
    chatId: "c2",
    linkId: "l1",
    text: "next",
    at: "2026-12-15T10:00:02Z",
  };
  const msg = {
    kind: "message",
    chatId: "c1",
    tabId: "tab_9",
    text: "hi",
    at: "2026-12-15T10:00:00Z",
  };
  // The stream delivered `reply` (also in history) and `later` (newer) while history was in flight.
  mergeHistory(model, { entries: [msg, reply], states: [] }, [reply, later], ctx);
  const rows = model.rows.map((r) => `${r.type}:${r.chatId}`);
  assert.deepEqual(
    rows,
    ["message:c1", "reply:c1", "reply:c2"],
    "history first, live after, no duplicate",
  );
  // Without a history the held events still apply, in order.
  const bare = createChatModel();
  mergeHistory(bare, null, [msg, later], ctx);
  assert.deepEqual(
    bare.rows.map((r) => r.chatId),
    ["c1", "c2"],
  );
  assert.equal(typeof applyEvent, "function");
});

test("images hydrate as they scroll into view, not all at once", async () => {
  const { hydrateImages } = await import("./sprite-studio-assets/ss-common.js");
  const observed = [];
  let cb = null;
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      cb = fn;
    }
    observe(el) {
      observed.push(el);
    }
    unobserve() {}
  };
  globalThis.SS_READY = { ok: true };
  const fetched = [];
  const img = (src) => {
    const a = { src: "", alt: "", attrs: { "data-src": src } };
    a.getAttribute = (k) => a.attrs[k] ?? null;
    a.removeAttribute = (k) => delete a.attrs[k];
    return a;
  };
  const imgs = [img("/m/1.png"), img("/m/2.png")];
  const scope = { querySelectorAll: () => imgs.filter((i) => i.attrs["data-src"]) };
  const deps = {
    fetch: async (u) => {
      fetched.push(u);
      return { ok: true, blob: async () => new Blob(["x"]) };
    },
    token: "t",
  };
  try {
    hydrateImages(scope, deps);
    await new Promise((r) => setImmediate(r));
    assert.equal(observed.length, 2, "both images are watched");
    assert.deepEqual(fetched, [], "nothing is fetched before an image is near the viewport");
    cb([{ isIntersecting: true, target: imgs[0] }]);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(fetched, ["/m/1.png"], "only the visible image is fetched");
  } finally {
    delete globalThis.IntersectionObserver;
    delete globalThis.SS_READY;
  }
});

test("the 3D runtime and model downloads are dynamic and wait until the chat has settled", async () => {
  const assets = Object.keys(SHELL_ASSETS).filter((n) => n.endsWith(".js"));
  assert.ok(assets.length > 20, "the asset list is enumerated");
  for (const name of assets)
    assert.doesNotMatch(
      code(`./sprite-studio-assets/${name}`),
      /^\s*import\b[^;(]*from\s+["']three/m,
      `${name}: static three`,
    );
  assert.match(
    code("./sprite-studio-assets/model-runtime.js"),
    /deps\.afterChat \?\? afterChat/,
    "defaults to the gate",
  );
  const { ensureRuntime } = await import("./sprite-studio-assets/model-runtime.js");
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const calls = [];
  const deps = {
    afterChat: () => gate,
    apiFetch: async (u) => {
      calls.push(u);
      return { state: "ready" };
    },
    load: async () => {
      calls.push("three");
      return { three: {}, addons: {} };
    },
  };
  const run = ensureRuntime([], { deps });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    calls,
    [],
    "no runtime status, fetch or three.js import before the chat settles",
  );
  release();
  assert.equal((await run).ok, true);
  assert.deepEqual(calls.at(-1), "three", "three.js loads after the gate opens");
  const chars = code("../studio-plugins/characters/client/main.js");
  assert.doesNotMatch(
    chars,
    /^\s*import\b[^;(]*from\s+["']\.\/viewer\.js/m,
    "the viewer is not a static import",
  );
  const wait = chars.indexOf("SS_CHAT_SETTLED");
  assert.ok(
    wait > 0 && wait < chars.indexOf('import("./viewer.js")'),
    "the Characters preview waits for the chat",
  );
  const chat = code("./sprite-studio-assets/studio-chat.js");
  assert.match(chat, /SS_CHAT_SETTLE\?\.\(\)/, "the chat settles the gate");
  for (const route of ROUTES)
    assert.match(
      renderShell({ route }),
      /SS_CHAT_SETTLED\s*=\s*new Promise/,
      `${route}: the shell defines the gate`,
    );
});
