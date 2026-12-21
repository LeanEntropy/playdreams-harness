// "Work on this" image threads, end to end through the studio host app: the one resolver (a
// Gallery-only hand-authored PNG is imported once), server-stamped thread identity (answers
// inherit their question's thread), reply `images` validation, and per-thread history pages that
// survive more than 100 unrelated entries and a reload. Mock everything: no provider, no spend.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordArt } from "../art-registry-record.mjs";
import { encodePng } from "../png-codec.mjs";
import { listImages } from "../sprite-studio-collection.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { channelFrame } from "./channel.mjs";
import { createStudioApp } from "./studio-app.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  openLive,
  pageHeaders,
  waitFor,
} from "./studio-testkit.mjs";

const png = (v) => encodePng({ width: 4, height: 4, data: Buffer.alloc(64, v) });

async function app() {
  const root = makeProject();
  const a = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
  });
  a.hub.register({ linkId: "lnk_jen", pid: process.pid, client: "claude-code", channel: true });
  const s = { port: a.port, ctx: a.ctx };
  const req = (method, path, body) =>
    httpRequest(a.port, { method, path, headers: pageHeaders(s), body });
  const workOn = (args) => req("POST", "/api/action/studio_work_on", args);
  const chat = (body) => req("POST", "/api/chat", { tabId: "tab_1", ...body });
  const delivered = async () => (await a.hub.poll("lnk_jen", 0).promise) ?? [];
  return { root, a, req, workOn, chat, delivered };
}

/** A hand-authored PNG the Gallery knows and the collection does not. */
function handAuthored(root, name, v) {
  mkdirSync(join(root, "art"), { recursive: true });
  writeFileSync(join(root, "art", name), png(v));
  return recordArt(root, { files: [join(root, "art", name)], origin: "hand-authored" }).artId;
}

/** A file brought into the collection through Work on this → the action's result. */
async function imported(t, name, v) {
  handAuthored(t.root, name, v);
  return (await t.workOn({ path: `art/${name}` })).json.result;
}

/** A collection image standing in for a session's generated output (no provider is called). */
const madeImage = async (t, v) => (await imported(t, `made-${v}.png`, v)).imageId;

test("Work on this on a Gallery-only image imports it once; a second click reuses id and thread", async () => {
  const t = await app();
  try {
    const artId = handAuthored(t.root, "rock.png", 120);
    assert.ok(artId, "the registry knows the file");
    const first = await t.workOn({ art_id: artId });
    assert.equal(first.status, 200, first.text);
    const r1 = first.json.result;
    assert.match(r1.imageId, /^i-\d{3,6}$/);
    assert.match(r1.threadId, /^th_[a-f0-9]{12}$/);
    assert.equal(r1.imported, true);
    assert.equal(r1.created, true);
    const r2 = (await t.workOn({ art_id: artId })).json.result;
    assert.deepEqual(
      { imageId: r2.imageId, threadId: r2.threadId, imported: r2.imported, created: r2.created },
      { imageId: r1.imageId, threadId: r1.threadId, imported: false, created: false },
    );
    // The same file named by path, and by its new collection id, resolve to the same thread too.
    assert.equal((await t.workOn({ path: "art/rock.png" })).json.result.threadId, r1.threadId);
    assert.equal((await t.workOn({ image_id: r1.imageId })).json.result.threadId, r1.threadId);
    const images = listImages(storeRoot(t.root)).images;
    assert.equal(images.length, 1, "imported exactly once");
    assert.equal(images[0].origin, "registry-import");
    assert.deepEqual(
      { artId: images[0].provenance.artId, path: images[0].provenance.path },
      { artId, path: "art/rock.png" },
    );
    const two = await t.workOn({ art_id: artId, image_id: r1.imageId });
    assert.equal(two.status, 400, "exactly one selector");
  } finally {
    await t.a.close();
  }
});

