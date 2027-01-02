import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { PORT, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { callPicker, makeRepo, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { clipKindFor, sniffClip } from "./sprite-studio-clip-limits.mjs";
import { enqueueImport, idle, readUploadStatus } from "./sprite-studio-import-queue.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { PROGRESS_PREFIX } from "./sprite-studio-progress.mjs";

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64)]);

function fakeSpawn(result) {
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([cmd, args]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      if (result.stdout) child.stdout.emit("data", Buffer.from(result.stdout));
      if (result.stderr) child.stderr.emit("data", Buffer.from(result.stderr));
      child.emit("close", result.code);
    });
    return child;
  };
  return { spawn, calls };
}

function upload(ctx, bytes, type, path = "upload/hero/jump") {
  const stream = Readable.from([bytes]);
  stream.method = "POST";
  stream.url = `/api/art-studio/${path}`;
  stream.headers = {
    host: `127.0.0.1:${PORT}`,
    origin: `http://127.0.0.1:${PORT}`,
    "x-sprite-studio-token": TOKEN,
    "content-type": type,
    "content-length": String(bytes.length),
  };
  const r = {
    statusCode: null,
    body: null,
    writeHead(c) {
      this.statusCode = c;
    },
    end(b) {
      this.body = b;
    },
  };
  return handlePickerApi(stream, r, ctx).then(() => ({
    status: r.statusCode,
    json: JSON.parse(r.body),
  }));
}

test("clip types and magic bytes agree or the upload is refused", () => {
  assert.deepEqual(
    [
      clipKindFor("video/mp4"),
      clipKindFor("video/quicktime; x=1"),
      clipKindFor("video/webm"),
      clipKindFor("image/png"),
    ],
    ["mp4", "mp4", "webm", null],
  );
  assert.deepEqual(
    [sniffClip(MP4), sniffClip(WEBM), sniffClip(Buffer.from("hello world"))],
    ["mp4", "webm", null],
  );
});

test("an uploaded clip is staged, imported by the console path in a child process, and its status reaches done", async () => {
  const { repo, root } = makeRepo("ss-upload-ok-");
  const fake = fakeSpawn({
    code: 0,
    stdout: JSON.stringify({ ok: true, characterId: "hero", actionId: "jump", takeId: "t-001" }),
  });
  const ctx = { ...pickerCtx(root, repo), importDeps: { spawn: fake.spawn } };
  const r = await upload(ctx, MP4, "video/mp4");
  assert.equal(r.status, 202);
  await idle();
  const [cmd, args] = fake.calls[0];
  assert.equal(cmd, process.execPath);
  assert.deepEqual(args.slice(1, 7), ["--repo", repo, "--character", "hero", "--action", "jump"]);
  assert.match(args[args.indexOf("--video") + 1], /\.mp4$/);
  assert.equal(JSON.stringify(r.json).includes(root), false, "no path on the wire");
  const status = await callPicker(ctx, "GET", `upload/${r.json.uploadId}`);
  assert.deepEqual([status.json.state, status.json.takeId], ["done", "t-001"]);
  assert.equal(
    existsSync(args[args.indexOf("--video") + 1]),
    false,
    "the staged clip is removed once imported",
  );
});

test("a failed import is reported as failed with the importer's message, and no staging file is left", async () => {
  const { repo, root } = makeRepo("ss-upload-fail-");
  const fake = fakeSpawn({
    code: 1,
    stderr: "[X] sprite-studio-import: ffmpeg not found. install it",
  });
  const ctx = { ...pickerCtx(root, repo), importDeps: { spawn: fake.spawn } };
  const r = await upload(ctx, WEBM, "video/webm");
  await idle();
  const status = readUploadStatus(root, r.json.uploadId);
  assert.equal(status.state, "failed");
  assert.match(status.error, /ffmpeg not found/);
  assert.deepEqual(
    readdirSync(paths(root).tmp).filter((n) => /\.(part|mp4|webm)$/.test(n)),
    [],
  );
});

