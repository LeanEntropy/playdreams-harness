// CSRF against localhost: another page open in the browser must not be able to write through the
// Companion server. Requests go through node:http so Host/Origin/Sec-Fetch-Site are exactly what
// each case says (fetch would add or refuse some of them).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isArchived } from "./companion-archive.mjs";
import { writePage } from "./companion-page.mjs";
import { createCompanionServer, startWithRegistry } from "./companion-serve.mjs";
import {
  injectToken,
  isLoopbackHost,
  TOKEN_META,
  writeRefusal,
} from "./lib/companion-write-guard.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const REQ_MS = 10_000;
// Bounds each test whatever runner starts this file (node --test has no default timeout).
const T = { timeout: 30_000 };
// Drop open sockets first: close() alone waits on any connection that is still active.
const shut = (server) =>
  new Promise((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });

function send(port, { method = "GET", path, headers = {}, body }) {
  return new Promise((res, rej) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (r) => {
      let text = "";
      r.on("data", (c) => (text += c));
      r.on("end", () => res({ status: r.statusCode, text }));
    });
    req.on("error", rej);
    // A deadline on every request: a wedged server fails this test instead of hanging the file.
    req.setTimeout(REQ_MS, () => req.destroy(new Error(`no answer in ${REQ_MS} ms`)));
    req.end(body);
  });
}

async function withServer(fn) {
  const root = makeTempDir("companion-guard-");
  const companionDir = join(root, "docs", "companion");
  mkdirSync(companionDir, { recursive: true });
  writeFileSync(
    join(companionDir, "index.html"),
    "<!doctype html><html><head><title>c</title></head><body>hi</body></html>",
  );
  writePage(
    { slug: "p1", title: "P1", author: "jen", blocks: [] },
    companionDir,
    () => "2026-06-01T00:00:00Z",
  );
  const repliesPath = join(companionDir, "replies.events");
  const server = createCompanionServer({ root, repliesPath, companionDir });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const self = `127.0.0.1:${port}`;
  try {
    const page = await send(port, { path: "/docs/companion/index.html", headers: { host: self } });
    const token = page.text.match(new RegExp(`<meta name="${TOKEN_META}" content="([^"]+)">`))?.[1];
    await fn({ port, self, token, page, repliesPath, companionDir, server });
  } finally {
    await shut(server);
    rmSync(root, { recursive: true, force: true });
  }
}

const REPLY = JSON.stringify({ scope: "round:1", ref: "A", verdict: "approve", comment: "ok" });
const post = (port, path, headers) =>
  send(port, {
    method: "POST",
    path,
    body: REPLY,
    headers: { "content-type": "application/json", ...headers },
  });

test("served pages carry a per-server-start token; GETs still work", T, async () => {
  await withServer(async ({ page, token, server }) => {
    assert.equal(page.status, 200);
    assert.match(page.text, /<body>hi<\/body>/);
    assert.ok(token && token.length >= 32, "the page carries the session token");
    assert.equal(server.companionToken, token);
    const other = createCompanionServer({ root: tmpdir() });
    assert.notEqual(other.companionToken, token, "a fresh token per server start");
  });
});

test("cross-origin POST -> 403 and nothing is written, even with the token", T, async () => {
  await withServer(async ({ port, self, token, repliesPath, companionDir }) => {
    const evil = { host: self, origin: "http://evil.example", "x-companion-token": token };
    assert.equal((await post(port, "/api/reply", evil)).status, 403);
    assert.equal((await post(port, "/api/archive", evil)).status, 403);
    const nullOrigin = { host: self, origin: "null", "x-companion-token": token };
    assert.equal((await post(port, "/api/reply", nullOrigin)).status, 403);
    const crossSite = { host: self, "sec-fetch-site": "cross-site", "x-companion-token": token };
    assert.equal((await post(port, "/api/reply", crossSite)).status, 403);
    const noOrigin = { host: self, "x-companion-token": token };
    assert.equal(
      (await post(port, "/api/reply", noOrigin)).status,
      403,
      "no Origin, no Sec-Fetch-Site",
    );
    const rebind = {
      host: `evil.example:${port}`,
      origin: `http://evil.example:${port}`,
      "x-companion-token": token,
    };
    assert.equal(
      (await post(port, "/api/reply", rebind)).status,
      403,
      "DNS rebinding: non-loopback Host",
    );
    assert.equal(existsSync(repliesPath), false);
    assert.equal(isArchived(companionDir, "p1"), false);
  });
});

