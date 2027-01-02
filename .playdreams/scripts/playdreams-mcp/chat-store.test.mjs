import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createChatFiles } from "./chat-files.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { LINK_SECRET_HEADER } from "./live-stream.mjs";
import { studioPaths } from "./studio-paths.mjs";
import {
  httpRequest,
  makeProject,
  openLive,
  pageHeaders,
  postChat,
  serveRoutes,
  waitFor,
} from "./studio-testkit.mjs";

const memFiles = () => {
  const f = { transcript: [], messages: [], indexes: [] };
  f.appendTranscript = (r) => f.transcript.push(r);
  f.appendMessage = (r) => f.messages.push(r);
  f.writeIndex = (i) => f.indexes.push(i);
  f.tail = () => f.transcript.slice();
  return f;
};

/** A hub + store on an injected clock. `links` = [[linkId, { pid, session }]]. */
function setup(links = [], { files = memFiles(), alive = () => true } = {}) {
  const clock = { t: 1_000_000 };
  const now = () => clock.t;
  let store = null;
  const hub = createLinkHub({ now, onChange: () => store?.linksChanged() });
  store = createChatStore({ hub, hostLinkId: "lnk_host", now, files, isAlive: alive });
  for (const [linkId, o = {}] of links)
    hub.register({ linkId, pid: o.pid ?? 100, client: "codex-mcp-client", ...o });
  const readTexts = (id) => store.read(id, {}).messages.map((m) => m.text);
  return { clock, hub, store, files, readTexts };
}

test("a message goes to exactly one link: the most recent reader by default, a tab pin overrides", () => {
  const { store, readTexts } = setup([["lnk_host"], ["lnk_a"], ["lnk_b"]]);
  const first = store.accept({ tabId: "t1", text: "one" });
  assert.deepEqual(
    [first.targetLinkId, first.state, first.delivery],
    ["lnk_host", "claimable", "pull"],
    "nobody read yet: the host's own process",
  );
  const toB = store.accept({ tabId: "t1", text: "to b", linkId: "lnk_b" });
  assert.equal(store.touch("lnk_b", toB.chatId).status, "ok");
  assert.equal(store.get(toB.chatId).state, "claimed", "a tool call with its chat_id claims it");
  assert.equal(store.touch("lnk_b", "chat_nope").status, "unknown");
  const r = store.accept({ tabId: "t1", text: "default" });
  assert.equal(r.targetLinkId, "lnk_b", "the most recently active link");
  const pinned = store.accept({ tabId: "t1", text: "pinned", linkId: "lnk_a" });
  assert.equal(pinned.targetLinkId, "lnk_a");
  assert.deepEqual(["lnk_host", "lnk_a", "lnk_b"].map(readTexts), [
    ["one"],
    ["pinned"],
    ["default"],
  ]);
  assert.deepEqual(readTexts("lnk_a"), [], "read once");
});

test("the inbox index names each waiting message and the session it is for", () => {
  const root = makeProject();
  const s = setup([["lnk_a"], ["lnk_b"]], { files: createChatFiles(root) });
  const { chatId } = s.store.accept({ tabId: "t", text: "for A", linkId: "lnk_a" });
  assert.deepEqual(s.store.read("lnk_b", { session: "sess-b" }).messages, []);
  const index = () => JSON.parse(readFileSync(studioPaths(root).inboxIndex, "utf8")).claimable;
  assert.deepEqual(
    index().map((m) => [m.chatId, m.targetLinkId]),
    [[chatId, "lnk_a"]],
  );
  assert.equal(s.store.read("lnk_a", { session: "sess-a" }).messages.length, 1);
  assert.deepEqual(index(), []);
});

