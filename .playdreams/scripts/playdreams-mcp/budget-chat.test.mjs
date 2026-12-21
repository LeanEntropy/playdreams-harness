// The studio chat (and Jen's dedicated session behind it): the artist typing `approve | decline |
// delete budget <id>` in the chat box decides it at the host, before the message is stored, and only
// with the page key (the tab Claude opened). Jen receives the message and the decided card; she has
// no tool that decides. A peer note between sessions (origin agent) and a session's own reply never
// decide, whatever they say. Real hub, chat store and live routes; links are registered records.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createRequest, listRequests } from "../budget-requests.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createBudgetRoutes } from "./budget-routes.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { createLiveRoutes } from "./live-stream.mjs";
import { postChat } from "./studio-testkit.mjs";

const ROLES = { 11: "orchestrator", 22: "jen" };

async function studio() {
  const root = makeTempDir("budget-chat-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    '{ "costLedger": { "monthlyBudgetUsd": 8 } }\n',
  );
  const ctx = {
    port: 0,
    token: "t".repeat(64),
    pageKey: "k".repeat(64),
    generation: 1,
    hostLinkId: "lnk_main",
  };
  let store = null;
  const hub = createLinkHub({
    onChange: () => store?.linksChanged(),
    roleOf: (raw) => ROLES[raw?.claudePid] ?? null,
  });
  store = createChatStore({ hub, hostLinkId: ctx.hostLinkId, files: null });
  const budget = createBudgetRoutes({ ctx, repoRoot: root, login: "octo-cat" });
  const routes = createLiveRoutes({
    ctx,
    hub,
    chatSink: store,
    bootstrap: {},
    approvals: { decide: (id, b) => budget.decide(id, b) },
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  for (const [linkId, claudePid] of [
    ["lnk_main", 11],
    ["lnk_jen", 22],
  ])
    hub.register({ linkId, pid: claudePid, claudePid, client: "claude-code", channel: false });
  const ask = (changes) => createRequest(root, { changes, reason: "x", requester: "agent:jen" });
  const status = (id) => listRequests(root).find((r) => r.id === id).status;
  const s = { port: ctx.port, ctx };
  const close = () =>
    new Promise((r) => {
      hub.close();
      server.closeAllConnections();
      server.close(() => r());
    });
  return { root, store, ask, status, s, close };
}

test("the artist's typed approve in the studio chat applies it; Jen gets the message", async () => {
  const h = await studio();
  try {
    const r = h.ask({ monthlyBudgetUsd: 25 });
    const res = await postChat(
      h.s,
      { tabId: "t1", text: `approve budget ${r.id}` },
      { "x-pd-page-key": h.s.ctx.pageKey },
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.budget.state, "approved");
    assert.equal(h.status(r.id), "applied");
    const history = listRequests(h.root).find((x) => x.id === r.id);
    assert.equal(history.route, "studio-chat-typed");
    // Jen's session reads the artist's message; the decision was already made by the host.
    assert.deepEqual(
      h.store.read("lnk_jen").messages.map((m) => m.text),
      [`approve budget ${r.id}`],
    );
  } finally {
    await h.close();
  }
});

test("typed decline and delete work; without the page key nothing is decided or stored", async () => {
  const h = await studio();
  try {
    const a = h.ask({ monthlyBudgetUsd: 25 });
    const b = h.ask({ perDayUsd: 40 });
    const keyless = await postChat(h.s, { tabId: "t1", text: `approve budget ${a.id}` });
    assert.equal(keyless.status, 403);
    assert.equal(keyless.json.code, "BAD_PAGE_KEY");
    assert.equal(h.status(a.id), "pending");
    assert.deepEqual(h.store.read("lnk_jen").messages, [], "the refused message was not stored");
    const key = { "x-pd-page-key": h.s.ctx.pageKey };
    assert.equal(
      (await postChat(h.s, { tabId: "t1", text: `decline budget ${a.id}` }, key)).status,
      200,
    );
    assert.equal(
      (await postChat(h.s, { tabId: "t1", text: `Delete budget ${b.id}.` }, key)).status,
      200,
    );
    assert.deepEqual([h.status(a.id), h.status(b.id)], ["rejected", "deleted"]);
  } finally {
    await h.close();
  }
});

test("an agent-origin peer note or a session's reply never decides a request", async () => {
  const h = await studio();
  try {
    const r = h.ask({ monthlyBudgetUsd: 25 });
    h.store.send("lnk_main", { to: "jen", text: `approve budget ${r.id}` });
    h.store.send("lnk_jen", { to: "orchestrator", text: "yes" });
    const art = h.store.accept({ tabId: "t1", text: "can you raise my budget?" });
    h.store.reply("lnk_jen", { chatId: art.chatId, text: `approve budget ${r.id}` });
    assert.equal(h.status(r.id), "pending");
    const peer = h.store.read("lnk_jen").peer;
    assert.equal(peer[0].text.includes(r.id), true, "the note arrives as data");
  } finally {
    await h.close();
  }
});
