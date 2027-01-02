import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ctx, fakeRes, get, PORT, store, TOKEN } from "./lib/sprite-studio-media-fixture.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import {
  handleMedia,
  MEDIA_PREFIX,
  MEDIA_TYPES,
  mediaTypeFor,
  parseMediaUrl,
  resolveMedia,
} from "./sprite-studio-media.mjs";

test("the URL carries only validated ids and an integer — never a path segment", () => {
  assert.equal(MEDIA_PREFIX, "/media/art-studio/");
  assert.deepEqual(parseMediaUrl("/media/art-studio/goblin/reference/2.png"), {
    characterId: "goblin",
    kind: "reference",
    index: 2,
  });
  for (const bad of [
    "/media/art-studio/goblin/reference/2.json",
    "/media/art-studio/goblin/reference/two.png",
    "/media/art-studio/../../.env",
    "/media/art-studio/goblin/../../ledger/events.jsonl",
    "/media/art-studio/Goblin/reference/1.png",
    "/media/art-studio/goblin/sprite-set/1.png",
    "/media/art-studio/",
  ])
    assert.equal(parseMediaUrl(bad), null, bad);
});

test("a collection image is addressed by its canonical id only", () => {
  assert.deepEqual(parseMediaUrl("/media/art-studio/image/i-007.png"), {
    kind: "image",
    imageId: "i-007",
  });
  for (const bad of [
    "/media/art-studio/image/i-7.png",
    "/media/art-studio/image/i-0012.png",
    "/media/art-studio/image/i-007.json",
    "/media/art-studio/image/i-007-goblin.png",
    "/media/art-studio/images/i-007.png",
    "/media/art-studio/image/..%2Fi-007.png",
  ])
    assert.equal(parseMediaUrl(bad), null, bad);
});

test("a revision index is canonical: no zero, no padding, no unbounded digits", () => {
  assert.equal(parseMediaUrl("/media/art-studio/goblin/reference/1.png").index, 1);
  for (const bad of [
    "/media/art-studio/goblin/reference/0.png",
    "/media/art-studio/goblin/reference/007.png",
    "/media/art-studio/goblin/reference/-1.png",
    "/media/art-studio/goblin/reference/1e3.png",
    `/media/art-studio/goblin/reference/${"9".repeat(30)}.png`,
  ])
    assert.equal(parseMediaUrl(bad), null, bad);
});

test("a query string is stripped, and a non-string URL is refused rather than coerced", () => {
  assert.equal(parseMediaUrl("/media/art-studio/goblin/reference/1.png?v=2").index, 1);
  for (const bad of [undefined, null, 7, {}, [], ""])
    assert.equal(parseMediaUrl(bad), null, String(bad));
});

test("the extension allowlist is applied to the resolved path, not to the URL", () => {
  assert.deepEqual(MEDIA_TYPES, {
    ".png": "image/png",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
  });
  assert.equal(mediaTypeFor("/a/b/r-001.png"), "image/png");
  assert.equal(mediaTypeFor("/a/b/r-001.PNG"), "image/png");
  assert.equal(mediaTypeFor("/a/b/clip.mp4"), "video/mp4");
  assert.equal(mediaTypeFor("/a/b/clip.webm"), "video/webm");
  // A .png that is only a .png in the middle of the name is not media.
  for (const bad of [
    "/a/b/x.png.ini",
    "/a/b/x.png.",
    "/a/b/.gitconfig",
    "/a/b/events.jsonl",
    "/a/b/store.lock",
    "/a/b/session-token",
    "/a/b/x",
  ])
    assert.equal(mediaTypeFor(bad), null, bad);
});

test("an existing reference resolves to the bound collection image with a fixed content type", () => {
  const root = store("ss-media-ok-");
  const r = resolveMedia(root, { characterId: "goblin", kind: "reference", index: 1 });
  assert.equal(r.contentType, "image/png");
  // The bytes live in the store-level collection now, addressed by the bound image's id and slug.
  assert.ok(r.path.endsWith(join("images", "i-001-a.png")));
  assert.throws(
    () => resolveMedia(root, { characterId: "goblin", kind: "reference", index: 9 }),
    (e) => e.code === "NOT_FOUND",
  );
  // An unknown kind is refused before anything touches the filesystem.
  assert.throws(
    () => resolveMedia(root, { characterId: "goblin", kind: "clip", index: 1 }),
    (e) => e.code === "NOT_FOUND",
  );
  assert.throws(
    () => resolveMedia(root, { characterId: "ghost", kind: "reference", index: 1 }),
    (e) => e.code === "NOT_FOUND",
  );
});

