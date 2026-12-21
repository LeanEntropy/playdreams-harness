// .playdreams/scripts/companion-router.test.mjs

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "./companion-registry.mjs";
import { createRouter, subdomainFromRequest } from "./companion-router.mjs";

// Bounded whatever runner starts this file (node --test has no default timeout); every fetch has a
// deadline, and t.after closes both servers even when an assertion throws mid-test.
const T = { timeout: 30_000 };
const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(10_000), ...opts });
const closeAfter = (t, ...servers) =>
  t.after(() =>
    Promise.all(
      servers.map(
        (s) =>
          new Promise((r) => {
            s.closeAllConnections?.();
            s.close(() => r());
          }),
      ),
    ),
  );

test("subdomainFromRequest prefers the X-Companion-Subdomain header", () => {
  assert.equal(subdomainFromRequest({ "x-companion-subdomain": "Maj" }), "maj");
});

test("subdomainFromRequest parses a flat -companion Host under the zone", () => {
  assert.equal(
    subdomainFromRequest({ host: "tanks-companion.games.example" }, "games.example"),
    "tanks",
  );
  assert.equal(subdomainFromRequest({ host: "tanks.games.example" }, "games.example"), null); // not -companion
  assert.equal(subdomainFromRequest({ host: "nope.example.com" }, "games.example"), null);
});

test("router proxies to the registered upstream and pipes the response", T, async (t) => {
  const reg = join(tmpdir(), `creg-router-${process.pid}.json`);
  rmSync(reg, { force: true });

  // fake upstream companion-serve
  const upstream = createServer((req, res) => {
    res.writeHead(200, { "x-from": "upstream" });
    res.end(`hello ${req.headers["x-companion-subdomain"] ?? "?"}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = upstream.address().port;
  register("t1", upPort, { pid: process.pid }, reg);

  const router = createRouter({ registryFile: reg });
  closeAfter(t, router, upstream);
  await new Promise((r) => router.listen(0, "127.0.0.1", r));
  const rPort = router.address().port;

  try {
    const res = await fetchT(`http://127.0.0.1:${rPort}/x`, {
      headers: { "x-companion-subdomain": "t1" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-from"), "upstream");
    assert.equal(await res.text(), "hello t1");

    const miss = await fetchT(`http://127.0.0.1:${rPort}/x`, {
      headers: { "x-companion-subdomain": "nope" },
    });
    assert.equal(miss.status, 502);
  } finally {
    router.close();
    upstream.close();
    rmSync(reg, { force: true });
  }
});

test("router pipes a POST body upstream (the write-back path)", T, async (t) => {
  const reg = join(tmpdir(), `creg-router-post-${process.pid}.json`);
  rmSync(reg, { force: true });

  // fake upstream that reads the request body back out
  const upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ got: body }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  register("t2", upstream.address().port, { pid: process.pid }, reg);

  const router = createRouter({ registryFile: reg });
  closeAfter(t, router, upstream);
  await new Promise((r) => router.listen(0, "127.0.0.1", r));
  const rPort = router.address().port;

  try {
    const res = await fetchT(`http://127.0.0.1:${rPort}/api/reply`, {
      method: "POST",
      headers: { "x-companion-subdomain": "t2", "content-type": "application/json" },
      body: JSON.stringify({ verdict: "approve" }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { got: JSON.stringify({ verdict: "approve" }) });
  } finally {
    router.close();
    upstream.close();
    rmSync(reg, { force: true });
  }
});
