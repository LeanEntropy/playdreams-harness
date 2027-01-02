// Video routes of the gallery (plan 2026-11-20 G6): the preview route answers a PNG poster for a
// video (ffmpeg injected) and the neutral-tile flag when ffmpeg is missing; the item route carries
// the video metadata and the sidecar under `untrusted`; the list carries each clip's duration and
// the no-poster flag. No reply names an absolute path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { setPosterSeams } from "./art-gallery-item-media.mjs";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { assertNoAbsPath, call, gitScene, png } from "./lib/art-gallery-testkit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const CLIP = "art/fly.mp4";
const PID = pathIdOf(pathKey(CLIP));
const CLIP_BYTES = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 13 + 5) % 256));
const POSTER = png(3, 8, 14);
const PROBED = {
  codec: "h264",
  width: 480,
  height: 832,
  durationSec: 5,
  fps: 16,
  frameCount: 81,
  audio: false,
};
const RUN = JSON.stringify({ model: "wan-2.2", prompt: "<b>sparrow</b>", seed: 7, apiKey: "k" });

async function scene(seams) {
  setPosterSeams(seams);
  const s = await gitScene("g6-video-", { [CLIP]: CLIP_BYTES, "art/run.json": Buffer.from(RUN) });
  const ctx = s.ctxFor(s.home);
  const list = await call(ctx, "GET", "gallery?versions=1&kind=video");
  const it = list.json.items.find((x) => x.path === CLIP);
  assert.ok(it, "the clip is listed");
  return { ...s, ctx, it, list };
}

const fakeFfmpeg = (calls) => (args) => {
  calls.push(args);
  writeFileSync(args.at(-1), POSTER);
};

test("preview route: a PNG poster for a video, generated once then served from the cache", async () => {
  const calls = [];
  const s = await scene({ ffmpeg: fakeFfmpeg(calls), probe: () => PROBED });
  const url = `gallery/preview/${PID}/${sha(CLIP_BYTES)}?s=256&r=${s.it.rev}`;
  const r = await call(s.ctx, "GET", url);
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "image/png");
  assert.ok(Buffer.from(r.body).equals(POSTER));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("-ss"), "one frame at the poster time");
  const again = await call(s.ctx, "GET", url);
  assert.equal(again.status, 200);
  assert.equal(calls.length, 1, "the cached poster needs no ffmpeg");
  const nm = await call(s.ctx, "GET", url, { "if-none-match": again.headers.ETag });
  assert.equal(nm.status, 304);
});

test("preview route without ffmpeg: the no-poster flag, never the clip's bytes", async () => {
  const s = await scene({ ffmpeg: null, probe: () => null });
  const url = `gallery/preview/${PID}/${sha(CLIP_BYTES)}?s=256&r=${s.it.rev}`;
  const r = await call(s.ctx, "GET", url);
  assert.equal(r.status, 404);
  assert.equal(r.json.code, "NO_POSTER");
  assert.equal(r.json.none, "ffmpeg-missing");
  assert.equal(String(r.body).includes(CLIP_BYTES.subarray(0, 16).toString("latin1")), false);
  assertNoAbsPath(r, s.repo.base);
});

test("item route: video metadata, the poster rev and the sidecar under untrusted", async () => {
  const s = await scene({ ffmpeg: null, probe: () => PROBED });
  const r = await call(s.ctx, "GET", `gallery/item/${s.it.artId}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.pathId, PID);
  assert.equal(r.json.rev, s.it.rev);
  assert.equal(r.json.video.codec, "h264");
  assert.equal(r.json.video.durationSec, 5);
  assert.equal(r.json.video.basis, "ffprobe");
  assert.equal(r.json.video.container, "mp4");
  assert.equal(r.json.poster.none, "ffmpeg-missing");
  const side = r.json.untrusted.sidecar;
  assert.equal(side.from, "run.json");
  assert.deepEqual(side.fields, { model: "wan-2.2", prompt: "<b>sparrow</b>", seed: 7 });
  assertNoAbsPath(r, s.repo.base);
});

test("list: a clip carries its duration once known and the no-poster flag", async () => {
  const s = await scene({ ffmpeg: null, probe: () => PROBED });
  assert.equal(s.it.poster.none, "ffmpeg-missing");
  await call(s.ctx, "GET", `gallery/item/${s.it.artId}`);
  const list = await call(s.ctx, "GET", "gallery?versions=1&kind=video");
  const it = list.json.items.find((x) => x.path === CLIP);
  assert.equal(it.durationSec, 5);
  assertNoAbsPath(list, s.repo.base);
  setPosterSeams({ ffmpeg: () => {}, probe: () => PROBED });
  const withFf = await call(s.ctx, "GET", "gallery?kind=video");
  const plain = withFf.json.items.find((x) => x.path === CLIP);
  assert.equal(plain.poster, undefined, "no flag when ffmpeg is present");
  assert.equal(plain.durationSec, 5);
});

test("an image item gains no video fields", async () => {
  const s = await gitScene("g6-image-", { "art/hero.png": png(1, 4, 4) });
  const ctx = s.ctxFor(s.home);
  const list = await call(ctx, "GET", "gallery?versions=1");
  const it = list.json.items.find((x) => x.path === "art/hero.png");
  assert.equal("durationSec" in it, false);
  const r = await call(ctx, "GET", `gallery/item/${it.artId}`);
  assert.equal(r.json.video, undefined);
  assert.equal(r.json.untrusted, undefined);
});

// G7: the drawer names a plain still "Animate in Sprites" from the item route's spritesMode.
test("item route: a plain PNG still carries spritesMode start", async () => {
  setPosterSeams({ ffmpeg: null });
  const s = await gitScene("w5g-still-", { "art/still.png": png(5, 8, 8) });
  const ctx = s.ctxFor(s.home);
  const list = await call(ctx, "GET", "gallery?versions=1&kind=image");
  const it = list.json.items.find((x) => x.path === "art/still.png");
  const item = await call(ctx, "GET", `gallery/item/${it.artId}`);
  assert.equal(item.json.spritesMode, "start");
  setPosterSeams(null);
});