test("a thread message is stamped by the server: Jen gets threadId and imageId; a conflicting client imageId is rejected", async () => {
  const t = await app();
  try {
    const a = await imported(t, "a.png", 1);
    const b = await imported(t, "b.png", 2);
    const ok = await t.chat({ text: "make it bluer", threadId: a.threadId });
    assert.equal(ok.status, 200, ok.text);
    const [msg] = await t.delivered();
    assert.equal(msg.threadId, a.threadId);
    assert.equal(msg.imageId, a.imageId, "the image comes from the thread record");
    const meta = channelFrame(msg).params.meta;
    assert.equal(meta.thread_id, a.threadId);
    assert.equal(meta.image_id, a.imageId);
    // The client may repeat the thread's own image, never another one, and never a bare image.
    const clash = await t.chat({ text: "x", threadId: a.threadId, imageId: b.imageId });
    assert.equal(clash.status, 409);
    assert.equal(clash.json.code, "THREAD_MISMATCH");
    const bare = await t.chat({ text: "x", imageId: a.imageId });
    assert.equal(bare.status, 400);
    assert.equal(bare.json.code, "BAD_THREAD");
    const unknown = await t.chat({ text: "x", threadId: "th_000000000000" });
    assert.equal(unknown.status, 404);
    assert.deepEqual(await t.delivered(), [], "a refused message reaches nobody");
  } finally {
    await t.a.close();
  }
});

test("a question in image A's thread answered while B's thread is open reaches Jen as A", async () => {
  const t = await app();
  try {
    const a = await imported(t, "a.png", 1);
    const b = await imported(t, "b.png", 2);
    await t.chat({ text: "variations?", threadId: a.threadId });
    const [q] = await t.delivered();
    const { askId } = t.a.store.ask("lnk_jen", {
      chatId: q.chatId,
      question: "How many?",
      options: ["3", "5"],
    });
    // The browser has B's thread open: a client that tags the answer with B is refused...
    const wrong = await t.chat({ text: "3", askId, threadId: b.threadId });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.json.code, "THREAD_MISMATCH");
    // ...and the plain answer (the page never adds the open view) inherits A from the question.
    const ans = await t.chat({ text: "3", askId });
    assert.equal(ans.status, 200, ans.text);
    const [got] = await t.delivered();
    assert.equal(got.text, "3");
    assert.equal(got.threadId, a.threadId);
    assert.equal(got.imageId, a.imageId);
    const read = t.a.store.read("lnk_jen");
    assert.deepEqual(
      read.messages.map((r) => [r.text, r.thread_id, r.image_id]),
      [["3", a.threadId, a.imageId]],
      "chat_read (no channel) carries the same identity",
    );
    const hist = (await t.req("GET", `/api/chat/history?thread=${a.threadId}`)).json;
    assert.deepEqual(
      hist.entries.map((e) => e.kind),
      ["message", "ask", "message"],
      "question and answer are both in A's thread",
    );
    const histB = (await t.req("GET", `/api/chat/history?thread=${b.threadId}`)).json;
    assert.equal(histB.entries.length, 0);
  } finally {
    await t.a.close();
  }
});

test("reply images: i-NNN of existing records only; a batch of 3 posts 3 cards that survive a reload", async () => {
  const t = await app();
  try {
    const a = await imported(t, "a.png", 1);
    const outs = [await madeImage(t, 11), await madeImage(t, 12), await madeImage(t, 13)];
    await t.chat({ text: "three variations", threadId: a.threadId });
    const [m] = await t.delivered();
    const reply = (images) =>
      t.a.store.reply("lnk_jen", { chatId: m.chatId, text: "here", images });
    assert.throws(() => reply(["hero-01"]), { code: "BAD_IMAGES" }, "a registry-style id");
    assert.throws(() => reply(["i-999"]), { code: "BAD_IMAGES" }, "no such record");
    assert.throws(() => reply("i-001"), { code: "BAD_IMAGES" }, "not a list");
    reply(outs);
    const page = (await t.req("GET", `/api/chat/history?thread=${a.threadId}`)).json;
    const card = page.entries.find((e) => e.kind === "reply");
    assert.deepEqual(card.images, outs);
    assert.equal(card.threadId, a.threadId);
    assert.equal(card.imageId, a.imageId);
    // Each card's own Work on this opens that child's thread.
    const child = (await t.workOn({ image_id: outs[1] })).json.result;
    assert.equal(child.imageId, outs[1]);
    assert.notEqual(child.threadId, a.threadId);
    // The main chat's global stream carries the same tagged reply.
    const global = (await t.req("GET", "/api/chat/history")).json;
    assert.deepEqual(global.entries.find((e) => e.kind === "reply").images, outs);
  } finally {
    await t.a.close();
  }
});