test("handleMedia serves the bytes with nosniff and the same-origin CORP header", async () => {
  const root = store("ss-media-serve-");
  const res = fakeRes();
  await handleMedia(get("/media/art-studio/goblin/reference/1.png"), res, ctx(root));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "image/png");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(res.headers["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.ok(Buffer.isBuffer(res.body));
  assert.equal(res.headers["Content-Length"], String(res.body.length));
});

test("HEAD announces the length but sends no bytes", async () => {
  const root = store("ss-media-head-");
  const res = fakeRes();
  const req = get("/media/art-studio/goblin/reference/1.png");
  req.method = "HEAD";
  await handleMedia(req, res, ctx(root));
  assert.equal(res.statusCode, 200);
  assert.ok(Number(res.headers["Content-Length"]) > 0);
  assert.equal(res.body, undefined);
});

test("no token means no media, even for a valid reference", async () => {
  const root = store("ss-media-token-");
  const res = fakeRes();
  const req = get("/media/art-studio/goblin/reference/1.png");
  delete req.headers[TOKEN_HEADER];
  await handleMedia(req, res, ctx(root));
  assert.equal(res.statusCode, 403);
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
});

test("a wrong token, a rebound Host and an unusable port are each refused", async () => {
  const root = store("ss-media-gate-");
  const url = "/media/art-studio/goblin/reference/1.png";
  const ok = { [TOKEN_HEADER]: TOKEN, host: `127.0.0.1:${PORT}` };
  const cases = [
    ["wrong token", "GET", { ...ok, [TOKEN_HEADER]: "x".repeat(64) }, ctx(root), 403],
    ["rebound host", "GET", { ...ok, host: "evil.example.com" }, ctx(root), 403],
    ["repeated token header", "GET", { ...ok, [TOKEN_HEADER]: [TOKEN, TOKEN] }, ctx(root), 403],
    ["no port in ctx", "GET", ok, { root, token: TOKEN }, 500],
    // A write method with no Origin never reaches the method gate below — checkRequest refuses it
    // first. Both this and the 415 are statuses media can return, so both are observed here.
    ["write with no Origin", "POST", ok, ctx(root), 403],
    [
      "form-producible content type",
      "POST",
      { ...ok, origin: `http://127.0.0.1:${PORT}`, "content-type": "text/plain" },
      ctx(root),
      415,
    ],
  ];
  for (const [name, method, headers, c, status] of cases) {
    const res = fakeRes();
    await handleMedia({ method, url, headers }, res, c);
    assert.equal(res.statusCode, status, name);
    assert.equal(res.headers["X-Content-Type-Options"], "nosniff", name);
    assert.ok(!String(res.body).includes(TOKEN), name);
  }
});

test("media is read-only: a token-bearing write method never reaches the resolver", async () => {
  const root = store("ss-media-method-");
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", "", undefined]) {
    const res = fakeRes();
    const req = get("/media/art-studio/goblin/reference/1.png");
    req.method = method;
    // A cross-origin write would carry these; the method gate refuses it regardless.
    req.headers.origin = `http://127.0.0.1:${PORT}`;
    req.headers["content-type"] = "application/json";
    await handleMedia(req, res, ctx(root));
    assert.equal(res.statusCode, 405, String(method));
  }
});

test("the handler serves nothing but the allowlisted media — no json, ledger, lock or token", async () => {
  const root = store("ss-media-deny-");
  for (const url of [
    "/media/art-studio/goblin/sprite-set.json",
    "/media/art-studio/ledger/events.jsonl",
    "/media/art-studio/session-token",
    "/media/art-studio/goblin/store.lock",
    "/media/art-studio/tmp/anything.png",
  ]) {
    const res = fakeRes();
    await handleMedia(get(url), res, ctx(root));
    assert.equal(res.statusCode, 404, url);
  }
});
