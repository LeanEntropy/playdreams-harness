import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initialState,
  isUiEvent,
  reduce,
  snapshot,
} from "../sprite-studio-assets/studio-reducer.js";
import { ACTIONS, invoke, toolsFor } from "./action-registry.mjs";
import { createLinkClient } from "./link-client.mjs";
import { httpRequest, openLive, pageHeaders, serveRoutes, waitFor } from "./studio-testkit.mjs";

const UI = ["studio_navigate", "studio_select", "studio_filter", "studio_set_view"];

/** Live routes whose invoke is the real registry with the hub as its dep, plus one link's tools. */
async function setup() {
  let s = null;
  s = await serveRoutes({ invoke: (n, a, m) => invoke(n, a, m, { deps: { hub: s.hub } }) });
  const link = createLinkClient({
    port: s.port,
    token: s.ctx.token,
    generation: s.ctx.generation,
    link: { linkId: "lnk_ui", pid: process.pid },
  });
  await link.register();
  const tools = Object.fromEntries(
    toolsFor({ forward: (n, a, m) => link.action(n, a, m) }).map((t) => [t.name, t]),
  );
  const focus = (tabId) =>
    httpRequest(s.port, {
      method: "POST",
      path: "/api/focus",
      headers: pageHeaders(s),
      body: { tabId },
    });
  const stop = async () => {
    link.stop();
    await s.close();
  };
  return { s, tools, focus, stop };
}

const uiEvents = (live) => live.events.filter((e) => e.event === "ui");

/**
 * A stand-in page: applies ui events through the reducer and answers state-request from it. The hub
 * resolves studio_state on the POST body, before its response is written, so stop() drains every
 * in-flight answer before the caller closes the server (closeAllConnections would reset it).
 */
function standInPage(s, live, tabId, tab) {
  let state = initialState({ tab });
  let seen = 0;
  const inflight = new Set();
  const pump = setInterval(() => {
    for (; seen < live.events.length; seen++) {
      const { event, data } = live.events[seen];
      if (event === "ui" && isUiEvent(data) && data.tabId === tabId) state = reduce(state, data);
      if (event === "state-request" && data.tabId === tabId) {
        const answer = httpRequest(s.port, {
          method: "POST",
          path: "/api/state",
          headers: pageHeaders(s),
          body: { requestId: data.requestId, tabId, ...snapshot(state) },
        }).finally(() => inflight.delete(answer));
        inflight.add(answer);
      }
    }
  }, 10);
  return {
    stop: async () => {
      clearInterval(pump);
      await Promise.all(inflight);
    },
  };
}

test("the four studio ui tools are registry entries of kind ui", () => {
  for (const n of UI) assert.equal(ACTIONS.find((a) => a.name === n)?.kind, "ui", n);
});

test("studio_navigate sends one ui event to the focused tab only", async () => {
  const { s, tools, focus, stop } = await setup();
  const a = await openLive(s, { tab: "tab_a" });
  const b = await openLive(s, { tab: "tab_b" });
  try {
    await waitFor(() => s.hub.streamCount() === 2, 2000, "two streams");
    assert.equal((await focus("tab_b")).status, 200);
    const r = await tools.studio_navigate.handler({ tab: "gallery" }, {});
    assert.ok(!r.isError, JSON.stringify(r));
    await waitFor(() => uiEvents(b).length === 1, 2000, "b's ui event");
    assert.deepEqual(uiEvents(b)[0].data, {
      type: "ui",
      action: "studio_navigate",
      args: { tab: "gallery" },
      tabId: "tab_b",
    });
    assert.equal(uiEvents(a).length, 0, "the unfocused tab gets nothing");

    // With tab_id, it goes to that tab, whatever has focus.
    await tools.studio_navigate.handler({ tab: "sprites", tab_id: "tab_a" }, {});
    await waitFor(() => uiEvents(a).length === 1, 2000, "a's ui event");
    assert.equal(uiEvents(a)[0].data.tabId, "tab_a");
    assert.equal(uiEvents(b).length, 1);

    const gone = await tools.studio_navigate.handler({ tab: "gallery", tab_id: "tab_zz" }, {});
    assert.equal(gone.isError, true);
    assert.match(gone.content[0].text, /tab_zz|no such tab|not open/i);
  } finally {
    a.close();
    b.close();
    await stop();
  }
});

