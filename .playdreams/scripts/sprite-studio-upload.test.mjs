import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import {
  promoteUpload,
  rateLimiter,
  receiveUpload,
  UPLOAD_LIMITS,
} from "./sprite-studio-upload.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

const tmpEntries = (root) => readdirSync(paths(root).tmp);

function req(body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const stream = Readable.from([buf]);
  stream.headers = {
    "content-type": "image/png",
    "content-length": String(buf.length),
    ...headers,
  };
  stream.method = "POST";
  return stream;
}

/** A request that emits `chunks` and then stalls forever — the slow-loris shape. */
function stalledReq(chunks, headers = {}) {
  const stream = new Readable({ read() {} });
  for (const c of chunks) stream.push(c);
  stream.headers = { "content-type": "image/png", "content-length": "999999", ...headers };
  stream.method = "POST";
  return stream;
}

const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

test("an absent Content-Length is refused before a byte is read", async () => {
  const root = store("ss-up-len-");
  const r = req(validPng);
  delete r.headers["content-length"];
  await assert.rejects(
    () => receiveUpload(r, { root }),
    (e) => e.code === "LENGTH_REQUIRED",
  );
  assert.deepEqual(tmpEntries(root), [], "nothing was staged");
});

test("a non-decimal or duplicated Content-Length is refused, never coerced", async () => {
  const root = store("ss-up-len2-");
  for (const v of ["0x10", " 10 ", "1e3", "+10", "10, 20", "10.0", "-10", "0"])
    await assert.rejects(
      () => receiveUpload(req(validPng, { "content-length": v }), { root }),
      (e) => e.code === "LENGTH_REQUIRED",
      `Content-Length "${v}" must not be coerced into a number`,
    );
});

