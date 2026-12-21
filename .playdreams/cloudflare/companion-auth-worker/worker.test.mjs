// .playdreams/cloudflare/companion-auth-worker/worker.test.mjs
// Covers the fetch handler — the linchpin of the trust model: a client must never
// be able to supply X-Companion-Subdomain, and the write-back POST must survive.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./src/worker.js";

const ZONE = "games.example"; // the deployment zone (wrangler.toml [vars]); no default
const basic = (u, p) => "Basic " + Buffer.from(`${u}:${p}`).toString("base64");

// Swap global fetch (the Worker's call to the origin) for a capturing stub.
async function withMockFetch(fn) {
  const orig = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (req) => { captured = req; return new Response("upstream-ok", { status: 200 }); };
  try { return await fn(() => captured); } finally { globalThis.fetch = orig; }
}

test("401 + WWW-Authenticate when Authorization is missing", async () => {
  const res = await worker.fetch(new Request("https://maj-companion.games.example/"), { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE });
  assert.equal(res.status, 401);
  assert.match(res.headers.get("WWW-Authenticate") ?? "", /Basic realm="Companion"/);
});

test("401 when no password is configured (locked by default)", async () => {
  const res = await worker.fetch(
    new Request("https://maj-companion.games.example/", { headers: { Authorization: basic("director", "") } }),
    {}, // no COMPANION_CLOUDFLARE_PASSWORD
  );
  assert.equal(res.status, 401);
});

test("authorized request reaches origin with the REAL subdomain stamped (client value overwritten)", async () => {
  await withMockFetch(async (getCaptured) => {
    const res = await worker.fetch(
      new Request("https://maj-companion.games.example/api/reply", {
        method: "POST",
        body: JSON.stringify({ verdict: "approve" }),
        headers: { Authorization: basic("director", "pw"), "X-Companion-Subdomain": "evil" },
      }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE },
    );
    assert.equal(res.status, 200);
    const fwd = getCaptured();
    assert.equal(fwd.headers.get("X-Companion-Subdomain"), "maj"); // client "evil" overwritten
    assert.equal(fwd.method, "POST"); // method preserved for the write-back POST
  });
});

test("client X-Companion-Subdomain is STRIPPED when there is no real subdomain (apex host)", async () => {
  await withMockFetch(async (getCaptured) => {
    // POST /api/* -- the only branch that still reaches the tunnel/fetch now that
    // GET/HEAD are served from R2 (a bare GET to the apex would 404 in serveFromR2
    // without ever calling fetch, so it can no longer exercise this guarantee).
    await worker.fetch(
      new Request("https://games.example/api/reply", {
        method: "POST",
        headers: { Authorization: basic("director", "pw"), "X-Companion-Subdomain": "evil" },
      }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE },
    );
    assert.equal(getCaptured().headers.get("X-Companion-Subdomain"), null); // stripped, not trusted
  });
});

test("GET / redirects to the nested index without touching R2", async () => {
  await withMockFetch(async () => {
    const res = await worker.fetch(
      new Request("https://maj-companion.games.example/", { headers: { Authorization: basic("director", "pw") } }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE, COMPANION_SITES: { get: async () => { throw new Error("must not read R2 for /"); } } },
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "/.playdreams/var/companion/index.html");
  });
});

test("GET <path> serves the R2 object with content-type + COOP/COEP headers", async () => {
  await withMockFetch(async () => {
    const objects = { "maj/art/hero.png": { body: "PNGDATA" } };
    const res = await worker.fetch(
      new Request("https://maj-companion.games.example/art/hero.png", { headers: { Authorization: basic("director", "pw") } }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE, COMPANION_SITES: { get: async (k) => objects[k] ?? null } },
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "PNGDATA");
    assert.equal(res.headers.get("Content-Type"), "image/png");
    assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
    assert.equal(res.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  });
});

test("GET <path> URL-decodes the pathname before building the R2 key (matches companion-serve.mjs's safePath / companion-publish.mjs's r2KeyFor, which stores raw filesystem bytes)", async () => {
  await withMockFetch(async () => {
    const objects = { "maj/art/hero pose.png": { body: "PNGDATA" } };
    const res = await worker.fetch(
      new Request("https://maj-companion.games.example/art/hero%20pose.png", { headers: { Authorization: basic("director", "pw") } }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE, COMPANION_SITES: { get: async (k) => objects[k] ?? null } },
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "PNGDATA");
  });
});

test("GET of a missing R2 key -> 404, never 401 (auth already passed)", async () => {
  await withMockFetch(async () => {
    const res = await worker.fetch(
      new Request("https://maj-companion.games.example/art/missing.png", { headers: { Authorization: basic("director", "pw") } }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE, COMPANION_SITES: { get: async () => null } },
    );
    assert.equal(res.status, 404);
  });
});

test("GET with no resolvable subdomain -> 404", async () => {
  await withMockFetch(async () => {
    const res = await worker.fetch(
      new Request("https://games.example/art/hero.png", { headers: { Authorization: basic("director", "pw") } }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw", COMPANION_CLOUDFLARE_BASE_DOMAIN: ZONE, COMPANION_SITES: { get: async () => { throw new Error("must not reach R2"); } } },
    );
    assert.equal(res.status, 404);
  });
});

test("no base domain configured -> no subdomain is trusted (client value stripped)", async () => {
  await withMockFetch(async (getCaptured) => {
    await worker.fetch(
      new Request("https://maj-companion.games.example/api/reply", {
        method: "POST",
        headers: { Authorization: basic("director", "pw"), "X-Companion-Subdomain": "evil" },
      }),
      { COMPANION_CLOUDFLARE_PASSWORD: "pw" },
    );
    assert.equal(getCaptured().headers.get("X-Companion-Subdomain"), null);
  });
});