test("studio_navigate with no open tab is an error, never a silent success", async () => {
  const { tools, stop } = await setup();
  try {
    const r = await tools.studio_navigate.handler({ tab: "gallery" }, {});
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /studio_open/);
  } finally {
    await stop();
  }
});

test("studio_filter with an unknown facet is a schema error", async () => {
  await assert.rejects(
    invoke("studio_filter", { colour: "red" }, { via: "mcp" }, { deps: {} }),
    (e) => e.status === 400 && e.code === "BAD_ARGS" && /colour/.test(e.message),
  );
  await assert.rejects(
    invoke("studio_filter", { location: "attic" }, { via: "mcp" }, { deps: {} }),
    (e) => e.code === "BAD_ARGS",
  );
  await assert.rejects(
    invoke("studio_set_view", { zoom: 3 }, { via: "mcp" }, { deps: {} }),
    (e) => e.code === "BAD_ARGS",
  );
  const { tools, stop } = await setup();
  try {
    const r = await tools.studio_filter.handler({ colour: "red" }, {});
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /colour/);
  } finally {
    await stop();
  }
});

test("studio_filter validates the facets of its tab: an Images facet passes on images, not on gallery", async () => {
  const sent = [];
  const hub = {
    focusedTab: () => "tab_1",
    hasTab: () => true,
    sendTo: (_t, _e, d) => sent.push(d),
  };
  const run = (args) => invoke("studio_filter", args, { via: "mcp" }, { deps: { hub } });
  const ok = await run({ tab: "images", subject: "goblin", approved: "yes", model: "flux" });
  assert.deepEqual(ok.args, { tab: "images", subject: "goblin", approved: "yes", model: "flux" });
  await assert.rejects(run({ tab: "gallery", subject: "goblin" }), (e) => {
    assert.equal(e.code, "BAD_ARGS");
    assert.match(e.message, /subject/);
    return true;
  });
  await assert.rejects(run({ tab: "images", location: "build" }), (e) => e.code === "BAD_ARGS");
  // With no tab the facets must all fit one tab's vocabulary; a mix of both is refused.
  await assert.rejects(run({ subject: "goblin", location: "build" }), (e) => e.code === "BAD_ARGS");
  await assert.rejects(run({ tab: "images", approved: "maybe" }), (e) => e.code === "BAD_ARGS");
  assert.deepEqual((await run({ kind: "sprite" })).args, { kind: "sprite" }, "gallery as before");
  assert.equal(sent.length, 2, "a refused filter sends nothing");
});

test("studio_filter takes the four categories; a legacy location maps to its category", async () => {
  const sent = [];
  const hub = {
    focusedTab: () => "tab_1",
    hasTab: () => true,
    sendTo: (_t, _e, d) => sent.push(d),
  };
  const run = (args) => invoke("studio_filter", args, { via: "mcp" }, { deps: { hub } });
  assert.deepEqual((await run({ category: "game" })).args, { category: "game" });
  assert.deepEqual((await run({ category: "progress" })).args, { category: "progress" });
  assert.deepEqual((await run({ location: "build" })).args, { category: "game" });
  assert.deepEqual((await run({ tab: "gallery", location: "wip" })).args, {
    tab: "gallery",
    category: "",
  });
  assert.deepEqual((await run({ location: "build", category: "marketing" })).args, {
    category: "marketing",
  });
  await assert.rejects(run({ category: "build" }), (e) => e.code === "BAD_ARGS");
  await assert.rejects(run({ category: "wip" }), (e) => e.code === "BAD_ARGS");
  assert.equal(sent.length, 5);
});