test("refusals: wrong magic, wrong type, JSON body, bad ids, unknown upload id, no token", async () => {
  const { repo, root } = makeRepo("ss-upload-refuse-");
  const ctx = { ...pickerCtx(root, repo), importDeps: { spawn: fakeSpawn({ code: 0 }).spawn } };
  assert.equal((await upload(ctx, WEBM, "video/mp4")).status, 415);
  assert.equal((await upload(ctx, MP4, "image/png")).status, 415);
  assert.equal((await upload(ctx, MP4, "application/json")).status, 415);
  assert.equal((await upload(ctx, MP4, "video/mp4", "upload/Hero/jump")).status, 404);
  assert.equal(
    (await callPicker(ctx, "GET", "upload/00000000-0000-0000-0000-000000000000")).status,
    404,
  );
  assert.equal((await callPicker(ctx, "GET", "upload/../x")).status, 404);
  assert.equal(
    (await callPicker(ctx, "GET", "takes", undefined, { "x-sprite-studio-token": "no" })).status,
    403,
  );
});

// A spawn that hands the test the child so it can drive the import step by step.
function drivableSpawn() {
  let child;
  let started;
  const ready = new Promise((res) => {
    started = res;
  });
  const spawn = () => {
    child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    started();
    return child;
  };
  return { spawn, ready: () => ready.then(() => child) };
}

test("progress counts reach the upload status while extracting, and done replaces them", async () => {
  const { repo, root } = makeRepo("ss-upload-progress-");
  const d = drivableSpawn();
  const ctx = { ...pickerCtx(root, repo), importDeps: { spawn: d.spawn } };
  const r = await upload(ctx, MP4, "video/mp4");
  const child = await d.ready();
  child.stderr.emit(
    "data",
    Buffer.from(`${PROGRESS_PREFIX}${JSON.stringify({ raw: 48, clean: 17, total: 48 })}\n`),
  );
  const mid = readUploadStatus(root, r.json.uploadId);
  assert.deepEqual([mid.state, mid.raw, mid.clean, mid.total], ["extracting", 48, 17, 48]);
  child.stdout.emit(
    "data",
    Buffer.from(
      JSON.stringify({ ok: true, characterId: "hero", actionId: "jump", takeId: "t-001" }),
    ),
  );
  child.emit("close", 0);
  await idle();
  const done = readUploadStatus(root, r.json.uploadId);
  assert.deepEqual([done.state, done.takeId, done.clean], ["done", "t-001", undefined]);
});

test("a failure after partial progress lands as failed, never stuck at a partial count", async () => {
  const { repo, root } = makeRepo("ss-upload-progress-fail-");
  const d = drivableSpawn();
  const ctx = { ...pickerCtx(root, repo), importDeps: { spawn: d.spawn } };
  const r = await upload(ctx, MP4, "video/mp4");
  const child = await d.ready();
  child.stderr.emit(
    "data",
    Buffer.from(`${PROGRESS_PREFIX}${JSON.stringify({ raw: 48, clean: 30, total: 48 })}\n`),
  );
  child.stderr.emit("data", Buffer.from("[X] sprite-studio-import: the clean pass crashed\n"));
  child.emit("close", 1);
  await idle();
  const s = readUploadStatus(root, r.json.uploadId);
  assert.equal(s.state, "failed");
  assert.match(s.error, /clean pass crashed/);
  assert.equal(s.clean, undefined, "the failed status carries no partial count");
});

test("enqueued imports run one at a time", async () => {
  const { repo, root } = makeRepo("ss-upload-serial-");
  let running = 0;
  let peak = 0;
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    running++;
    peak = Math.max(peak, running);
    setTimeout(() => {
      running--;
      child.emit("close", 1);
    }, 20);
    return child;
  };
  const ctx = pickerCtx(root, repo);
  for (let i = 0; i < 3; i++)
    enqueueImport(
      ctx,
      { characterId: "hero", actionId: "jump", stagedPath: null, kind: "mp4" },
      { spawn },
    );
  await idle();
  assert.equal(peak, 1);
});
