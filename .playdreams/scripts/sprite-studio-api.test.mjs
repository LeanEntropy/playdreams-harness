// The happy-path route contract: what each endpoint returns and the documented rejections it
// produces. Method/routing shape and the content-type gate live in sprite-studio-api-routing;
// the structural negatives in -negative, -guards and -leaks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, NOW, rawRequest, request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { encodePng } from "./png-codec.mjs";
import { handleApi } from "./sprite-studio-api.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { bindReference } from "./sprite-studio-references.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

test("GET /library lists entries and carries the security headers", async () => {
  const ctx = ctxFor("ss-api-lib-");
  const r = res();
  await handleApi(request("GET", "/api/art-studio/library"), r, ctx);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(r.headers["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(r.headers["Cache-Control"], "no-store");
  assert.deepEqual(
    r.json().entries.map((e) => e.id),
    ["goblin"],
  );
});

test("POST /library creates a character and 409s on a case-insensitive duplicate", async () => {
  const ctx = ctxFor("ss-api-new-", false);
  const a = res();
  await handleApi(
    request("POST", "/api/art-studio/library", {
      id: "goblin",
      displayName: "Goblin",
      kind: "character",
    }),
    a,
    ctx,
  );
  assert.equal(a.statusCode, 200);
  assert.equal(a.json().entry.id, "goblin");
  const b = res();
  await handleApi(
    request("POST", "/api/art-studio/library", {
      id: "goblin",
      displayName: "G",
      kind: "character",
    }),
    b,
    ctx,
  );
  assert.equal(b.statusCode, 409);
  assert.equal(b.json().code, "ID_TAKEN");
});

test("every endpoint refuses a request without the token", async () => {
  const ctx = ctxFor("ss-api-token-");
  // The upload route is driven separately below, with the raw image body and content type that
  // are the only thing distinguishing it: it is the one route whose content-type allow-list
  // widens, which makes it the route where an exemption would be worth most.
  for (const [method, path, body] of [
    ["GET", "/api/art-studio/library", undefined],
    ["POST", "/api/art-studio/library", { id: "x", displayName: "X", kind: "character" }],
    ["GET", "/api/art-studio/character/goblin", undefined],
    ["PATCH", "/api/art-studio/character/goblin", { displayName: "y" }],
    ["GET", "/api/art-studio/character/goblin/references", undefined],
    ["POST", "/api/art-studio/character/goblin/reference/primary", { imageId: "i-001" }],
    ["POST", "/api/art-studio/character/goblin/action", { actionId: "idle" }],
    ["GET", "/api/art-studio/nope", undefined],
  ]) {
    const r = res();
    const req = request(method, path, body);
    delete req.headers[TOKEN_HEADER];
    await handleApi(req, r, ctx);
    assert.equal(r.statusCode, 403, `${method} ${path}`);
    assert.equal(r.json().code, "BAD_TOKEN");
    assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  }
});

test("the upload route refuses a missing token and a wrong Host like every other", async () => {
  const ctx = ctxFor("ss-api-upload-auth-");
  const bytes = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });
  const upload = () =>
    rawRequest("POST", "/api/art-studio/character/goblin/reference", bytes, {
      "content-type": "image/png",
      "content-length": String(bytes.length),
    });
  const noToken = res();
  const a = upload();
  delete a.headers[TOKEN_HEADER];
  assert.equal(await handleApi(a, noToken, ctx), true);
  assert.equal(noToken.statusCode, 403);
  assert.equal(noToken.json().code, "BAD_TOKEN");
  assert.equal(noToken.headers["X-Content-Type-Options"], "nosniff");
  const badHost = res();
  const b = upload();
  b.headers.host = "evil.example.com";
  await handleApi(b, badHost, ctx);
  assert.equal(badHost.statusCode, 403);
  assert.equal(badHost.json().code, "BAD_HOST");
  const noOrigin = res();
  const c = upload();
  delete c.headers.origin;
  await handleApi(c, noOrigin, ctx);
  assert.equal(noOrigin.statusCode, 403);
  assert.equal(noOrigin.json().code, "BAD_ORIGIN");
  // None of the three refusals may have written a reference.
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 0);
});

