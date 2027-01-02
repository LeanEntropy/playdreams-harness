// Method and path ROUTING: the status table, HEAD, the id alphabet the raw-path routing depends
// on, the content-type gate, the 404, and the deferral to the image router.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { handleApi, statusForCode } from "./sprite-studio-api.mjs";
import { ID_RE } from "./sprite-studio-ids.mjs";

test("store error codes map to the documented HTTP statuses", () => {
  assert.equal(statusForCode("BAD_ID"), 400);
  assert.equal(statusForCode("NOT_FOUND"), 404);
  assert.equal(statusForCode("ID_TAKEN"), 409);
  assert.equal(statusForCode("REVISION_CONFLICT"), 409);
  assert.equal(statusForCode("BUDGET_EXCEEDED"), 402);
  assert.equal(statusForCode("RATE_LIMITED"), 429);
  assert.equal(statusForCode("UPLOAD_TOO_LARGE"), 413);
  assert.equal(statusForCode("LOCK_BUSY"), 503);
  assert.equal(statusForCode("STALE_DEPENDENCY"), 409);
  assert.equal(statusForCode("WHATEVER"), 500);
});

test("HEAD mirrors GET on the read routes instead of 404ing a resource that exists", async () => {
  const ctx = ctxFor("ss-api-head-");
  for (const path of [
    "/api/art-studio/library",
    "/api/art-studio/character/goblin",
    "/api/art-studio/character/goblin/references",
  ]) {
    const r = res();
    await handleApi(request("HEAD", path), r, ctx);
    assert.equal(r.statusCode, 200, path);
    assert.equal(r.headers["X-Content-Type-Options"], "nosniff", path);
  }
  // A HEAD on something that does not exist still 404s, and HEAD is never a write.
  const missing = res();
  await handleApi(request("HEAD", "/api/art-studio/character/knight"), missing, ctx);
  assert.equal(missing.statusCode, 404);
  const notAWrite = res();
  await handleApi(request("HEAD", "/api/art-studio/character/goblin/action"), notAWrite, ctx);
  assert.equal(notAWrite.statusCode, 404);
});

test("ID_RE admits only URL-unreserved characters — the raw-path routing depends on it", () => {
  // Raw-path routing is sufficient on its own ONLY because new URL() has nothing to normalize in
  // a servable path. Widening ids to admit `.`, `%`, `~` or a separator would silently reopen
  // the %2e%2e hole, so the alphabet is pinned here rather than left as a comment.
  assert.equal(ID_RE.source, "^[a-z][a-z0-9-]{0,62}$");
  for (const ch of [".", "%", "~", "/", "\\", "_", "+", ":", " ", "A"])
    assert.equal(ID_RE.test(`a${ch}b`), false, `ID_RE must reject ${JSON.stringify(ch)}`);
  for (const id of ["a", "goblin", "g0-b-1n", `a${"b".repeat(62)}`]) assert.ok(ID_RE.test(id), id);
});

test("a form content type is refused on a mutation", async () => {
  const ctx = ctxFor("ss-api-ct-");
  const r = res();
  await handleApi(
    request(
      "POST",
      "/api/art-studio/library",
      { id: "x", displayName: "X", kind: "character" },
      { "content-type": "application/x-www-form-urlencoded" },
    ),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 415);
  assert.equal(r.json().code, "BAD_CONTENT_TYPE");
});

test("a JSON content type on the upload endpoint is refused", async () => {
  const ctx = ctxFor("ss-api-upload-ct-");
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/character/goblin/reference", { not: "an image" }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 415);
  assert.equal(r.json().code, "BAD_CONTENT_TYPE");
});

test("an unknown path under the prefix is 404, and an image path is deferred", async () => {
  const ctx = ctxFor("ss-api-404-");
  const r = res();
  await handleApi(request("GET", "/api/art-studio/nope"), r, ctx);
  assert.equal(r.statusCode, 404);
  for (const path of [
    "/api/art-studio/images/backends",
    "/api/art-studio/images",
    "/api/art-studio/cost",
  ]) {
    const deferred = res();
    assert.equal(await handleApi(request("GET", path), deferred, ctx), false, path);
    assert.equal(deferred.statusCode, null, "nothing was written");
  }
});
