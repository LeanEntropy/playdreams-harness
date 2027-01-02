import assert from "node:assert/strict";
import { test } from "node:test";
import { startServer } from "./server.mjs";
import { inProcessWorkerFactory } from "./studio-app.mjs";
import { ignoredStoreDeps, makeProject, rpcPipes, waitFor } from "./studio-testkit.mjs";

// The page side of studio_open, run against the real studio host: the shell's own inline bootstrap
// script (taken from the served HTML) and the page's ss-common.js fetch helpers, over stubbed
// browser globals. No browser opens: the opener only records the URL.

async function serve() {
  const root = makeProject();
  const opened = [];
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: {
      spawnWorker: inProcessWorkerFactory({
        storeDeps: ignoredStoreDeps,
        opener: (u) => opened.push(u),
      }),
      intervalMs: 20,
    },
  });
  await pipes.init();
  const call = (name, args = {}) => pipes.call("tools/call", { name, arguments: args });
  await waitFor(
    async () => (await call("pd_status")).result?.structuredContent?.role === "host",
    10000,
    "host",
  );
  const stop = async () => {
    pipes.input.end();
    await srv.done;
  };
  return { call, opened, stop };
}

let n = 0;
/** Load `url` the way a fresh browser tab does: fetch the shell, run its inline bootstrap script. */
async function loadTab(url) {
  const u = new URL(url);
  const origin = u.origin;
  const store = new Map();
  const requests = [];
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.location = {
    origin,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
  };
  globalThis.history = {
    replaceState(_s, _t, next) {
      const r = new URL(next, origin);
      location.pathname = r.pathname;
      location.search = r.search;
      location.hash = r.hash;
    },
  };
  globalThis.window = globalThis;
  delete globalThis.SS_READY;
  delete globalThis.SS_PAGE;
  // A browser fetch: relative URLs resolve against the page, a POST carries Origin.
  globalThis.fetch = async (input, init = {}) => {
    const abs = new URL(input, origin).href;
    const headers = { ...(init.headers ?? {}) };
    if ((init.method ?? "GET") !== "GET") headers.Origin = origin;
    requests.push({ url: abs, headers });
    return realFetch(abs, { ...init, headers });
  };
  const html = await (await realFetch(url)).text();
  const inline = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(inline.length, 1, "the shell has one inline bootstrap module");
  await import(
    `data:text/javascript;charset=utf-8,${encodeURIComponent(`${inline[0]}\n// ${++n}`)}`
  );
  await globalThis.SS_READY; // the page's modules wait on it too (ss-common ready())
  const page = await import(`../sprite-studio-assets/ss-common.js?tab=${n}`);
  return { page, store, requests, location: globalThis.location };
}
const realFetch = globalThis.fetch;

test("studio_open's Gallery tab redeems its code and every gallery request carries the token", async () => {
  const s = await serve();
  try {
    const r = await s.call("studio_open", { route: "gallery" });
    assert.ok(!r.result.isError, JSON.stringify(r));
    assert.equal(new URL(s.opened[0]).pathname, "/art-studio/gallery");
    const tab = await loadTab(s.opened[0]);
    assert.equal(tab.location.search, "", "the code is stripped from the address bar");
    const token = globalThis.SS_PAGE.linkToken;
    assert.match(token ?? "", /^[0-9a-f]{64}$/, "the exchange gave the link token");
    assert.ok(![...tab.store.values()].includes(token), "and stored it nowhere");
    // The gallery's first two requests (gallery.js reload + loadPage).
    const facets = await tab.page.apiFetch("gallery/facets");
    assert.ok(facets.facets, JSON.stringify(facets));
    const list = await tab.page.apiFetch("gallery?limit=60&offset=0");
    assert.equal(list.ok, true);
    const api = tab.requests.filter((q) => q.url.includes("/api/art-studio/"));
    assert.equal(api.length, 2);
    for (const q of api) assert.equal(q.headers["X-Sprite-Studio-Token"], token, q.url);
  } finally {
    await s.stop();
  }
});

test("studio_open's Sprites tab works the same way", async () => {
  const s = await serve();
  try {
    await s.call("studio_open", { route: "sprites" });
    const tab = await loadTab(s.opened[0]);
    assert.equal(tab.location.pathname, "/art-studio");
    const { takes } = await tab.page.apiFetch("takes");
    assert.ok(Array.isArray(takes));
  } finally {
    await s.stop();
  }
});

test("a tab opened without a code (a bookmark, a restored tab) says it has no session and sends nothing tokenless", async () => {
  const s = await serve();
  try {
    await s.call("studio_open", {});
    const codeless = new URL(s.opened[0]);
    codeless.searchParams.delete("code");
    const tab = await loadTab(codeless.href);
    await assert.rejects(
      tab.page.apiFetch("gallery/facets"),
      (e) => e.code === "NO_SESSION" && /studio_open/.test(e.message),
    );
    await assert.rejects(
      tab.page.mediaBlobUrl("/art-studio/media/x.png"),
      (e) => e.code === "NO_SESSION",
    );
    assert.equal(tab.requests.length, 0, "no request goes out without a token");
  } finally {
    await s.stop();
  }
});

test("a used code reports ALREADY_USED, not BAD_TOKEN", async () => {
  const s = await serve();
  try {
    await s.call("studio_open", {});
    await loadTab(s.opened[0]);
    const second = await loadTab(s.opened[0]);
    await assert.rejects(second.page.apiFetch("gallery/facets"), (e) => e.code === "ALREADY_USED");
  } finally {
    await s.stop();
  }
});

// The Art Studio rename (2026-11-17): the studio moved from /sprite-studio to /art-studio.
test("an old /sprite-studio link redirects to /art-studio, keeps its code, and the session works on both prefixes", async () => {
  const s = await serve();
  try {
    await s.call("studio_open", { route: "gallery" });
    const fresh = new URL(s.opened[0]);
    assert.equal(fresh.pathname, "/art-studio/gallery");
    const old = new URL(fresh.href);
    old.pathname = "/sprite-studio/gallery";
    const hop = await realFetch(old.href, { redirect: "manual" });
    assert.equal(hop.status, 301);
    const to = new URL(hop.headers.get("location"), fresh.origin);
    assert.equal(to.pathname, "/art-studio/gallery");
    assert.equal(to.search, fresh.search, "the query (the one-time code) survives the redirect");
    // The redirected tab redeems the code and its new-prefix fetches carry the token.
    const tab = await loadTab(to.href);
    const token = globalThis.SS_PAGE.linkToken;
    assert.match(token ?? "", /^[0-9a-f]{64}$/);
    assert.ok((await tab.page.apiFetch("gallery/facets")).facets);
    // An old page's in-flight fetch to the old API prefix is aliased, gated by the same token.
    const legacyUrl = `${fresh.origin}/api/sprite-studio/gallery/facets`;
    const legacy = await realFetch(legacyUrl, { headers: { "X-Sprite-Studio-Token": token } });
    assert.equal(legacy.status, 200);
    assert.equal((await realFetch(legacyUrl)).status, 403, "the alias is gated like the new path");
  } finally {
    await s.stop();
  }
});

test("the studio host's / lands on Images under /art-studio", async () => {
  const s = await serve();
  try {
    await s.call("studio_open", {});
    const origin = new URL(s.opened[0]).origin;
    assert.equal(new URL(s.opened[0]).pathname, "/art-studio/gallery", "studio_open's default");
    const res = await realFetch(`${origin}/`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/art-studio/gallery");
  } finally {
    await s.stop();
  }
});
