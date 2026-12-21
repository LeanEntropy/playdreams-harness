import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LINK_SECRET_HEADER } from "./live-stream.mjs";
import { startServer } from "./server.mjs";
import { createStudioApp, inProcessWorkerFactory } from "./studio-app.mjs";
import { studioPaths } from "./studio-host.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  pageHeaders,
  postChat,
  rpcPipes,
  waitFor,
} from "./studio-testkit.mjs";

const readToken = (root) => readFileSync(studioPaths(root).linkToken, "utf8").trim();

async function serve(root, studio) {
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio,
  });
  await pipes.init();
  const status = async () =>
    (await pipes.call("tools/call", { name: "pd_status", arguments: {} })).result.structuredContent;
  const stop = async () => {
    pipes.input.end();
    await srv.done;
  };
  return { srv, pipes, status, stop };
}

function allFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...allFiles(p));
    else out.push(p);
  }
  return out;
}

test("a crashing worker is restarted and stdio tools keep answering", async () => {
  const root = makeProject({ git: true });
  const s = await serve(root, { intervalMs: 50 });
  try {
    await waitFor(async () => (await s.status()).role === "host", 15000, "host role");
    const port = (await s.status()).port;
    assert.ok(port > 0);
    await s.srv.studio.worker().terminate();
    const t0 = Date.now();
    const st = await s.status();
    assert.ok(Date.now() - t0 < 1000, "pd_status answered within 1 s");
    assert.ok(["host", "attached"].includes(st.role));
    await waitFor(
      async () => {
        const now = await s.status();
        if (now.role !== "host" || !now.port) return false;
        const ping = await httpRequest(now.port, {
          path: "/api/link/ping",
          headers: { "x-sprite-studio-token": readToken(root) },
        }).catch(() => null);
        return ping?.status === 200;
      },
      15000,
      "restarted worker answers ping",
    );
    assert.equal(s.srv.studio.status().restarts, 1);
  } finally {
    await s.stop();
  }
});

