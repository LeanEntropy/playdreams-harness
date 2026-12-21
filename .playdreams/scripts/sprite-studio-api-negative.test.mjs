// The structural negatives of body and path SHAPE: a body that is not an object, a body that is
// not JSON at all, a missing or wrong-typed field, an unexpected field, an over-cap body, an
// encoded separator, a wrong method, a malformed precondition.
//
// The boundary checks that the store ALSO performs are pinned with the store stubbed permissive
// through `ctx.deps` — a fixture that drove the real store would stay green if the HTTP-layer
// copy were deleted, which is exactly the "the fixture agrees with the code" failure this plan
// has hit six times.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { ctxFor, rawRequest, request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { handleApi, readJsonBody } from "./sprite-studio-api.mjs";

const permissive = {
  createCharacter: () => ({ id: "x" }),
  mutateCharacter: (_root, _id, fn) => ({ rev: 2, result: fn({}) }),
};

// ---------------------------------------------------------------- body shape

test("a body that is not a JSON object is refused, whatever its JSON type", async () => {
  const ctx = { ...ctxFor("ss-neg-body-", false), deps: permissive };
  for (const body of [[], ["id"], "goblin", 7, null, true]) {
    const r = res();
    await handleApi(request("POST", "/api/art-studio/library", body), r, ctx);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().code, "BAD_FIELD");
  }
});

test("a body that is not valid JSON at all is a BAD_FIELD, not a 500", async () => {
  const ctx = ctxFor("ss-neg-json-", false);
  const raw = Buffer.from("{ id: goblin,,, ");
  const r = res();
  await handleApi(
    rawRequest("POST", "/api/art-studio/library", raw, {
      "content-type": "application/json",
      "content-length": String(raw.length),
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
});

test("a missing required field and a field of the wrong type are both refused", async () => {
  const ctx = { ...ctxFor("ss-neg-fields-", false), deps: permissive };
  for (const body of [
    {},
    { displayName: "G", kind: "character" },
    { id: "goblin", kind: "character" },
    { id: "goblin", displayName: "G" },
    { id: 7, displayName: "G", kind: "character" },
    { id: "goblin", displayName: 7, kind: "character" },
    { id: "goblin", displayName: "G", kind: "wizardry" },
    { id: "goblin", displayName: "G", kind: ["character"] },
  ]) {
    const r = res();
    await handleApi(request("POST", "/api/art-studio/library", body), r, ctx);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.ok(["BAD_FIELD", "BAD_ID"].includes(r.json().code), r.body);
  }
});

test("an unexpected extra field on the create body is refused, not silently kept", async () => {
  const ctx = { ...ctxFor("ss-neg-extra-", false), deps: permissive };
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/library", {
      id: "goblin",
      displayName: "G",
      kind: "character",
      rev: 99,
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
});

test("the JSON body reader counts BYTES, not UTF-16 code units", async () => {
  // 200 four-byte characters: 200 units of `.length` on a string, 800 bytes on the wire.
  const raw = Buffer.from(JSON.stringify({ a: "\u{1F600}".repeat(200) }));
  assert.ok(raw.length > 800);
  const req = Readable.from([raw]);
  req.headers = { "content-length": String(raw.length) };
  await assert.rejects(readJsonBody(req, 512), (e) => e.code === "UPLOAD_TOO_LARGE");
});

test("an over-cap declared Content-Length is refused before the body is read", async () => {
  const req = Readable.from([Buffer.from("{}")]);
  req.headers = { "content-length": String(10 * 1024 * 1024) };
  await assert.rejects(readJsonBody(req, 512), (e) => e.code === "UPLOAD_TOO_LARGE");
  assert.notEqual(req.readableFlowing, true, "the body was never put into flowing mode");
});

// ---------------------------------------------------------------- path shape

test("an encoded separator in an id is never treated as a path separator", async () => {
  const ctx = ctxFor("ss-neg-sep-");
  for (const path of [
    "/api/art-studio/character/gob%2Flin",
    "/api/art-studio/character/..%2F..%2Flibrary",
    "/api/art-studio/character/%2e%2e/library",
    "/api/art-studio/character/Goblin",
    "/api/art-studio/character/goblin%00",
    // An encoded dot-segment that climbs back to a real route: url.pathname resolves this to
    // /api/art-studio/library, so a router reading the parsed path would serve the library.
    "/api/art-studio/character/%2e%2e/library",
    "/api/art-studio/images/%2e%2e/library",
    "/api/art-studio/character/./goblin",
  ]) {
    const r = res();
    assert.equal(await handleApi(request("GET", path), r, ctx), true, path);
    assert.equal(r.statusCode, 404, path);
    assert.ok(!String(r.body).includes('"spriteSet"'), path);
    assert.ok(!String(r.body).includes('"entries"'), path);
  }
});

test("a path outside the API prefix is deferred, not mis-sliced into a route", async () => {
  const ctx = ctxFor("ss-neg-prefix-");
  for (const path of ["/library", "/api/sprite-studioX/library", "/api/art-studio"]) {
    const r = res();
    assert.equal(await handleApi(request("GET", path), r, ctx), false, path);
    assert.equal(r.statusCode, null, path);
  }
});

test("a known path with the wrong method is a 404, never a fallthrough to another route", async () => {
  const ctx = ctxFor("ss-neg-method-");
  for (const [method, path] of [
    ["DELETE", "/api/art-studio/library"],
    ["PUT", "/api/art-studio/character/goblin"],
    ["PATCH", "/api/art-studio/character/goblin/references"],
    ["GET", "/api/art-studio/character/goblin/reference/primary"],
  ]) {
    const r = res();
    await handleApi(request(method, path, { displayName: "x" }), r, ctx);
    assert.equal(r.statusCode, 404, `${method} ${path}`);
  }
});

// ---------------------------------------------------------------- If-Match

test("a non-numeric If-Match is a BAD_FIELD, not a silent NaN conflict", async () => {
  const ctx = ctxFor("ss-neg-ifmatch-");
  for (const value of ["abc", "", "1.5", "-1", "1 2"]) {
    const r = res();
    await handleApi(
      request(
        "PATCH",
        "/api/art-studio/character/goblin",
        { displayName: "x" },
        {
          "if-match": value,
        },
      ),
      r,
      ctx,
    );
    assert.equal(r.statusCode, 400, JSON.stringify(value));
    assert.equal(r.json().code, "BAD_FIELD");
  }
});

test("a quoted If-Match entity tag is accepted", async () => {
  const ctx = ctxFor("ss-neg-ifmatch-q-");
  const r = res();
  await handleApi(
    request(
      "PATCH",
      "/api/art-studio/character/goblin",
      { displayName: "Quoted" },
      {
        "if-match": '"1"',
      },
    ),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().rev, 2);
});