test("GET /character/:id returns the sprite set plus computed stages", async () => {
  const ctx = ctxFor("ss-api-char-");
  const r = res();
  await handleApi(request("GET", "/api/art-studio/character/goblin"), r, ctx);
  assert.equal(r.json().spriteSet.id, "goblin");
  assert.deepEqual(r.json().stages, []);
  const missing = res();
  await handleApi(request("GET", "/api/art-studio/character/knight"), missing, ctx);
  assert.equal(missing.statusCode, 404);
});

test("PATCH names scalar fields only, honours If-Match, and 409s on a stale revision", async () => {
  const ctx = ctxFor("ss-api-patch-");
  const ok = res();
  await handleApi(
    request(
      "PATCH",
      "/api/art-studio/character/goblin",
      { displayName: "Goblin Scout", "render.maxDim": 320 },
      { "if-match": "1" },
    ),
    ok,
    ctx,
  );
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().rev, 2);
  assert.equal(readCharacter(ctx.root, "goblin").render.maxDim, 320);
  const nested = res();
  await handleApi(
    request(
      "PATCH",
      "/api/art-studio/character/goblin",
      { identity: { descriptor: "x" } },
      { "if-match": "2" },
    ),
    nested,
    ctx,
  );
  assert.equal(nested.statusCode, 400);
  assert.equal(nested.json().code, "BAD_FIELD");
  const stale = res();
  await handleApi(
    request(
      "PATCH",
      "/api/art-studio/character/goblin",
      { displayName: "Loser" },
      {
        "if-match": "1",
      },
    ),
    stale,
    ctx,
  );
  assert.equal(stale.statusCode, 409);
  assert.equal(readCharacter(ctx.root, "goblin").displayName, "Goblin Scout");
});

test("references list, primary repoint and its invalidation set come back over HTTP", async () => {
  const ctx = ctxFor("ss-api-refs-");
  const png = (n) => encodePng({ width: n, height: n, data: Buffer.alloc(n * n * 4, 180) });
  // Two images committed to the store-level collection, then bound to the subject — the first
  // primary. The wire now addresses the base reference by image id, not a per-character revision.
  const ids = allocateImageIds(ctx.root, 2, { now: NOW }).imageIds;
  for (const [i, imageId] of ids.entries())
    putImage(ctx.root, {
      imageId,
      pngBytes: png(8 + i),
      slug: "goblin-scout",
      displayName: "Goblin Scout",
      source: "uploaded",
      billing: { status: "charged", usd: 0.04, basis: "measured" },
      w: 8 + i,
      h: 8 + i,
      now: NOW,
    });
  bindReference(ctx.root, "goblin", { imageId: ids[0], label: "a", makePrimary: true, now: NOW });
  bindReference(ctx.root, "goblin", { imageId: ids[1], label: "b", now: NOW });
  const list = res();
  await handleApi(request("GET", "/api/art-studio/character/goblin/references"), list, ctx);
  assert.equal(list.json().references.length, 2);
  assert.equal(list.json().referenceImageId, ids[0]);
  const primary = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/reference/primary", { imageId: ids[1] }),
    primary,
    ctx,
  );
  assert.equal(primary.json().referenceImageId, ids[1]);
  assert.deepEqual(primary.json().invalidated, [
    "clean",
    "matteReview",
    "selection",
    "normalized",
    "sheet",
    "exports",
  ]);
});

test("POST /character/:id/reference takes a raw image body through the upload handler", async () => {
  const ctx = ctxFor("ss-api-upload-");
  const bytes = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });
  const req = rawRequest(
    "POST",
    "/api/art-studio/character/goblin/reference?label=3%2F4%20turn",
    bytes,
    { "content-type": "image/png", "content-length": String(bytes.length) },
  );
  const r = res();
  await handleApi(req, r, ctx);
  assert.equal(r.statusCode, 200);
  // The upload lands in the collection and answers with the stored image's id and dimensions.
  assert.match(r.json().imageId, /^i-\d{3,9}$/);
  assert.equal(r.json().width, 8);
  assert.equal(r.json().height, 8);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references[0].label, "3/4 turn");
});

test("POST /character/:id/action creates an action at the requested preset", async () => {
  const ctx = ctxFor("ss-api-action-");
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/action", {
      actionId: "walk",
      label: "Walk",
      preset: "walk",
      kind: "loop",
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().action.id, "walk");
  assert.equal(r.json().action.preset, "walk");
});