test("missing or invalid token -> 403 from the server's own origin", T, async () => {
  await withServer(async ({ port, self, token }) => {
    const same = { host: self, origin: `http://${self}` };
    assert.equal((await post(port, "/api/reply", same)).status, 403);
    assert.equal(
      (await post(port, "/api/reply", { ...same, "x-companion-token": `${token}x` })).status,
      403,
    );
    assert.equal(
      (await post(port, "/api/archive", { ...same, "x-companion-token": "" })).status,
      403,
    );
  });
});

test(
  "same-origin with the token -> 200 (Origin, or Sec-Fetch-Site same-origin, or via the router host)",
  T,
  async () => {
    await withServer(async ({ port, self, token, repliesPath, companionDir }) => {
      const ok = await post(port, "/api/reply", {
        host: self,
        origin: `http://${self}`,
        "x-companion-token": token,
      });
      assert.equal(ok.status, 200);
      assert.match(readFileSync(repliesPath, "utf8"), /"verdict":"approve"/);
      const sfs = { host: self, "sec-fetch-site": "same-origin", "x-companion-token": token };
      assert.equal((await post(port, "/api/reply", sfs)).status, 200);
      const routed = {
        host: "maj.localhost:4170",
        origin: "http://maj.localhost:4170",
        "x-companion-token": token,
      };
      const arch = await send(port, {
        method: "POST",
        path: "/api/archive",
        body: JSON.stringify({ id: "p1", kind: "page" }),
        headers: { "content-type": "application/json", ...routed },
      });
      assert.equal(arch.status, 200);
      assert.equal(isArchived(companionDir, "p1"), true);
    });
  },
);

test("guard units: loopback names, refusal reasons, token injection", () => {
  for (const h of ["127.0.0.1:4178", "localhost", "LOCALHOST:1", "maj.localhost:4170", "[::1]:80"])
    assert.ok(isLoopbackHost(h), h);
  for (const h of [
    "",
    undefined,
    "evil.example",
    "127.0.0.1.evil.example",
    "localhost.evil.example",
    "[::2]",
  ])
    assert.ok(!isLoopbackHost(h), String(h));
  const t = "a".repeat(43);
  assert.equal(
    writeRefusal({ host: "127.0.0.1:1", origin: "http://127.0.0.1:1", "x-companion-token": t }, t),
    null,
  );
  assert.match(
    writeRefusal({ host: "127.0.0.1:1", origin: "http://127.0.0.1:2", "x-companion-token": t }, t),
    /cross-origin/,
  );
  assert.match(writeRefusal({ host: "127.0.0.1:1", origin: "http://127.0.0.1:1" }, t), /token/);
  assert.equal(
    injectToken("<html><HEAD lang=x><title>", "T"),
    `<html><HEAD lang=x><meta name="${TOKEN_META}" content="T"><title>`,
  );
  assert.equal(injectToken("<p>x</p>", "T"), `<meta name="${TOKEN_META}" content="T"><p>x</p>`);
  assert.doesNotMatch(injectToken("<header>", "T"), /<header><meta/, "<header> is not <head>");
});

test("the served client sends the token on every write", () => {
  const js = readFileSync(new URL("./companion-assets/companion.js", import.meta.url), "utf8");
  assert.doesNotMatch(
    js,
    /headers:\s*\{\s*"Content-Type"/,
    "no write left without the token header",
  );
  assert.equal(js.match(/headers: apiHeaders\(\)/g)?.length, 4);
  assert.match(js, /"X-Companion-Token"/);
  assert.match(js, new RegExp(`meta\\[name="${TOKEN_META}"\\]`));
});

test("the server binds 127.0.0.1 only", T, async () => {
  const root = makeTempDir("companion-bind-");
  const { server } = await startWithRegistry({ root, preferredPort: 0, register: false });
  try {
    assert.equal(server.address().address, "127.0.0.1");
  } finally {
    await shut(server);
    rmSync(root, { recursive: true, force: true });
  }
});
