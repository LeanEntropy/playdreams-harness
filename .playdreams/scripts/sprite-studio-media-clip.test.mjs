// The clip kind: a take's kept source video, streamed with HTTP Range so a <video> can seek. The
// image kinds are sent whole; this one is the only media served as byte ranges (206) with a 416 for
// an out-of-bounds request. Faults stay distinct: no token is 403, an absent clip is 404, and an
// unsatisfiable range is 416 — never collapsed into one another.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { clipUrl, handleMedia, parseMediaUrl, resolveMedia } from "./sprite-studio-media.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";
import { allocateTake, writeTakeRecord } from "./sprite-studio-takes.mjs";

// This suite builds its own store rather than reusing lib/sprite-studio-media-fixture.mjs: a clip
// take needs no reference image, and the shared fixture is (at time of writing) blocked by an
// unrelated stale import (`addReference`, renamed to `bindReference` in the references module). The
// four request helpers below mirror that fixture's, minus the poisoned reference bootstrap.
const NOW = () => "2026-09-09T10:00:00.000Z";
const CLIP_BYTES = 500;
const PORT = 4178;
const TOKEN = "t".repeat(64);

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(b) {
      this.body = b;
    },
  };
}

const get = (url, extra = {}) => ({
  method: "GET",
  url,
  headers: { host: `127.0.0.1:${PORT}`, [TOKEN_HEADER]: TOKEN, ...extra },
});

const ctx = (root) => ({ root, port: PORT, token: TOKEN });

/** Add an action with one take. `file` names the kept clip on disk; `null` is a take with no clip. */
function addClipTake(root, { actionId, file, size = CLIP_BYTES }) {
  addAction(root, "goblin", { actionId, label: actionId, kind: "loop", now: NOW });
  const { takeId } = allocateTake(root, "goblin", actionId, { now: NOW });
  const dir = paths(root).takeDir("goblin", actionId, takeId);
  mkdirSync(dir, { recursive: true });
  let bytes = null;
  if (file) {
    bytes = Buffer.from(Array.from({ length: size }, (_, i) => i % 256));
    writeFileSync(join(dir, file), bytes);
  }
  writeTakeRecord(root, "goblin", actionId, takeId, {
    takeId,
    characterId: "goblin",
    actionId,
    source: "imported-video",
    clip: file
      ? { file, sha256: "0".repeat(64), bytes: size, width: 96, height: 96, durationSec: 1 }
      : null,
    sourceFps: 12,
    rawCount: size,
    cleanCount: size,
    createdAt: NOW(),
  });
  return { takeId, bytes };
}

const clipReq = (actionId, takeId, ext, headers = {}) =>
  get(`/media/art-studio/goblin/clip/${actionId}/${takeId}.${ext}`, headers);

test("a clip url carries only ids and an mp4/webm ext — never a path", () => {
  assert.deepEqual(parseMediaUrl("/media/art-studio/goblin/clip/spin/t-001.mp4"), {
    kind: "clip",
    characterId: "goblin",
    actionId: "spin",
    takeId: "t-001",
    ext: "mp4",
  });
  assert.equal(parseMediaUrl("/media/art-studio/goblin/clip/spin/t-002.webm").ext, "webm");
  assert.equal(
    clipUrl({ characterId: "goblin", actionId: "spin", takeId: "t-001", ext: "mp4" }),
    "/media/art-studio/goblin/clip/spin/t-001.mp4",
  );
  for (const bad of [
    "/media/art-studio/goblin/clip/spin/t-001.mov", // not on the allowlist
    "/media/art-studio/goblin/clip/spin/t-001.png",
    "/media/art-studio/goblin/clip/spin/t-1.mp4", // non-canonical take
    "/media/art-studio/Goblin/clip/spin/t-001.mp4", // uppercase id
    "/media/art-studio/goblin/clip/spin/clip.mp4", // leaf must be the take id
    "/media/art-studio/goblin/clip/spin/t-001/extra.mp4",
    "/media/art-studio/goblin/clip/../spin/t-001.mp4",
  ])
    assert.equal(parseMediaUrl(bad), null, bad);
});