test("a second server on the same root attaches to the lock holder, never a second host", async () => {
  const root = makeProject();
  let calls = 0;
  const invoke = async () => {
    calls++;
    return { ok: true };
  };
  const factory = () => inProcessWorkerFactory({ storeDeps: ignoredStoreDeps, invoke });
  const a = await serve(root, { linkId: "lnk_a", spawnWorker: factory(), intervalMs: 20 });
  let b = null;
  try {
    await waitFor(async () => (await a.status()).role === "host", 15000, "a host");
    const token = readToken(root);
    const host = await a.status();
    // b's own worker factory must never run: the lock is held, so b attaches and writes nothing.
    let spawned = 0;
    b = await serve(root, {
      linkId: "lnk_b",
      spawnWorker: (...args) => {
        spawned++;
        return factory()(...args);
      },
      intervalMs: 20,
    });
    await waitFor(async () => (await b.status()).role === "attached", 15000, "b attached");
    const st = await b.status();
    assert.equal(st.port, host.port);
    assert.equal(st.generation, host.generation, "one host instance (nonce)");
    assert.equal(spawned, 0);
    assert.equal(readToken(root), token, "the attacher left the token alone");
    await b.pipes.call("tools/call", { name: "art_list", arguments: {} });
    assert.equal(calls, 1, "b's tool call ran in a's worker");
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test("no host file ever contains the link token or page key", async () => {
  const root = makeProject();
  const s = await serve(root, {
    spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps, opener: () => {} }),
    intervalMs: 20,
  });
  try {
    await waitFor(async () => (await s.status()).role === "host", 15000, "host");
    const opened = await s.pipes.call("tools/call", { name: "studio_open", arguments: {} });
    const status = await s.pipes.call("tools/call", { name: "pd_status", arguments: {} });
    const token = readToken(root);
    const { app } = s.srv.studio.worker();
    const pageKey = app.ctx.pageKey;
    // The host's own process is a link too: its per-link secret stays in memory.
    const linkSecret = app.hub.secretOf(app.ctx.hostLinkId);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.match(pageKey, /^[0-9a-f]{64}$/);
    assert.match(linkSecret, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify([opened, status]).includes(linkSecret), "a tool result holds it");
    const files = allFiles(studioPaths(root).dir);
    assert.ok(
      files.some((f) => f.endsWith(".json")),
      "a host json exists",
    );
    for (const f of files) {
      const raw = readFileSync(f, "utf8");
      assert.ok(!raw.includes(token), `${f} holds the link token`);
      assert.ok(!raw.includes(pageKey), `${f} holds the page key`);
      assert.ok(!raw.includes(linkSecret), `${f} holds a link secret`);
    }
  } finally {
    await s.stop();
  }
});

test("studio_open returns no code, token or key", async () => {
  const root = makeProject();
  const opened = [];
  const s = await serve(root, {
    spawnWorker: inProcessWorkerFactory({
      storeDeps: ignoredStoreDeps,
      opener: (url) => opened.push(url),
    }),
    intervalMs: 20,
  });
  try {
    await waitFor(async () => (await s.status()).role === "host", 15000, "host");
    const reply = await s.pipes.call("tools/call", { name: "studio_open", arguments: {} });
    assert.ok(!reply.result.isError, JSON.stringify(reply));
    assert.equal(opened.length, 1);
    const code = new URL(opened[0]).searchParams.get("code");
    assert.match(code, /^[0-9a-f]{64}$/);
    const raw = JSON.stringify(reply);
    const token = readToken(root);
    const pageKey = s.srv.studio.worker().app.ctx.pageKey;
    for (const secret of [code, token, pageKey]) assert.ok(!raw.includes(secret), "secret leaked");
    const sc = reply.result.structuredContent;
    assert.equal(sc.opened, true);
    assert.ok(!raw.includes("127.0.0.1"), "no URL a model could print as a link");
    // `jen`: the open-time Jen question (9f818e0f, withJenStatus); the secret scan above covers it.
    assert.deepEqual(Object.keys(sc).sort(), [
      "jen",
      "listener",
      "message",
      "next",
      "opened",
      "tab",
    ]);
  } finally {
    await s.stop();
  }
});

test("the browser opener is an argv spawn with no shell", async () => {
  const { openBrowser, openerArgv } = await import("./browser-open.mjs");
  const url = "http://127.0.0.1:1/sprite-studio?code=abc&x=1";
  assert.deepEqual(openerArgv(url, "win32"), [
    "rundll32.exe",
    ["url.dll,FileProtocolHandler", url],
  ]);
  assert.deepEqual(openerArgv(url, "darwin"), ["open", [url]]);
  assert.deepEqual(openerArgv(url, "linux"), ["xdg-open", [url]]);
  const calls = [];
  openBrowser(url, {
    platform: "linux",
    spawnImpl: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { on() {}, unref() {} };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.shell, undefined);
  assert.deepEqual(calls[0].args, [url]);
});

// Two hosts on one root, one after the other: the message log is what crosses the takeover.
// The generation argument is the host's nonce (any opaque value).
// Each link process's own key, stable across the takeover (link-keys.mjs).
const keyOf = (linkId) => createHash("sha256").update(linkId).digest("hex");
async function takeoverPair() {
  const root = makeProject();
  const app = (generation, hostLinkId) =>
    createStudioApp({ root, generation, hostLinkId, storeDeps: ignoredStoreDeps });
  const as = (x) => ({ port: x.port, ctx: x.ctx });
  // A link route sends the per-link secret of the link its path names.
  const link = (x, path, body) => {
    const s = x.hub.secretOf(/^\/api\/link\/(lnk_[^/]+)\//.exec(path)?.[1]);
    const headers = pageHeaders(as(x), s ? { [LINK_SECRET_HEADER]: s } : {});
    return httpRequest(x.port, { method: "POST", path, headers, body });
  };
  const register = (x, linkId, pid = process.pid) =>
    link(x, "/api/link/register", { linkId, pid, client: "cursor", key: keyOf(linkId) });
  return { root, app, as, link, register };
}

test("a takeover keeps unread messages", async () => {
  const { root, app, as, link, register } = await takeoverPair();
  const a = await app(1, "lnk_ha");
  await register(a, "lnk_ha");
  await register(a, "lnk_c");
  const posted = await postChat(as(a), { tabId: "t", text: "survive me", linkId: "lnk_c" });
  assert.equal(posted.json.state, "claimable");
  await a.close();

  const b = await app(2, "lnk_hb");
  try {
    const idx = JSON.parse(readFileSync(studioPaths(root).inboxIndex, "utf8"));
    assert.deepEqual(idx.claimable, [], "rebuilt at start: nothing claimable until a link is back");
    // The new host's own link registers first: the message waits for its live target.
    await register(b, "lnk_hb");
    assert.deepEqual((await link(b, "/api/link/lnk_hb/chat/read", {})).json.messages, []);
    await register(b, "lnk_c");
    const r1 = await link(b, "/api/link/lnk_c/chat/read", {});
    const r2 = await link(b, "/api/link/lnk_c/chat/read", {});
    assert.deepEqual(
      [...(r1.json.messages ?? []), ...(r2.json.messages ?? [])].map((m) => [m.chat_id, m.text]),
      [[posted.json.chatId, "survive me"]],
      "exactly once",
    );
    assert.deepEqual((await link(b, "/api/link/lnk_hb/chat/read", {})).json.messages, []);
    const reply = await link(b, "/api/link/lnk_c/chat/reply", {
      chatId: posted.json.chatId,
      text: "still here",
    });
    assert.equal(reply.status, 200, reply.text);
  } finally {
    await b.close();
  }
});

test("a takeover routes a dead target's unread message to a live link", async () => {
  const { app, as, link, register } = await takeoverPair();
  const a = await app(1, "lnk_ha");
  await register(a, "lnk_c", 2 ** 22 + 12345); // a pid that is not running
  const posted = await postChat(as(a), { tabId: "t", text: "orphan", linkId: "lnk_c" });
  await a.close();
  const b = await app(2, "lnk_hb");
  try {
    await register(b, "lnk_hb");
    const r = await link(b, "/api/link/lnk_hb/chat/read", {});
    assert.deepEqual(
      (r.json.messages ?? []).map((m) => m.chat_id),
      [posted.json.chatId],
    );
  } finally {
    await b.close();
  }
});