test("thread history pages by cursor, independent of the global last-100 window, across a reload", async () => {
  const t = await app();
  let root;
  try {
    root = t.root;
    const a = await imported(t, "a.png", 1);
    for (let i = 0; i < 60; i++) await t.chat({ text: `thread ${i}`, threadId: a.threadId });
    for (let i = 0; i < 130; i++) await t.chat({ text: `noise ${i}` });
    const global = (await t.req("GET", "/api/chat/history")).json;
    assert.ok(
      global.entries.every((e) => !e.threadId),
      "the global window lost the thread entirely",
    );
    const bad = await t.req("GET", `/api/chat/history?thread=${a.threadId}&before=x`);
    assert.equal(bad.status, 400);
  } finally {
    await t.a.close();
  }
  // A new host over the same files stands in for a reload: the thread reads back whole, by page.
  const b = await createStudioApp({
    root,
    generation: 2,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
  });
  try {
    const s = { port: b.port, ctx: b.ctx };
    const get = async (q) =>
      (await httpRequest(b.port, { path: `/api/chat/history?${q}`, headers: pageHeaders(s) })).json;
    const threadId = (await b.invoke("studio_work_on", { path: "art/a.png" }, { via: "ui" }))
      .threadId;
    const p1 = await get(`thread=${threadId}&limit=25`);
    assert.equal(p1.total, 60);
    assert.deepEqual(
      p1.entries.map((e) => e.text),
      Array.from({ length: 25 }, (_, i) => `thread ${35 + i}`),
    );
    const seen = [...p1.entries];
    let cursor = p1.nextCursor;
    while (cursor !== null) {
      const p = await get(`thread=${threadId}&limit=25&before=${cursor}`);
      seen.unshift(...p.entries);
      cursor = p.nextCursor;
    }
    assert.deepEqual(
      seen.map((e) => e.text),
      Array.from({ length: 60 }, (_, i) => `thread ${i}`),
    );
    assert.ok(seen.every((e) => e.threadId === threadId));
  } finally {
    await b.close();
  }
});

test("a session's studio_work_on opens the thread in the artist's tab; no session still queues with the thread", async () => {
  const t = await app();
  const live = await openLive({ port: t.a.port, ctx: t.a.ctx }, { tab: "tab_1" });
  try {
    await waitFor(() => t.a.hub.hasTab("tab_1"), 5000, "tab");
    handAuthored(t.root, "a.png", 1);
    const r = await t.a.invoke("studio_work_on", { path: "art/a.png" }, { via: "mcp" });
    assert.equal(r.shownIn, "tab_1");
    await waitFor(() => live.events.some((e) => e.data?.action === "studio_work_on"), 5000, "ui");
    const ev = live.events.find((e) => e.data?.action === "studio_work_on").data;
    assert.deepEqual(ev.args, { imageId: r.imageId, threadId: r.threadId });
    await assert.rejects(
      t.a.invoke("studio_work_on", { image_id: r.imageId, path: "art/a.png" }, { via: "mcp" }),
      { code: "BAD_ARGS" },
    );
    t.a.hub.unregister("lnk_jen");
    t.a.hub.unregister("lnk_host");
    const q = await t.chat({ text: "later", threadId: r.threadId });
    assert.equal(q.json.state, "queued", "no session: the message waits");
    assert.equal(t.a.store.get(q.json.chatId).imageId, r.imageId);
  } finally {
    live.close();
    await t.a.close();
  }
});