test("chat_read returns only the calling link's messages and claims them once", async () => {
  const s = await serveRoutes();
  try {
    for (const linkId of ["lnk_a", "lnk_b"]) s.hub.register({ linkId, pid: 1, client: "other" });
    await postChat(s, { tabId: "t", text: "for a", linkId: "lnk_a" });
    await postChat(s, { tabId: "t", text: "for b", linkId: "lnk_b" });
    const read = () =>
      httpRequest(s.port, {
        method: "POST",
        path: "/api/link/lnk_a/chat/read",
        headers: pageHeaders(s, { [LINK_SECRET_HEADER]: s.hub.secretOf("lnk_a") }),
        body: {},
      });
    const [r1, r2] = await Promise.all([read(), read()]);
    assert.equal(r1.status, 200);
    const texts = [...r1.json.messages, ...r2.json.messages].map((m) => m.text);
    assert.deepEqual(texts, ["for a"]);
  } finally {
    await s.close();
  }
});

test('retargeting moves the message and the old link gets "reassigned"', () => {
  const { store, readTexts } = setup([["lnk_a"], ["lnk_b"]]);
  const { chatId } = store.accept({ tabId: "t", text: "hi", linkId: "lnk_a" });
  assert.equal(store.retarget(chatId, "lnk_b").targetLinkId, "lnk_b");
  assert.equal(store.touch("lnk_a", chatId).status, "reassigned");
  assert.equal(store.get(chatId).state, "claimable", "the old link's call has no effect");
  assert.throws(
    () => store.reply("lnk_a", { chatId, text: "late" }),
    (e) => e.code === "REASSIGNED",
  );
  assert.deepEqual(readTexts("lnk_b"), ["hi"]);
});

test("a dead link's messages are routed again", () => {
  const dead = new Set();
  const s = setup(
    [
      ["lnk_host", { pid: 1 }],
      ["lnk_a", { pid: 2 }],
    ],
    { alive: (pid) => !dead.has(pid) },
  );
  const { chatId } = s.store.accept({ tabId: "t", text: "hi", linkId: "lnk_a" });
  dead.add(2);
  s.store.tick();
  assert.equal(s.hub.has("lnk_a"), false);
  assert.equal(s.store.get(chatId).targetLinkId, "lnk_host");
  assert.deepEqual(s.readTexts("lnk_host"), ["hi"]);
});

test("chat_reply from a link that does not own the chat_id is refused", () => {
  const { store } = setup([["lnk_a"], ["lnk_b"]]);
  const { chatId } = store.accept({ tabId: "t", text: "hi", linkId: "lnk_a" });
  assert.throws(
    () => store.reply("lnk_b", { chatId, text: "mine" }),
    (e) => e.code === "NOT_OWNER" && e.status === 403,
  );
  assert.throws(
    () => store.ask("lnk_b", { chatId, question: "q", options: ["x"] }),
    (e) => e.code === "NOT_OWNER",
  );
});

test("chat_reply appends to the transcript and pushes a chat SSE event to every tab", async () => {
  const files = memFiles();
  const s = await serveRoutes({ files });
  const tabs = [await openLive(s), await openLive(s)];
  try {
    s.hub.register({ linkId: "lnk_a", pid: 1, client: "codex-mcp-client" });
    const { json } = await postChat(s, { tabId: "t", text: "hi", linkId: "lnk_a" });
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/link/lnk_a/chat/reply",
      headers: pageHeaders(s, { [LINK_SECRET_HEADER]: s.hub.secretOf("lnk_a") }),
      body: { chatId: json.chatId, text: "hello artist" },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(
      files.transcript.map((e) => [e.kind, e.text]),
      [
        ["message", "hi"],
        ["reply", "hello artist"],
      ],
    );
    for (const tab of tabs)
      await waitFor(
        () => tab.events.some((e) => e.event === "chat" && e.data.text === "hello artist"),
        3000,
        "reply on every tab",
      );
  } finally {
    for (const t of tabs) t.close();
    await s.close();
  }
});

test("rotation carries every open message into the fresh log", () => {
  const root = makeProject();
  const files = createChatFiles(root, { rotateBytes: 600 });
  const s = setup([["lnk_a", {}]], { files });
  const open = s.store.accept({ tabId: "t", text: "keep me", linkId: "lnk_a" });
  for (let i = 0; i < 8; i++)
    s.store.accept({ tabId: "t", text: `filler ${i}`.repeat(8), linkId: "lnk_a" });
  const fresh = readFileSync(studioPaths(root).messages, "utf8");
  assert.ok(fresh.includes(open.chatId), "the open message is in the current log after rotating");
});

