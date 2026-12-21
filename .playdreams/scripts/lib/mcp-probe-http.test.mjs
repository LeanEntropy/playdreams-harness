// A keyed MCP probe refuses redirects and goes only to a canonical PlayDreams origin. The server is a
// loopback fake reached through the injected transport; nothing reaches the network.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { probeHttp } from "./mcp-probe-http.mjs";
import { PD_GDK_ORIGIN } from "./pd-origins.mjs";
import { routeFetch } from "./test-route-fetch.mjs";

const KEY = `pdk_${"Q".repeat(43)}`;

async function redirector(t) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization });
    if (req.url === "/mcp") {
      res.writeHead(307, { location: "/elsewhere" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "x" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}

test("a keyed probe never follows a redirect: one request, unverifiable", async (t) => {
  const s = await redirector(t);
  const fetchFn = routeFetch({ [PD_GDK_ORIGIN]: s.url });
  const r = await probeHttp({
    url: `${PD_GDK_ORIGIN}/mcp`,
    headers: { Authorization: `Bearer ${KEY}` },
    fetchFn,
    stepMs: 2000,
  });
  assert.equal(r.status, "unverifiable");
  assert.equal(r.reason, "unreachable");
  assert.deepEqual(
    s.seen.map((q) => q.path),
    ["/mcp"],
    "the redirect target was never asked",
  );
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("a keyed probe to a non-PlayDreams origin sends nothing", async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    return new Response("{}", { status: 200 });
  };
  for (const url of ["https://evil.example/mcp", "http://127.0.0.1:9/mcp"]) {
    const r = await probeHttp({ url, headers: { authorization: `Bearer ${KEY}` }, fetchFn });
    assert.deepEqual([r.status, r.reason], ["unverifiable", "origin-refused"], url);
  }
  assert.equal(calls.length, 0);
});