test("an existing clip resolves to a contained video file with the right content type", () => {
  const root = store("ss-clip-resolve-");
  const { takeId } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const r = resolveMedia(root, {
    kind: "clip",
    characterId: "goblin",
    actionId: "spin",
    takeId,
    ext: "mp4",
  });
  assert.equal(r.contentType, "video/mp4");
  assert.ok(r.path.endsWith(join(takeId, "clip.mp4")));
  // The url ext must match the stored clip's ext — a .webm url for an mp4 clip is not found.
  assert.throws(
    () =>
      resolveMedia(root, {
        kind: "clip",
        characterId: "goblin",
        actionId: "spin",
        takeId,
        ext: "webm",
      }),
    (e) => e.code === "NOT_FOUND",
  );
});

test("Range: bytes=0-99 is a 206 of exactly 100 bytes with a Content-Range", async () => {
  const root = store("ss-clip-206-");
  const { takeId, bytes } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const res = fakeRes();
  await handleMedia(clipReq("spin", takeId, "mp4", { range: "bytes=0-99" }), res, ctx(root));
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Type"], "video/mp4");
  assert.equal(res.headers["Content-Length"], "100");
  assert.equal(res.headers["Content-Range"], `bytes 0-99/${CLIP_BYTES}`);
  assert.equal(res.headers["Accept-Ranges"], "bytes");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(res.body.length, 100);
  assert.deepEqual([...res.body], [...bytes.subarray(0, 100)]);
});

test("an open-ended range streams the whole clip as a 206 of the real bytes", async () => {
  const root = store("ss-clip-full-");
  const { takeId, bytes } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const res = fakeRes();
  await handleMedia(clipReq("spin", takeId, "mp4", { range: "bytes=0-" }), res, ctx(root));
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Range"], `bytes 0-${CLIP_BYTES - 1}/${CLIP_BYTES}`);
  assert.deepEqual([...res.body], [...bytes]);
});

test("a range past the end is a 416 with Content-Range: bytes */size and no body bytes", async () => {
  const root = store("ss-clip-416-");
  const { takeId } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const res = fakeRes();
  await handleMedia(
    clipReq("spin", takeId, "mp4", { range: `bytes=${CLIP_BYTES}-${CLIP_BYTES + 50}` }),
    res,
    ctx(root),
  );
  assert.equal(res.statusCode, 416);
  assert.equal(res.headers["Content-Range"], `bytes */${CLIP_BYTES}`);
  assert.equal(res.headers["Accept-Ranges"], "bytes");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.ok(!res.body);
});

test("a HEAD with a range announces the slice length but sends no bytes", async () => {
  const root = store("ss-clip-head-");
  const { takeId } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const req = clipReq("spin", takeId, "mp4", { range: "bytes=0-99" });
  req.method = "HEAD";
  const res = fakeRes();
  await handleMedia(req, res, ctx(root));
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Length"], "100");
  assert.equal(res.body, undefined);
});

test("a take with no clip is a 404, distinct from a bad id", async () => {
  const root = store("ss-clip-none-");
  const { takeId } = addClipTake(root, { actionId: "still", file: null });
  const res = fakeRes();
  await handleMedia(clipReq("still", takeId, "mp4"), res, ctx(root));
  assert.equal(res.statusCode, 404);
});

test("a clip whose stored ext is not on the allowlist is a 404", async () => {
  const root = store("ss-clip-ext-");
  const { takeId } = addClipTake(root, { actionId: "spin", file: "clip.mov" });
  const res = fakeRes();
  // The only url that could name it (.mov) does not parse; the .mp4 url mismatches the stored ext.
  await handleMedia(clipReq("spin", takeId, "mp4"), res, ctx(root));
  assert.equal(res.statusCode, 404);
});

test("no token means no clip, even for a real take", async () => {
  const root = store("ss-clip-token-");
  const { takeId } = addClipTake(root, { actionId: "spin", file: "clip.mp4" });
  const req = clipReq("spin", takeId, "mp4", { range: "bytes=0-99" });
  delete req.headers[TOKEN_HEADER];
  const res = fakeRes();
  await handleMedia(req, res, ctx(root));
  assert.equal(res.statusCode, 403);
  assert.ok(!String(res.body).includes(TOKEN));
});