test("chat_reply with an unknown chat_id is an error", () => {
  const { store } = setup([["lnk_a"]]);
  assert.throws(
    () => store.reply("lnk_a", { chatId: "chat_missing", text: "x" }),
    (e) => e.code === "UNKNOWN_CHAT" && e.status === 404,
  );
});

test("chat_ask renders options, and the clicked option arrives as a new message", () => {
  const { store, hub, readTexts } = setup([["lnk_host"], ["lnk_a"]]);
  const seen = [];
  hub.addStream({ write: (f) => seen.push(f), end() {} });
  const { chatId } = store.accept({ tabId: "t", text: "pick", linkId: "lnk_a" });
  readTexts("lnk_a");
  const { askId } = store.ask("lnk_a", { chatId, question: "Which?", options: ["red", "blue"] });
  const ask = seen.map((f) => JSON.parse(f.split("data: ")[1])).find((d) => d.kind === "ask");
  assert.deepEqual(ask.options, ["red", "blue"]);
  assert.equal(ask.askId, askId);
  assert.throws(
    () => store.accept({ tabId: "t", text: "green", askId }),
    (e) => e.code === "BAD_ASK",
  );
  const r = store.accept({ tabId: "t", text: "blue", askId });
  assert.equal(r.targetLinkId, "lnk_a", "the answer goes to the asking link");
  assert.deepEqual(readTexts("lnk_a"), ["blue"]);
});

test("history carries each open message's delivery state, so a reloaded page shows a claim", () => {
  const s = setup([["lnk_a", {}]]);
  const one = s.store.accept({ tabId: "t", text: "one", linkId: "lnk_a" });
  const two = s.store.accept({ tabId: "t", text: "two", linkId: "lnk_a" });
  s.store.touch("lnk_a", one.chatId);
  s.store.reply("lnk_a", { chatId: two.chatId, text: "done" });
  assert.deepEqual(s.store.history().states, [
    { chatId: one.chatId, targetLinkId: "lnk_a", state: "claimed", delivery: "pull" },
  ]);
});

test("an action call from the working session shows a step on its message — the name only", () => {
  const s = setup([
    ["lnk_a", {}],
    ["lnk_b", {}],
  ]);
  const seen = [];
  const broadcast = s.hub.broadcast.bind(s.hub);
  s.hub.broadcast = (event, data) => {
    if (data?.kind === "activity") seen.push(data);
    return broadcast(event, data);
  };
  const { chatId } = s.store.accept({ tabId: "t", text: "make it blue", linkId: "lnk_a" });
  s.store.activity("lnk_a", "art_list", undefined);
  assert.equal(seen.length, 0, "nothing is being worked on until the session claims it");
  s.store.activity("lnk_a", "art_generate_image", chatId);
  s.store.read("lnk_a");
  s.store.activity("lnk_a", "art_list", undefined);
  s.store.activity("lnk_b", "art_list", chatId);
  s.store.activity(undefined, "studio_open", undefined); // the studio CLI's own call: no session
  s.store.activity(undefined, "studio_open", "chat_nope");
  assert.deepEqual(
    seen.map(({ chatId: c, linkId, label }) => ({ c, linkId, label })),
    [
      { c: chatId, linkId: "lnk_a", label: "Generating an image" },
      { c: chatId, linkId: "lnk_a", label: "Reading the gallery" },
    ],
    "another link's call never lands on this message",
  );
  for (const e of seen)
    assert.deepEqual(Object.keys(e).sort(), ["at", "chatId", "kind", "label", "linkId"]);
  s.store.reply("lnk_a", { chatId, text: "done" });
  s.store.activity("lnk_a", "art_list", chatId);
  assert.equal(seen.length, 2, "an answered message takes no more steps");
});
