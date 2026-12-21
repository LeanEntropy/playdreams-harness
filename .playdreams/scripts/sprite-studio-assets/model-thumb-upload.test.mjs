// The browser half of model thumbnails (model-thumb-upload.js): the fitted size stays inside the
// server's 16..256 limits with the aspect kept, and the upload posts raw PNG with the token.
import assert from "node:assert/strict";
import { test } from "node:test";
import { thumbSize, uploadThumb } from "./model-thumb-upload.js";

test("thumbSize fits the long side to 256 and clamps the short side to 16", () => {
  assert.deepEqual(thumbSize(800, 600), { w: 256, h: 192 });
  assert.deepEqual(thumbSize(600, 800), { w: 192, h: 256 });
  assert.deepEqual(thumbSize(4000, 10), { w: 256, h: 16 });
  assert.deepEqual(thumbSize(100, 100), { w: 256, h: 256 });
});

test("uploadThumb posts the raw blob as image/png to the version's route", async () => {
  globalThis.SS_READY = true;
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, thumb: "c".repeat(64), adopted: false }),
    };
  };
  const r = await uploadThumb(
    { pathId: "p-1", sha: "a".repeat(64), rev: "r 1", mode: "replace", blob: "BYTES" },
    { fetch },
  );
  assert.equal(r.thumb, "c".repeat(64));
  assert.match(sent.url, /\/gallery\/model-thumb\/p-1\/a{64}\?rev=r%201&deps=&mode=replace$/);
  assert.equal(sent.init.headers["Content-Type"], "image/png");
  assert.equal(sent.init.body, "BYTES");
});
