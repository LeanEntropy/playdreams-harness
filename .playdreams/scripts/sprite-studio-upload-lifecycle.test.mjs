// The LIFECYCLE of a streaming upload that never completes normally: a slow-loris stall, an
// endless trickle inside the idle window, a mid-stream abort, a socket that closes without
// ending, a staging write that fails while flushing, and a store root that is not there. Every
// one of them must settle the promise and leave tmp/ empty - a hang here holds a socket, a
// timer and a file forever. The wire's validation cases are in sprite-studio-upload.test.mjs.
import assert from "node:assert/strict";
import { createWriteStream, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";
import { receiveUpload } from "./sprite-studio-upload.mjs";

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

/** A request that emits `chunks` and then stalls forever - the slow-loris shape. */
function stalledReq(chunks, headers = {}) {
  const stream = new Readable({ read() {} });
  for (const c of chunks) stream.push(c);
  stream.headers = { "content-type": "image/png", "content-length": "999999", ...headers };
  stream.method = "POST";
  return stream;
}

const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

test("a stalled body is timed out and its staging file removed (slow loris)", async () => {
  const root = store("ss-up-loris-");
  await assert.rejects(
    () => receiveUpload(stalledReq([validPng.subarray(0, 16)]), { root, idleMs: 25 }),
    (e) => e.code === "UPLOAD_TIMEOUT",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a body that trickles forever inside the idle window still hits the total cap", async () => {
  const root = store("ss-up-total-");
  const stream = new Readable({ read() {} });
  stream.headers = { "content-type": "image/png", "content-length": "999999" };
  stream.method = "POST";
  const beat = setInterval(() => stream.push(validPng.subarray(0, 8)), 5);
  try {
    await assert.rejects(
      () => receiveUpload(stream, { root, idleMs: 10_000, totalMs: 40 }),
      (e) => e.code === "UPLOAD_TIMEOUT",
    );
  } finally {
    clearInterval(beat);
  }
  assert.deepEqual(tmpEntries(root), []);
});

test("a mid-stream abort rejects and leaves no staging file", async () => {
  const root = store("ss-up-abort-");
  const stream = new Readable({ read() {} });
  stream.headers = { "content-type": "image/png", "content-length": "999999" };
  stream.method = "POST";
  stream.push(validPng.subarray(0, 16));
  setTimeout(() => stream.destroy(new Error("socket hang up")), 10);
  await assert.rejects(
    () => receiveUpload(stream, { root }),
    (e) => e.code === "UPLOAD_ABORTED",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a stream that closes without ending rejects and leaves no staging file", async () => {
  const root = store("ss-up-close-");
  const stream = new Readable({ read() {} });
  stream.headers = { "content-type": "image/png", "content-length": "999999" };
  stream.method = "POST";
  stream.push(validPng.subarray(0, 16));
  setTimeout(() => stream.destroy(), 10);
  await assert.rejects(
    () => receiveUpload(stream, { root }),
    (e) => e.code === "UPLOAD_ABORTED",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a staging write that fails while flushing rejects instead of hanging", async () => {
  const root = store("ss-up-wfail-");
  const createStream = (path) => {
    const s = createWriteStream(path);
    const realEnd = s.end.bind(s);
    // The failure lands while flushing, and the caller's success callback still arrives — but
    // strictly AFTER the error. A fixed 50ms timer raced the real flush and lost it on a loaded box.
    s.end = (cb) => {
      realEnd(() => {
        s.emit("error", Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
        if (typeof cb === "function") setImmediate(cb);
      });
    };
    return s;
  };
  await assert.rejects(
    () => receiveUpload(req(validPng), { root }, { createStream }),
    (e) => e.code === "UPLOAD_WRITE_FAILED",
  );
  assert.deepEqual(tmpEntries(root), []);
});

test("a store root that does not exist rejects, never throws synchronously", async () => {
  const missing = join(makeTempDir("ss-up-noroot-"), "nope", STORE_REL);
  let sync = null;
  let p;
  try {
    p = receiveUpload(req(validPng), { root: missing });
  } catch (e) {
    sync = e;
  }
  assert.equal(sync, null, "receiveUpload threw past its caller's .catch()");
  await assert.rejects(
    () => p,
    (e) => e.code === "PATH_ESCAPE",
  );
});
