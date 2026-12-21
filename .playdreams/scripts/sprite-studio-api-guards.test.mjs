// The guards on the character sub-routes: `preset` validated at the BOUNDARY (carry #1), the
// primary-imageId precondition, the upload label cap, and the per-character upload throttle.
//
// The boundary checks that the store ALSO performs are pinned with the store stubbed permissive
// through `ctx.deps`: with the real store behind them, deleting the HTTP-layer copy would leave
// this suite green and the boundary unguarded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, rawRequest, request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { encodePng } from "./png-codec.mjs";
import { defaultLimiter, handleApi } from "./sprite-studio-api.mjs";
import { rateLimiter } from "./sprite-studio-upload.mjs";

// Set BEFORE defaultLimiter() is ever created in this process: the shared limiter reads the env
// once, at construction, and the shared-limiter test depends on the cap being 1.
process.env.SPRITE_STUDIO_MAX_UPLOADS_PER_HOUR = "1";

const permissive = {
  addAction: () => ({ rev: 2, action: { id: "x" } }),
  setPrimaryReference: () => ({ rev: 2, referenceImageId: "i-001", invalidated: [] }),
};

// ---------------------------------------------------------------- preset (carry #1)

test("preset is validated AT THE BOUNDARY, with the store stubbed permissive", async () => {
  const ctx = { ...ctxFor("ss-neg-preset-"), deps: permissive };
  for (const preset of ["burst", "sudoku", 7, "", ["walk"], { walk: true }]) {
    const r = res();
    await handleApi(
      request("POST", "/api/art-studio/character/goblin/action", {
        actionId: "walk",
        label: "Walk",
        preset,
        kind: "loop",
      }),
      r,
      ctx,
    );
    assert.equal(r.statusCode, 400, JSON.stringify(preset));
    assert.equal(r.json().code, "BAD_FIELD");
  }
});

test("actionId, label and kind are validated at the BOUNDARY, store stubbed permissive", async () => {
  // These sit next to `preset`, and until this test they were only ever exercised against the
  // real store, which refuses the same inputs independently — so deleting the boundary copy left
  // the suite green. The `ctx.deps` seam is what makes each one provable.
  const ctx = { ...ctxFor("ss-guard-action-fields-"), deps: permissive };
  const ok = { actionId: "walk", label: "Walk", kind: "loop" };
  for (const body of [
    { ...ok, actionId: undefined },
    { ...ok, actionId: 7 },
    { ...ok, actionId: "" },
    { ...ok, actionId: "   " },
    { ...ok, actionId: "x".repeat(64) },
    { ...ok, actionId: ["walk"] },
    { ...ok, label: undefined },
    { ...ok, label: 7 },
    { ...ok, label: "" },
    { ...ok, label: "L".repeat(121) },
    { ...ok, label: { text: "Walk" } },
    { ...ok, kind: undefined },
    { ...ok, kind: "loopy" },
    { ...ok, kind: 7 },
    { ...ok, kind: ["loop"] },
  ]) {
    const r = res();
    await handleApi(request("POST", "/api/art-studio/character/goblin/action", body), r, ctx);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().code, "BAD_FIELD");
  }
});

test("an unexpected field on either character mutation is refused at the boundary", async () => {
  const ctx = { ...ctxFor("ss-guard-extra-"), deps: permissive };
  for (const [path, body] of [
    [
      "/api/art-studio/character/goblin/action",
      { actionId: "walk", label: "Walk", kind: "loop", rev: 99 },
    ],
    ["/api/art-studio/character/goblin/reference/primary", { imageId: "i-001", rev: 99 }],
    ["/api/art-studio/character/goblin/reference/primary", { imageId: "i-001", force: true }],
  ]) {
    const r = res();
    await handleApi(request("POST", path, body), r, ctx);
    assert.equal(r.statusCode, 400, `${path} ${JSON.stringify(body)}`);
    assert.equal(r.json().code, "BAD_FIELD");
  }
});

