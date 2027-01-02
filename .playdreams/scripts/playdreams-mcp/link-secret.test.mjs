// Per-link identity: POST /api/link/register mints a per-link secret, returned only in that
// response and kept in worker memory. Every /api/link/<id>/* route requires it, so the shared
// link token alone cannot act as another link (spend its cap, read or claim its chat, reply as it,
// steal its long-poll). Re-register needs the current secret and rotates it. Every spend is a spy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { invoke } from "./action-registry.mjs";
import { CAP_ROUTE, createApprovals, PAGE_KEY_HEADER } from "./approvals.mjs";
import { createLinkClient } from "./link-client.mjs";
import { createStudioApp } from "./studio-app.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  pageHeaders,
  postChat,
  serveRoutes,
} from "./studio-testkit.mjs";

const SECRET = "x-pd-link-secret";
const keyOf = (linkId) => createHash("sha256").update(`key:${linkId}`).digest("hex");
const PAID = {
  name: "art_fixture_paid",
  kind: "domain",
  paid: true,
  destructive: false,
  description: "a paid fixture",
  schema: { type: "object", additionalProperties: false, properties: {} },
  quote: () => ({ usd: 0.4, model: "m1", count: 1 }),
  handler: (_a, deps, meta) => {
    deps.reserve(meta.linkId);
    return { reserved: true };
  },
};

async function setup() {
  const spent = [];
  let srv = null;
  const approvals = createApprovals({ pageKey: () => srv.ctx.pageKey });
  const deps = { reserve: (id) => spent.push(id) };
  srv = await serveRoutes({
    approvals,
    invoke: (n, a, m) => invoke(n, a, m, { actions: [PAID], deps, approvals }),
  });
  // Each link process's own key (link-keys.mjs): stable per linkId here; `key: null` sends none.
  const register = (linkId, { key = keyOf(linkId) } = {}) =>
    httpRequest(srv.port, {
      method: "POST",
      path: "/api/link/register",
      headers: pageHeaders(srv),
      body: { linkId, pid: 1, client: "claude-code", ...(key ? { key } : {}) },
    });
  const as = (linkId, secret, path, body = {}, method = "POST") =>
    httpRequest(srv.port, {
      method,
      path: `/api/link/${linkId}/${path}`,
      headers: pageHeaders(srv, secret === undefined ? {} : { [SECRET]: secret }),
      body: method === "POST" ? body : undefined,
    });
  return { srv, spent, register, as };
}

test("register mints a per-link secret, only in its own response", async () => {
  const s = await setup();
  try {
    const a = await s.register("lnk_a");
    assert.equal(a.status, 200, a.text);
    assert.match(a.json.secret, /^[0-9a-f]{64}$/);
    const b = await s.register("lnk_b");
    assert.notEqual(b.json.secret, a.json.secret);
    for (const text of [JSON.stringify(s.srv.hub.list()), JSON.stringify(b.json.links)])
      assert.ok(!text.includes(a.json.secret) && !text.includes(b.json.secret), text);
    assert.ok(!JSON.stringify(b.json.link).includes(b.json.secret));
  } finally {
    await s.srv.close();
  }
});

test("the shared token with a wrong or missing per-link secret gets 403 on every link route", async () => {
  const s = await setup();
  try {
    const a = (await s.register("lnk_a")).json.secret;
    const b = (await s.register("lnk_b")).json.secret;
    const chat = await postChat(s.srv, { tabId: "t", text: "for b", linkId: "lnk_b" });
    const chatId = chat.json.chatId;
    const routes = [
      ["action/art_fixture_paid", { args: {} }, "POST"],
      ["poll?timeout=0", undefined, "GET"],
      ["chat/read", {}, "POST"],
      ["chat/touch", { chatId }, "POST"],
      ["chat/reply", { chatId, text: "as b" }, "POST"],
      ["chat/ask", { chatId, question: "q?", options: ["x", "y"] }, "POST"],
    ];
    for (const [path, body, method] of routes)
      for (const wrong of [a, undefined, "0".repeat(64)]) {
        const r = await s.as("lnk_b", wrong, path, body, method);
        assert.equal(r.status, 403, `${path} with ${wrong ? "a wrong" : "no"} secret: ${r.text}`);
        assert.equal(r.json.code, "BAD_LINK_SECRET");
      }
    const read = await s.as("lnk_b", b, "chat/read");
    assert.equal(read.status, 200, read.text);
    assert.deepEqual(
      read.json.messages.map((m) => m.text),
      ["for b"],
      "the right secret works",
    );
    assert.equal((await s.as("lnk_b", b, "poll?timeout=0", undefined, "GET")).status, 200);
  } finally {
    await s.srv.close();
  }
});

