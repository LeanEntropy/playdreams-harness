import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import {
  callPicker as call,
  pickerCtx as ctxOf,
  importFixtureTake,
  makeRepo,
} from "./lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "./png-codec.mjs";
import { paths } from "./sprite-studio-paths.mjs";

const solidPng = (w, h, [r, g, b, a]) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return encodePng({ width: w, height: h, data });
};

// Overwrite a take's clean frames in place with distinct solids, EXCEPT frame 8 repeats frame 1 — so
// the seamless window is exactly 1..8, an 8-frame target loop the suggestion should land on.
function paintCraftedLoop(root) {
  const files = listFrames(paths(root).frameSetDir("hero", "walk", "t-001", "clean"));
  assert.ok(files.length >= 8, "need at least 8 clean frames for the crafted loop");
  for (const [i, path] of files.entries()) writeFileSync(path, solidPng(2, 2, [i + 1, 0, 0, 255]));
  writeFileSync(files[7], solidPng(2, 2, [1, 0, 0, 255]));
}

test("GET suggest returns the best loop window and its raw seam", async () => {
  const { repo, root } = makeRepo("ss-api-suggest-");
  importFixtureTake(root, { count: 16, size: 8 });
  paintCraftedLoop(root);
  const r = await call(ctxOf(root, repo), "GET", "suggest/hero/walk/t-001");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.order, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(r.json.score, 0);
  assert.equal(JSON.stringify(r.json).includes(root), false); // no filesystem path on the wire
});

test("GET suggest over the unmodified fixture returns a scored window", async () => {
  const { repo, root } = makeRepo("ss-api-suggest-plain-");
  importFixtureTake(root, { count: 16, size: 8 });
  const r = await call(ctxOf(root, repo), "GET", "suggest/hero/walk/t-001");
  assert.equal(r.status, 200);
  assert.ok(r.json.order.length >= 2, "a suggestion is a loop of at least two frames");
  assert.equal(typeof r.json.score, "number");
});

test("GET suggest: too few clean frames has nothing to suggest, not an error", async () => {
  const { repo, root } = makeRepo("ss-api-suggest-thin-");
  importFixtureTake(root, { count: 1, size: 8 });
  const r = await call(ctxOf(root, repo), "GET", "suggest/hero/walk/t-001");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.order, []);
  assert.equal(r.json.score, null);
});

test("GET suggest refuses an unknown take, a bad id shape and a wrong method", async () => {
  const { repo, root } = makeRepo("ss-api-suggest-refuse-");
  importFixtureTake(root, { count: 8, size: 8 });
  const ctx = ctxOf(root, repo);
  assert.equal((await call(ctx, "GET", "suggest/hero/walk/t-009")).status, 404);
  assert.equal((await call(ctx, "GET", "suggest/hero/walk/t-1")).status, 404);
  assert.equal((await call(ctx, "POST", "suggest/hero/walk/t-001", {})).status, 404);
  assert.equal(
    (
      await call(ctx, "GET", "suggest/hero/walk/t-001", undefined, {
        "x-sprite-studio-token": "nope",
      })
    ).status,
    403,
  );
});
