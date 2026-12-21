import assert from "node:assert/strict";
import { test } from "node:test";
import { createBootstrap } from "./studio-bootstrap.mjs";
import { httpRequest, serveRoutes } from "./studio-testkit.mjs";

const TOKEN_HEADER = "x-sprite-studio-token";

const pageHeaders = (s, extra = {}) => ({
  [TOKEN_HEADER]: s.ctx.token,
  origin: `http://127.0.0.1:${s.port}`,
  "content-type": "application/json",
  "x-pd-generation": String(s.ctx.generation),
  ...extra,
});

test("GET /api/live without the token header is 403", async () => {
  const s = await serveRoutes();
  try {
    const r = await httpRequest(s.port, {
      path: "/api/live",
      headers: { "x-pd-generation": "1" },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "BAD_TOKEN");
  } finally {
    await s.close();
  }
});

test("POST /api/chat with a foreign Origin is 403", async () => {
  const s = await serveRoutes();
  try {
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/chat",
      headers: pageHeaders(s, { origin: "http://evil.example" }),
      body: { tabId: "tab1", text: "hi" },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "BAD_ORIGIN");
  } finally {
    await s.close();
  }
});

test("POST /api/chat with a matching Host and Origin but text/plain is 415", async () => {
  const s = await serveRoutes();
  try {
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/chat",
      headers: pageHeaders(s, { "content-type": "text/plain" }),
      body: JSON.stringify({ tabId: "tab1", text: "hi" }),
    });
    assert.equal(r.status, 415);
  } finally {
    await s.close();
  }
});

test("a request with a stale x-pd-generation is answered 409", async () => {
  const s = await serveRoutes({ generation: 4 });
  try {
    for (const gen of ["3", undefined]) {
      const headers = pageHeaders(s);
      if (gen === undefined) delete headers["x-pd-generation"];
      else headers["x-pd-generation"] = gen;
      const r = await httpRequest(s.port, {
        method: "POST",
        path: "/api/chat",
        headers,
        body: { tabId: "tab1", text: "hi" },
      });
      assert.equal(r.status, 409, `generation ${gen}`);
      assert.equal(r.json.code, "STALE_GENERATION");
    }
    const ok = await httpRequest(s.port, {
      method: "POST",
      path: "/api/chat",
      headers: pageHeaders(s),
      body: { tabId: "tab1", text: "hi" },
    });
    assert.equal(ok.status, 200);
  } finally {
    await s.close();
  }
});

test("bootstrap code is single-use and expires in 60 s", async () => {
  let t = 1_000_000;
  const ctx = { token: "tok", pageKey: "key", generation: 2, hostLinkId: "lnk_h" };
  const b = createBootstrap({ ctx, now: () => t });

  const first = b.issue();
  assert.match(first, /^[0-9a-f]{64}$/);
  const ok = b.redeem(first);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.body, {
    linkToken: "tok",
    pageKey: "key",
    generation: 2,
    hostLinkId: "lnk_h",
    openerLinkId: null,
  });
  const again = b.redeem(first);
  assert.equal(again.ok, false);
  assert.equal(again.code, "ALREADY_USED");
  assert.match(again.error, /already used/);

  const late = b.issue();
  t += 60_001;
  assert.equal(b.redeem(late).code, "EXPIRED");
  const justInTime = b.issue();
  t += 59_999;
  assert.equal(b.redeem(justInTime).ok, true);

  const rebound = b.issue();
  ctx.hostLinkId = "lnk_other";
  assert.equal(b.redeem(rebound).ok, false, "a code is bound to the host that issued it");
  assert.equal(b.redeem("nope").code, "UNKNOWN_CODE");
});

test("POST /api/bootstrap exchanges a code once over Host, Origin and JSON", async () => {
  const s = await serveRoutes();
  try {
    const linkHeaders = { [TOKEN_HEADER]: s.ctx.token, "x-pd-generation": "1" };
    // The link token alone can never mint a code: only the worker's studio_open issues one.
    const issued = await httpRequest(s.port, {
      method: "POST",
      path: "/api/link/lnk_host/bootstrap",
      headers: { ...linkHeaders, "content-type": "application/json" },
      body: {},
    });
    assert.equal(issued.status, 404);
    const code = s.bootstrap.issue();
    const headers = { origin: `http://127.0.0.1:${s.port}`, "content-type": "application/json" };
    const r1 = await httpRequest(s.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers,
      body: { code },
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.linkToken, s.ctx.token);
    assert.equal(r1.json.pageKey, s.ctx.pageKey);
    const r2 = await httpRequest(s.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers,
      body: { code },
    });
    assert.equal(r2.status, 410);
    assert.ok(!r2.text.includes(s.ctx.token));
    const foreign = await httpRequest(s.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers: { ...headers, origin: "http://evil.example" },
      body: { code },
    });
    assert.equal(foreign.status, 403);
  } finally {
    await s.close();
  }
});

test("a mutating request on a superseded host is answered 409 and invokes nothing", async () => {
  let calls = 0;
  const s = await serveRoutes({
    fence: async () => true,
    invoke: async () => {
      calls++;
      return { ok: true };
    },
  });
  try {
    const r = await httpRequest(s.port, {
      method: "POST",
      path: "/api/action/art_generate_image",
      headers: pageHeaders(s),
      body: {},
    });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, "SUPERSEDED");
    assert.equal(calls, 0);
  } finally {
    await s.close();
  }
});
