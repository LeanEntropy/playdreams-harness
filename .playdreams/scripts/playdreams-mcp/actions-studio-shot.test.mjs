// studio_screenshot (Phase 3) against a real studio app: the page-composed scopes travel as a
// capture-request to one tab and come back over POST /api/capture; full is one fake Chrome whose
// profile lives in the project and is removed. No real browser; no secret in any result.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fakeChrome } from "../lib/fake-cdp-chrome.mjs";
import { encodePng } from "../png-codec.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { createStudioApp } from "./studio-app.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  openLive,
  pageHeaders,
  waitFor,
} from "./studio-testkit.mjs";

const png = encodePng({ width: 4, height: 3, data: new Uint8Array(48).fill(200) });
const rel = (root, p) => relative(root, p).replaceAll("\\", "/");
const answer = (s, body) =>
  httpRequest(s.port, { method: "POST", path: "/api/capture", headers: pageHeaders(s), body });

async function app(over = {}) {
  const root = makeProject();
  const a = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
    ...over,
  });
  return { root, a, s: { port: a.port, ctx: a.ctx } };
}

test("viewport: the focused tab composes the PNG and the host writes it under screenshots/studio", async () => {
  const { root, a, s } = await app();
  const live = await openLive(s, { tab: "tab_a" });
  try {
    await waitFor(() => a.hub.hasTab("tab_a"), 5000, "tab stream");
    const pending = a.invoke("studio_screenshot", { scope: "viewport" }, { via: "mcp" });
    await waitFor(() => live.events.some((e) => e.event === "capture-request"), 5000, "request");
    const ask = live.events.find((e) => e.event === "capture-request").data;
    assert.equal(ask.tabId, "tab_a");
    assert.equal(ask.scope, "viewport");
    const bad = await answer(s, { requestId: ask.requestId, tabId: "tab_a", png: "aGVsbG8=" });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, "BAD_PNG");
    const other = await answer(s, {
      requestId: ask.requestId,
      tabId: "tab_b",
      png: png.toString("base64"),
    });
    assert.equal(other.json.matched, false, "another tab cannot answer this tab's request");
    const good = await answer(s, {
      requestId: ask.requestId,
      tabId: "tab_a",
      png: png.toString("base64"),
      viewport: { w: 800, h: 600, dpr: 1 },
    });
    assert.equal(good.json.matched, true);
    const r = await pending;
    assert.equal(r.via, "page");
    assert.equal(r.width, 4);
    assert.match(rel(root, r.pngPath), /^\.playdreams\/var\/screenshots\/studio\/viewport-/);
    assert.ok(existsSync(r.pngPath));
    assert.ok(!JSON.stringify(r).includes(a.ctx.token));
  } finally {
    live.close();
    await a.close();
  }
});

test("POST /api/capture needs the page gate, and element needs a selector", async () => {
  const { a, s } = await app();
  try {
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/capture",
      headers: { ...pageHeaders(s), "x-sprite-studio-token": "x" },
      body: {},
    });
    assert.equal(r.status, 403);
    await assert.rejects(a.invoke("studio_screenshot", { scope: "viewport" }, { via: "mcp" }), {
      code: "NO_TAB",
    });
    await assert.rejects(a.invoke("studio_screenshot", { scope: "element" }, { via: "mcp" }), {
      code: "BAD_ARGS",
    });
  } finally {
    await a.close();
  }
});

test("full: one fake Chrome, the profile under var/tmp/studio-chrome and removed, the token only in the fragment", async () => {
  const fake = fakeChrome({ png });
  const { root, a } = await app({ chrome: fake });
  try {
    const r = await a.invoke("studio_screenshot", { scope: "full" }, { via: "mcp" });
    assert.equal(r.via, "chrome", JSON.stringify(r));
    assert.match(rel(root, r.pngPath), /^\.playdreams\/var\/screenshots\/studio\/full-/);
    assert.equal(fake.profiles.length, 1);
    assert.equal(rel(root, dirname(fake.profiles[0])), ".playdreams/var/tmp/studio-chrome");
    assert.ok(!existsSync(fake.profiles[0]));
    assert.deepEqual(readdirSync(join(root, ".playdreams/var/tmp/studio-chrome")), []);
    const nav = fake.calls.find((c) => c.method === "Page.navigate").params.url;
    assert.equal(nav, `http://127.0.0.1:${a.port}/art-studio#t=${a.ctx.token}`);
    assert.ok(!JSON.stringify(r).includes(a.ctx.token));
  } finally {
    await a.close();
  }
});

test("a capture request goes to one tab only and times out to { timedOut }", async () => {
  const hub = createLinkHub();
  const writes = [];
  hub.addStream({ write: (f) => writes.push(f), end() {} }, "tab_x");
  assert.deepEqual(await hub.requestCapture("tab_y", {}), { noTab: true });
  assert.deepEqual(await hub.requestCapture("tab_x", { kind: "shot" }, 20), { timedOut: true });
  assert.match(writes[0], /^event: capture-request\n/);
  hub.close();
});
