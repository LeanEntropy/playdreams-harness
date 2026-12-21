// Link keys: each link process sends its own random key K on register. The host keeps only
// sha256(K) per linkId, on disk beside messages.jsonl, so the binding survives a takeover. The first
// register binds a linkId; every later one (re-register or after a takeover) must present K, so a
// squatter holding the shared token cannot take a known linkId or the messages held for it.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createLinkClient } from "./link-client.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { studioPaths } from "./studio-paths.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  pageHeaders,
  postChat,
} from "./studio-testkit.mjs";

const hashOf = (k) => createHash("sha256").update(k).digest("hex");
const as = (x) => ({ port: x.port, ctx: x.ctx });

function host(root, generation, { alive = () => true, logs = [] } = {}) {
  return createStudioApp({
    root,
    generation,
    hostLinkId: `lnk_h${generation}`,
    storeDeps: ignoredStoreDeps,
    isAlive: alive,
    emit: (m) => logs.push(JSON.stringify(m)),
  });
}
const client = (x, linkId, key, pid = 4242) =>
  createLinkClient({
    port: x.port,
    token: x.ctx.token,
    generation: x.ctx.generation,
    link: { linkId, pid, client: "claude-code", channel: false },
    key,
    pollTimeoutMs: 1,
  });
const rawRegister = (x, linkId, key) =>
  httpRequest(x.port, {
    method: "POST",
    path: "/api/link/register",
    headers: pageHeaders(as(x)),
    body: { linkId, pid: 9, client: "squatter", ...(key ? { key } : {}) },
  });

test("after a takeover a squatter without K gets 403; the held message waits for the real link", async () => {
  const root = makeProject();
  const K = randomBytes(32).toString("hex");
  const a = await host(root, 1);
  const real = client(a, "lnk_c", K);
  await real.register();
  const posted = await postChat(as(a), { tabId: "t", text: "for c", linkId: "lnk_c" });
  real.stop();
  await a.close();

  const b = await host(root, 2);
  try {
    for (const key of [undefined, randomBytes(32).toString("hex")]) {
      const r = await rawRegister(b, "lnk_c", key);
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.code, "BAD_LINK_KEY");
    }
    assert.equal(b.hub.has("lnk_c"), false, "the squatter never registered");
    const held = b.store.get(posted.json.chatId);
    assert.equal(held.state, "queued");
    assert.equal(held.held?.linkId, "lnk_c", "still held for its old target");
    const back = client(b, "lnk_c", K);
    await back.register();
    const first = await back.chat("read", {});
    const second = await back.chat("read", {});
    assert.deepEqual(
      [...first.messages, ...second.messages].map((m) => m.text),
      ["for c"],
      "exactly once, to the link that proved K",
    );
    back.stop();
  } finally {
    await b.close();
  }
});

test("a known linkId on the same host also needs K; a new one binds on first register", async () => {
  const root = makeProject();
  const a = await host(root, 1);
  try {
    const K = randomBytes(32).toString("hex");
    const c = client(a, "lnk_c", K);
    await c.register();
    assert.equal((await rawRegister(a, "lnk_c")).status, 403);
    assert.equal((await rawRegister(a, "lnk_c", "z".repeat(10))).status, 400, "a malformed key");
    await c.register(); // the real link re-registers with K
    assert.equal((await rawRegister(a, "lnk_new", randomBytes(32).toString("hex"))).status, 200);
    c.stop();
  } finally {
    await a.close();
  }
});

test("K and its hash are in no tool result or log; the key file holds hashes only", async () => {
  const root = makeProject();
  const logs = [];
  const a = await host(root, 1, { logs });
  const K = randomBytes(32).toString("hex");
  const c = client(a, "lnk_c", K);
  try {
    const reg = await c.register();
    const read = await c.chat("read", {});
    const poll = await c.poll();
    const action = await c.action("studio_state", {}).catch((e) => ({ code: e.code }));
    const file = readFileSync(studioPaths(root).linkKeys, "utf8");
    assert.ok(file.includes(hashOf(K)), "the binding is the hash");
    const out = [reg, read, poll, action, a.hub.list()].map((v) => JSON.stringify(v));
    for (const text of [...out, ...logs]) {
      assert.ok(!text.includes(K), "K leaked");
      assert.ok(!text.includes(hashOf(K)), "the hash leaked");
    }
    const walk = (d) =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
      );
    for (const f of walk(root)) assert.ok(!readFileSync(f, "latin1").includes(K), `${f} holds K`);
  } finally {
    c.stop();
    await a.close();
  }
});

test("a link's register and poll answers list only that link, not the others' ids", async () => {
  const root = makeProject();
  const a = await host(root, 1);
  const x = client(a, "lnk_x");
  const y = client(a, "lnk_y");
  try {
    await x.register();
    const r = await y.register();
    assert.deepEqual(
      r.links.map((l) => l.linkId),
      ["lnk_y"],
    );
    assert.equal(r.linkCount, 2);
    const p = await y.poll();
    assert.deepEqual(
      p.links.map((l) => l.linkId),
      ["lnk_y"],
    );
  } finally {
    x.stop();
    y.stop();
    await a.close();
  }
});

test("bindings of dead pids with no open messages are pruned; an open message keeps one", async () => {
  const root = makeProject();
  const alive = new Set([1, 2]);
  const a = await host(root, 1, { alive: (p) => alive.has(p) });
  try {
    const one = client(a, "lnk_one", undefined, 1);
    const two = client(a, "lnk_two", undefined, 2);
    await one.register();
    await two.register();
    await postChat(as(a), { tabId: "t", text: "open", linkId: "lnk_two" });
    one.stop();
    two.stop();
    a.hub.unregister("lnk_one");
    a.hub.unregister("lnk_two");
    alive.clear();
    await client(a, "lnk_three", undefined, 3).register();
    const kept = Object.keys(JSON.parse(readFileSync(studioPaths(root).linkKeys, "utf8")));
    assert.deepEqual(kept.sort(), ["lnk_three", "lnk_two"]);
  } finally {
    await a.close();
  }
});