test("studio_state reports per-tab filters", async () => {
  const { s, tools, focus, stop } = await setup();
  const live = await openLive(s, { tab: "tab_i" });
  const page = standInPage(s, live, "tab_i", "images");
  try {
    await waitFor(() => s.hub.streamCount() === 1, 2000, "stream");
    await focus("tab_i");
    assert.ok(!(await tools.studio_filter.handler({ tab: "images", subject: "hero" }, {})).isError);
    assert.ok(!(await tools.studio_filter.handler({ tab: "gallery", kind: "sprite" }, {})).isError);
    await waitFor(() => uiEvents(live).length === 2, 2000, "two ui events");
    const r = await tools.studio_state.handler({}, {});
    const st = r.tabs[0].untrusted;
    assert.equal(st.tab, "images");
    assert.equal(st.filters.subject, "hero", "the focused tab's filters, by their own names");
    assert.equal(Object.hasOwn(st.filters, "kind"), false);
    assert.equal(st.filtersByTab.gallery.kind, "sprite");
    assert.equal(st.filtersByTab.images.subject, "hero");
  } finally {
    await page.stop();
    live.close();
    await stop();
  }
});

test("studio_state after studio_select lists the selection", async () => {
  const { s, tools, focus, stop } = await setup();
  const live = await openLive(s, { tab: "tab_p" });
  const page = standInPage(s, live, "tab_p", "gallery");
  try {
    await waitFor(() => s.hub.streamCount() === 1, 2000, "stream");
    await focus("tab_p");
    const sel = await tools.studio_select.handler({ ids: ["art_1", "art_2"] }, {});
    assert.ok(!sel.isError, JSON.stringify(sel));
    await tools.studio_filter.handler({ kind: "sprite" }, {});
    await waitFor(() => uiEvents(live).length === 2, 2000, "two ui events");
    const r = await tools.studio_state.handler({}, {});
    assert.equal(r.tabs.length, 1, JSON.stringify(r));
    assert.equal(r.tabs[0].tab_id, "tab_p");
    assert.deepEqual(r.tabs[0].untrusted.selection, ["art_1", "art_2"]);
    assert.equal(r.tabs[0].untrusted.filters.kind, "sprite");
    assert.equal(r.tabs[0].untrusted.tab, "gallery");
  } finally {
    await page.stop();
    live.close();
    await stop();
  }
});

test("POST /api/focus needs the page gate and a well-formed tabId", async () => {
  const { s, focus, stop } = await setup();
  try {
    const bad = await httpRequest(s.port, {
      method: "POST",
      path: "/api/focus",
      headers: pageHeaders(s, { origin: "http://evil.example" }),
      body: { tabId: "tab_a" },
    });
    assert.equal(bad.status, 403);
    assert.equal((await focus("../x")).status, 400);
  } finally {
    await stop();
  }
});

test("studio_navigate offers the characters tab", () => {
  const nav = ACTIONS.find((a) => a.name === "studio_navigate");
  assert.ok(nav.schema.properties.tab.enum.includes("characters"));
  assert.match(nav.description, /\bcharacters\b/);
});

test("the 3D tab has a chat path: studio_navigate models reaches the page, and the tools name it", async () => {
  const nav = ACTIONS.find((a) => a.name === "studio_navigate");
  assert.ok(nav.schema.properties.tab.enum.includes("models"));
  assert.match(nav.description, /models \(3D models only\)/);
  const filt = ACTIONS.find((a) => a.name === "studio_filter");
  assert.ok(filt.schema.properties.tab.enum.includes("models"));
  const { s, tools, focus, stop } = await setup();
  const a = await openLive(s, { tab: "tab_a" });
  try {
    await waitFor(() => s.hub.streamCount() === 1, 2000, "one stream");
    assert.equal((await focus("tab_a")).status, 200);
    const r = await tools.studio_navigate.handler({ tab: "models" }, {});
    assert.ok(!r.isError, JSON.stringify(r));
    await waitFor(() => uiEvents(a).length === 1, 2000, "the ui event");
    assert.deepEqual(uiEvents(a)[0].data.args, { tab: "models" });
    const kind = await tools.studio_filter.handler({ tab: "models", kind: "image" }, {});
    assert.equal(kind.isError, true, "kind is pinned on the 3D tab");
  } finally {
    a.close();
    await stop();
  }
});