test("a declared length over the cap is refused before a byte is read", async () => {
  const root = store("ss-up-cap-");
  await assert.rejects(
    () => receiveUpload(req(validPng, { "content-length": String(9 * 1024 * 1024) }), { root }),
    (e) => e.code === "UPLOAD_TOO_LARGE",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a body that exceeds its declared length is aborted mid-stream", async () => {
  const root = store("ss-up-lie-");
  await assert.rejects(
    () => receiveUpload(req(validPng, { "content-length": "10" }), { root }),
    (e) => e.code === "UPLOAD_TOO_LARGE",
  );
  assert.deepEqual(tmpEntries(root), [], "the staging file is removed on the over-size path");
});

test("a body SHORTER than its declared length is refused, not silently accepted", async () => {
  const root = store("ss-up-short-");
  await assert.rejects(
    () => receiveUpload(req(validPng, { "content-length": String(validPng.length + 1) }), { root }),
    (e) => e.code === "UPLOAD_TRUNCATED",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("the byte cap binds even when the declared length is under it", async () => {
  const root = store("ss-up-cap2-");
  await assert.rejects(
    () => receiveUpload(req(validPng), { root, limits: { ...UPLOAD_LIMITS, maxBytes: 16 } }),
    (e) => e.code === "UPLOAD_TOO_LARGE",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a wrong content type and a lying content type are both refused", async () => {
  const root = store("ss-up-type-");
  await assert.rejects(
    () => receiveUpload(req(validPng, { "content-type": "image/gif" }), { root }),
    (e) => e.code === "BAD_CONTENT_TYPE",
  );
  await assert.rejects(
    () =>
      receiveUpload(req(Buffer.from("GIF89a-not-an-image"), { "content-type": "image/png" }), {
        root,
      }),
    (e) => e.code === "BAD_MAGIC",
  );
  assert.deepEqual(tmpEntries(root), [], "neither refusal leaves a staged file");
});

test("a content type naming an Object.prototype key is refused, not looked up", async () => {
  const root = store("ss-up-proto-");
  for (const t of ["constructor", "toString", "__proto__", "hasOwnProperty"])
    await assert.rejects(
      () => receiveUpload(req(validPng, { "content-type": t }), { root }),
      (e) => e.code === "BAD_CONTENT_TYPE",
      `"${t}" must not resolve through the prototype chain`,
    );
});

test("an absent content type is refused", async () => {
  const root = store("ss-up-notype-");
  const r = req(validPng);
  delete r.headers["content-type"];
  await assert.rejects(
    () => receiveUpload(r, { root }),
    (e) => e.code === "BAD_CONTENT_TYPE",
  );
});

test("image/png with parameters and odd case is still image/png", async () => {
  const root = store("ss-up-params-");
  const { tmpPath } = await receiveUpload(
    req(validPng, { "content-type": " IMAGE/PNG ; charset=binary " }),
    { root },
  );
  assert.ok(existsSync(tmpPath));
});

test("a jpeg body declared as image/png is refused at the wire", async () => {
  const root = store("ss-up-cross-");
  const jpegish = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 7)]);
  await assert.rejects(
    () => receiveUpload(req(jpegish, { "content-type": "image/png" }), { root }),
    (e) => e.code === "BAD_MAGIC",
  );
});

test("a body too short to carry magic is refused", async () => {
  const root = store("ss-up-tiny-");
  await assert.rejects(
    () => receiveUpload(req(Buffer.from([0x89, 0x50])), { root }),
    (e) => e.code === "BAD_MAGIC",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("no rejection message carries the staging path or the store root", async () => {
  const root = store("ss-up-leak-");
  const leaks = [];
  const collect = async (fn) => {
    try {
      await fn();
    } catch (e) {
      leaks.push(`${e.message}`);
    }
  };
  await collect(() => receiveUpload(req(validPng, { "content-type": "image/gif" }), { root }));
  await collect(() => receiveUpload(req(Buffer.from("GIF89a-nope")), { root }));
  await collect(() => receiveUpload(req(validPng, { "content-length": "10" }), { root }));
  await collect(() => receiveUpload(stalledReq([validPng.subarray(0, 16)]), { root, idleMs: 25 }));
  assert.equal(leaks.length, 4, "each call must have rejected");
  for (const m of leaks) {
    assert.ok(!m.includes(root), `message leaks the store root: ${m}`);
    assert.ok(!m.includes(".part"), `message leaks the staging file: ${m}`);
    assert.ok(!m.includes("tmp"), `message leaks the staging directory: ${m}`);
  }
});

test("a valid upload lands in tmp/ and is promoted into the store as a re-encoded PNG", async () => {
  const root = store("ss-up-ok-");
  const { tmpPath, bytes } = await receiveUpload(req(validPng), { root });
  assert.equal(bytes, validPng.length);
  assert.ok(tmpPath.includes("tmp"));
  assert.ok(existsSync(tmpPath));
  const opts = { characterId: "goblin", tmpPath, label: "3/4 turn", makePrimary: true, now: NOW };
  const r = promoteUpload(root, opts);
  assert.deepEqual([r.imageId, r.bound], ["i-001", "goblin"]);
  assert.equal(readImage(root, r.imageId).source, "uploaded");
  assert.equal(readCharacter(root, "goblin").identity.references[0].imageId, r.imageId);
  assert.equal(existsSync(tmpPath), false, "the staging file is cleared on promotion");
});

test("two concurrent uploads get distinct staging files and both survive", async () => {
  const root = store("ss-up-race-");
  const [a, b] = await Promise.all([
    receiveUpload(req(validPng), { root }),
    receiveUpload(req(validPng), { root }),
  ]);
  assert.notEqual(a.tmpPath, b.tmpPath);
  assert.ok(existsSync(a.tmpPath) && existsSync(b.tmpPath));
  assert.equal(tmpEntries(root).length, 2);
});

// Without the three-flag settle protocol this test HANGS: the success path has already begun
// flushing, a single `settled` flag makes the sink's error unreportable, and the promise never
// settles. `deps.createStream` is the house injection idiom, here so a staging-write failure
// can be provoked without filling a disk.
test("the magic peek buffer never grows past the longest signature", async () => {
  const root = store("ss-up-peek-");
  // One 4MB chunk: a peek buffer that copies whole chunks would hold 4MB for the request.
  const big = encodePng({ width: 512, height: 512, data: Buffer.alloc(512 * 512 * 4, 17) });
  const { bytes } = await receiveUpload(req(big), { root });
  assert.equal(bytes, big.length);
});

// Destroying the request on a mid-stream rejection tears down the socket, so the route's
// res.writeHead(413) has nowhere to go and every non-leaking rejection message this module works
// so hard on reaches the client as a bare connection reset.
// A live socket, NOT Readable.from: that helper sets autoDestroy and tears its own stream down
// after `end`, so `destroyed` would read true no matter what this module did. The first version
// of this test measured the fixture instead of the code.
function liveReq(buf) {
  const stream = new Readable({ read() {}, autoDestroy: false });
  stream.push(buf);
  stream.headers = {
    "content-type": "image/png",
    "content-length": String(buf.length + 1000),
  };
  stream.method = "POST";
  return stream;
}

test("a mid-stream rejection leaves the request alive so the route can still respond", async () => {
  const root = store("ss-up-alive-");
  const r = liveReq(Buffer.from("GIF89a-not-an-image"));
  await assert.rejects(
    () => receiveUpload(r, { root }),
    (e) => e.code === "BAD_MAGIC",
  );
  assert.equal(r.destroyed, false, "the request was destroyed; the route cannot answer");
  assert.equal(r.isPaused(), true, "the body must stop being consumed even though it survives");
  assert.deepEqual(tmpEntries(root), []);
});

test("destroyOnFail restores the hard teardown for a caller that wants it", async () => {
  const root = store("ss-up-hard-");
  const r = liveReq(Buffer.from("GIF89a-not-an-image"));
  await assert.rejects(
    () => receiveUpload(r, { root, destroyOnFail: true }),
    (e) => e.code === "BAD_MAGIC",
  );
  assert.equal(r.destroyed, true);
});

// The hourly cap is only a cap if something spends it. Taking the limiter as a parameter makes
// wiring it the default and skipping it the deliberate act, rather than an obligation recorded
// in prose that a future route task has to remember.
test("a supplied rate limiter is spent before a byte is read", async () => {
  const root = store("ss-up-limiter-");
  const limiter = rateLimiter({ ...UPLOAD_LIMITS, maxPerHour: 1 });
  const first = await receiveUpload(req(validPng), { root, limiter, characterId: "goblin" });
  assert.ok(existsSync(first.tmpPath));
  await assert.rejects(
    () => receiveUpload(req(validPng), { root, limiter, characterId: "goblin" }),
    (e) => e.code === "RATE_LIMITED",
  );
  assert.equal(tmpEntries(root).length, 1, "the refused upload staged nothing");
  await receiveUpload(req(validPng), { root, limiter, characterId: "orc" });
  assert.equal(tmpEntries(root).length, 2, "a different character has its own window");
});

test("a rate limiter without a characterId is refused rather than silently unenforced", async () => {
  const root = store("ss-up-limiter-id-");
  const limiter = rateLimiter(UPLOAD_LIMITS);
  await assert.rejects(
    () => receiveUpload(req(validPng), { root, limiter }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.deepEqual(tmpEntries(root), []);
});
