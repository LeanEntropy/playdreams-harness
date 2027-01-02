import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createCompanionServer, spriteStudioContext } from "./companion-serve.mjs";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import {
  callPicker as call,
  pickerCtx as ctxOf,
  importFixtureTake,
  makeRepo,
  STORE_DEPS,
} from "./lib/sprite-studio-take-fixture.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { parseMediaUrl } from "./sprite-studio-media.mjs";

test("GET takes lists every current take with a thumbnail url", async () => {
  const { repo, root } = makeRepo("ss-api-takes-");
  importFixtureTake(root, { count: 3 });
  const r = await call(ctxOf(root, repo), "GET", "takes");
  assert.equal(r.status, 200);
  assert.equal(parseMediaUrl(r.json.takes[0].thumbUrl).index, 1);
});

test("GET frames returns one media url per clean frame, in order, and no filesystem path", async () => {
  const { repo, root } = makeRepo("ss-api-frames-");
  importFixtureTake(root, { count: 5 });
  const r = await call(ctxOf(root, repo), "GET", "frames/hero/walk/t-001");
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.json.frames.map((f) => parseMediaUrl(f.url).index),
    [1, 2, 3, 4, 5],
  );
  assert.equal(JSON.stringify(r.json).includes(root), false);
});

test("refusals: no token, unknown take, bad id shapes, wrong method", async () => {
  const { repo, root } = makeRepo("ss-api-picker-refuse-");
  importFixtureTake(root, { count: 2 });
  const ctx = ctxOf(root, repo);
  assert.equal(
    (await call(ctx, "GET", "takes", undefined, { "x-sprite-studio-token": "nope" })).status,
    403,
  );
  assert.equal((await call(ctx, "GET", "frames/hero/walk/t-009")).status, 404);
  assert.equal((await call(ctx, "GET", "frames/hero/walk/t-1")).status, 404);
  assert.equal((await call(ctx, "GET", "frames/hero/%2e%2e/t-001")).status, 404);
  assert.equal((await call(ctx, "POST", "takes", {})).status, 404);
});

test("a path the picker does not own is declined with nothing written", async () => {
  const { repo, root } = makeRepo("ss-api-picker-decline-");
  const r = res();
  assert.equal(
    await handlePickerApi(request("GET", "/api/art-studio/library"), r, ctxOf(root, repo)),
    false,
  );
  assert.equal(r.statusCode, null);
});

test("through the real server the picker routes answer ahead of the library router", async () => {
  const { repo, root } = makeRepo("ss-api-picker-mount-");
  mkdirSync(join(repo, "docs/companion"), { recursive: true });
  writeFileSync(join(repo, "docs/companion/index.html"), "<h1>companion</h1>");
  importFixtureTake(root, { count: 2 });
  const ss = spriteStudioContext({ root: repo, port: 0, env: {}, storeDeps: STORE_DEPS });
  const server = createCompanionServer({ root: repo, spriteStudio: ss });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ss.port = server.address().port;
  try {
    const got = await fetch(`http://127.0.0.1:${ss.port}/api/art-studio/takes`, {
      headers: { "X-Sprite-Studio-Token": ss.token },
    });
    assert.equal(got.status, 200);
    assert.equal((await got.json()).takes.length, 1);
  } finally {
    server.close();
  }
});