test("another link's secret cannot spend that link's cap; its own can", async () => {
  const s = await setup();
  try {
    const a = (await s.register("lnk_a")).json.secret;
    const b = (await s.register("lnk_b")).json.secret;
    const keyed = pageHeaders(s.srv, { [PAGE_KEY_HEADER]: s.srv.ctx.pageKey });
    const cap = await httpRequest(s.srv.port, {
      method: "POST",
      path: CAP_ROUTE,
      headers: keyed,
      body: { linkId: "lnk_b", usd: 1 },
    });
    assert.equal(cap.status, 200, cap.text);
    const stolen = await s.as("lnk_b", a, "action/art_fixture_paid", { args: {} });
    assert.equal(stolen.status, 403);
    assert.deepEqual(s.spent, [], "nothing reserved");
    const own = await s.as("lnk_b", b, "action/art_fixture_paid", { args: {} });
    assert.deepEqual(own.json.result, { reserved: true });
    assert.deepEqual(s.spent, ["lnk_b"]);
  } finally {
    await s.srv.close();
  }
});

test("re-register needs the link's key and rotates the secret", async () => {
  const s = await setup();
  try {
    const first = (await s.register("lnk_b")).json.secret;
    for (const key of [null, keyOf("lnk_other")]) {
      const hijack = await s.register("lnk_b", { key });
      assert.equal(hijack.status, 403, hijack.text);
      assert.equal(hijack.json.code, "BAD_LINK_KEY");
    }
    const again = await s.register("lnk_b");
    assert.equal(again.status, 200, again.text);
    assert.notEqual(again.json.secret, first);
    assert.equal((await s.as("lnk_b", first, "chat/read")).status, 403, "the old secret is dead");
    assert.equal((await s.as("lnk_b", again.json.secret, "chat/read")).status, 200);
  } finally {
    await s.srv.close();
  }
});

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test("the link client keeps its secret in memory; it is in no host file, tool result or log", async () => {
  const root = makeProject();
  const logs = [];
  const app = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
    emit: (m) => logs.push(JSON.stringify(m)),
  });
  const seen = [];
  const fetchImpl = async (url, init) => {
    const res = await fetch(url, init);
    const text = await res.clone().text();
    seen.push({ url: String(url), sent: init?.headers?.[SECRET] ?? null, text });
    return res;
  };
  const c = createLinkClient({
    port: app.port,
    token: app.ctx.token,
    generation: 1,
    link: { linkId: "lnk_c", pid: process.pid, client: "claude-code" },
    fetchImpl,
    pollTimeoutMs: 1,
  });
  try {
    const reg = await c.register();
    const secret = JSON.parse(seen[0].text).secret;
    assert.match(secret, /^[0-9a-f]{64}$/);
    await c.chat("read", {});
    await c.poll();
    const result = await c.action("studio_state", {}).catch((e) => ({ error: e.code }));
    await c.register();
    const rotated = JSON.parse(seen.at(-1).text).secret;
    assert.equal(seen.at(-1).sent, secret, "re-register presents the current secret");
    await c.chat("read", {});
    assert.equal(seen.at(-1).sent, rotated, "then uses the rotated one");
    assert.ok(
      seen.slice(1, 4).every((x) => x.sent === secret),
      "every link call sends it",
    );
    const leaks = [
      JSON.stringify(reg),
      JSON.stringify(result),
      ...logs,
      ...seen.slice(1).map((x) => (x.url.endsWith("/register") ? "" : x.text)),
      ...walk(root).map((p) => readFileSync(p, "latin1")),
    ];
    for (const s of [secret, rotated])
      for (const text of leaks) assert.ok(!text.includes(s), "a secret leaked");
  } finally {
    c.stop();
    await app.close();
  }
});