test("a prototype key in the raw JSON is refused, and pollutes nothing", async () => {
  // `__proto__` in an OBJECT LITERAL sets the prototype and JSON.stringify drops it, so this
  // case only exists as JSON text — which is exactly how it arrives on the wire.
  const ctx = { ...ctxFor("ss-guard-proto-"), deps: permissive };
  const raw = Buffer.from(
    '{"actionId":"walk","label":"Walk","kind":"loop","__proto__":{"polluted":1}}',
  );
  const r = res();
  await handleApi(
    rawRequest("POST", "/api/art-studio/character/goblin/action", raw, {
      "content-type": "application/json",
      "content-length": String(raw.length),
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
  assert.equal({}.polluted, undefined);
});

test("an omitted preset is still allowed — the fallback is a custom action, not a refusal", async () => {
  const ctx = ctxFor("ss-neg-preset-none-");
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/action", {
      actionId: "taunt",
      label: "Taunt",
      kind: "one-shot",
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().action.preset, "taunt");
});

test("a preset for the wrong kind is refused at the boundary", async () => {
  // "burst" is an effect preset; goblin is a character. Store stubbed, so only the boundary
  // can produce this refusal.
  const ctx = { ...ctxFor("ss-neg-preset-kind-"), deps: permissive };
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/action", {
      actionId: "boom",
      label: "Boom",
      preset: "burst",
      kind: "loop",
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
});

// ---------------------------------------------------------------- reference routes

test("the primary imageId must be a canonical image id before the store is asked", async () => {
  const ctx = { ...ctxFor("ss-neg-primaryid-"), deps: permissive };
  // An absent or non-canonical id is refused at the boundary — the store, stubbed permissive, is
  // never asked. `r-001` is the retired revision spelling, `i-1` is a near-miss, and a non-string
  // could never address a file: isImageId is total on all of them.
  for (const body of [
    {},
    { imageId: "r-001" },
    { imageId: "R-001" },
    { imageId: "i-1" },
    { imageId: 2 },
    { imageId: ["i-001"] },
  ]) {
    const r = res();
    await handleApi(
      request("POST", "/api/art-studio/character/goblin/reference/primary", body),
      r,
      ctx,
    );
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().code, "BAD_ID", JSON.stringify(body));
  }
  // An unexpected field is a different refusal, decided before the id is even read.
  const extra = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/reference/primary", {
      imageId: "i-001",
      referenceRev: 1,
    }),
    extra,
    ctx,
  );
  assert.equal(extra.statusCode, 400);
  assert.equal(extra.json().code, "BAD_FIELD");
});

test("an over-long upload label is refused before anything is staged", async () => {
  const ctx = ctxFor("ss-neg-label-");
  const bytes = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });
  const r = res();
  await handleApi(
    rawRequest(
      "POST",
      `/api/art-studio/character/goblin/reference?label=${"x".repeat(500)}`,
      bytes,
      { "content-type": "image/png", "content-length": String(bytes.length) },
    ),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
});

test("an upload to a character that does not exist is a 404, and stages nothing", async () => {
  const ctx = ctxFor("ss-neg-upload-404-");
  const bytes = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });
  const r = res();
  await handleApi(
    rawRequest("POST", "/api/art-studio/character/knight/reference", bytes, {
      "content-type": "image/png",
      "content-length": String(bytes.length),
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 404);
});

test("the per-character upload cap is actually spent across requests", async () => {
  const ctx = { ...ctxFor("ss-neg-rate-"), limiter: rateLimiter({ maxPerHour: 1 }) };
  const png = (n) => encodePng({ width: n, height: n, data: Buffer.alloc(n * n * 4, 200) });
  const send = async (bytes) => {
    const r = res();
    await handleApi(
      rawRequest("POST", "/api/art-studio/character/goblin/reference", bytes, {
        "content-type": "image/png",
        "content-length": String(bytes.length),
      }),
      r,
      ctx,
    );
    return r;
  };
  assert.equal((await send(png(8))).statusCode, 200);
  const second = await send(png(9));
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().code, "RATE_LIMITED");
});

test("with no ctx.limiter the route spends the SHARED limiter, not a fresh one", async () => {
  // The cap is 1 for this process (see the top of the file). A route that built its own
  // `rateLimiter()` per request would start every request with an empty window, so both uploads
  // would succeed and the hourly cap would be a control that can never fire.
  const ctx = ctxFor("ss-neg-default-rate-");
  const png = (n) => encodePng({ width: n, height: n, data: Buffer.alloc(n * n * 4, 200) });
  const send = async (bytes) => {
    const r = res();
    await handleApi(
      rawRequest("POST", "/api/art-studio/character/goblin/reference", bytes, {
        "content-type": "image/png",
        "content-length": String(bytes.length),
      }),
      r,
      ctx,
    );
    return r;
  };
  assert.equal((await send(png(8))).statusCode, 200);
  assert.equal((await send(png(9))).statusCode, 429);
});

test("the default limiter is one shared instance, not a fresh one per request", () => {
  // A per-request `rateLimiter()` has an empty window every time, so the hourly cap would never
  // fire. Instance identity is the decidable form of that.
  assert.equal(defaultLimiter(), defaultLimiter());
});
