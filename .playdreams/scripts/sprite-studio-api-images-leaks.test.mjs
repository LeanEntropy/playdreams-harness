// What the image surface never leaks, and the gate nothing on it is exempt from.
//
// The sibling of sprite-studio-api-leaks.test.mjs for the money routes: the same two claims
// (no route bypasses checkRequest; no rejection carries a filesystem path or the session token)
// have to hold here too, and asserting them on the library routes says nothing about these.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  ctxFor,
  GEN,
  get,
  IDEM,
  request,
  res,
  TOKEN,
} from "./lib/sprite-studio-api-image-testkit.mjs";
import { handleApi } from "./sprite-studio-api.mjs";
import { handleImageApi } from "./sprite-studio-api-images.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { costReport } from "./sprite-studio-budget.mjs";

// A refused request that allocated an id or held a reserve is a refusal that cost money.
const noSpend = (ctx) => assert.deepEqual(costReport(ctx.root).events, []);

test("every route sits behind checkRequest — none is exempt", async () => {
  const ctx = ctxFor("ss-apiimg-gate-");
  const routes = [
    ["GET", "/api/art-studio/images/backends", undefined],
    ["POST", "/api/art-studio/images/estimate", GEN],
    ["POST", "/api/art-studio/images/generate", GEN],
    ["GET", "/api/art-studio/images/job/goblin/r-001", undefined],
    ["GET", "/api/art-studio/cost", undefined],
  ];
  for (const [method, path, body] of routes) {
    const req = request(method, path, body, IDEM);
    delete req.headers[TOKEN_HEADER];
    const r = res();
    assert.equal(await handleImageApi(req, r, ctx), true, path);
    assert.equal(r.statusCode, 403, path);
    assert.equal(r.json().code, "BAD_TOKEN", path);
  }
  // A wrong Host is the DNS-rebinding case; a missing Origin on a write is the CSRF one.
  const host = request("GET", "/api/art-studio/cost");
  host.headers.host = "evil.test";
  const hr = res();
  await handleImageApi(host, hr, ctx);
  assert.equal(hr.statusCode, 403);
  assert.equal(hr.json().code, "BAD_HOST");
  const noOrigin = request("POST", "/api/art-studio/images/generate", GEN, IDEM);
  delete noOrigin.headers.origin;
  const or = res();
  await handleImageApi(noOrigin, or, ctx);
  assert.equal(or.statusCode, 403);
  assert.equal(or.json().code, "BAD_ORIGIN");
  noSpend(ctx);
});

test("every response carries the security headers, refusals included", async () => {
  const ctx = ctxFor("ss-apiimg-headers-");
  const r = await get(ctx, "/api/art-studio/cost");
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(r.headers["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(r.headers["Cache-Control"], "no-store");
  const denied = request("GET", "/api/art-studio/cost");
  delete denied.headers[TOKEN_HEADER];
  const dr = res();
  await handleImageApi(denied, dr, ctx);
  assert.equal(dr.headers["X-Content-Type-Options"], "nosniff");
});

test("a rejection never carries a filesystem path or the session token", async () => {
  const ctx = ctxFor("ss-apiimg-leak-", {
    deps: {
      readImageJob: () => {
        throw new Error(`cannot read JSON at ${join("x", "y", "goblin.json")}`);
      },
    },
  });
  // A non-StoreError becomes a bare INTERNAL: e.message on a TypeError carries module internals.
  const r = await get(ctx, "/api/art-studio/images/job/goblin/r-001");
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().code, "INTERNAL");
  assert.ok(!r.json().error.includes("goblin.json"));
  // And no response anywhere echoes the token back.
  const c = await get(ctx, "/api/art-studio/cost");
  assert.ok(!c.body.includes(TOKEN));
});

test("a 404 does not reflect the caller's own method or path back at it", async () => {
  const ctx = ctxFor("ss-apiimg-404-");
  // A path this surface OWNS and answers. The message must name neither the path nor the method:
  // reflecting request-controlled text into a body buys a line of debugging and costs the one
  // thing a 404 should never be — a place a caller can put content of its own choosing.
  const r = await get(ctx, "/api/art-studio/images/nope-and-nope");
  assert.equal(r.statusCode, 404);
  assert.ok(!r.json().error.includes("nope"));
  assert.ok(!r.json().error.includes("GET"));
  // A path carrying characters no route can contain is declined by THIS router: `new URL()`
  // percent-encodes them, so the raw and parsed forms disagree and the deferral condition fails.
  // The library router is the one that answers it \u2014 with the same static 404 \u2014 which is the
  // partition working, not a hole. Asserted here so the claim is what happens.
  const hostile = res();
  assert.equal(
    await handleImageApi(request("GET", "/api/art-studio/images/nope-<script>"), hostile, ctx),
    false,
  );
  assert.equal(hostile.statusCode, null);
  const answered = res();
  assert.equal(
    await handleApi(request("GET", "/api/art-studio/images/nope-<script>"), answered, ctx),
    true,
  );
  assert.equal(answered.statusCode, 404);
  assert.ok(!answered.json().error.includes("script"));
});

test("a null or malformed ctx lands as a refusal, never as a thrown TypeError", async () => {
  const r = res();
  assert.equal(await handleImageApi(request("GET", "/api/art-studio/cost"), r, null), true);
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().code, "BAD_CONFIG");
  // A request with no url at all is declined rather than crashed on.
  const bare = res();
  assert.equal(await handleImageApi({ headers: {} }, bare, ctxFor("ss-apiimg-bare-")), false);
});
