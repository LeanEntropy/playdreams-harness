// Grid thumbnails on the media route: `/media/art-studio/image/<id>.png?s=<px>` answers a
// downscaled PNG from the shared content-keyed preview cache (art-preview-cache.mjs, the same
// store and key the Gallery's previews and the 3D model thumbnails use). The full image stays the
// answer without `?s`, and every case the thumbnail cannot serve falls back to the full bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { previewDir, previewKey } from "./art-preview-cache.mjs";
import { fakeRes, get, PORT, TOKEN } from "./lib/sprite-studio-media-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { handleMedia, resolveMedia } from "./sprite-studio-media.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-12-16T10:00:00.000Z";
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** A store with one 96x64 noisy image (noise so the PNG does not compress to nothing). */
function setup() {
  const home = makeTempDir("ss-media-thumb");
  const root = join(home, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  const {
    imageIds: [imageId],
  } = allocateImageIds(root, 1, { now: NOW });
  const data = Buffer.alloc(96 * 64 * 4);
  let s = 7;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    data[i] = i % 4 === 3 ? 255 : s & 0xff;
  }
  const png = encodePng({ width: 96, height: 64, data });
  putImage(root, {
    imageId,
    pngBytes: png,
    slug: "noise",
    displayName: "noise",
    source: "uploaded",
    billing: {},
    w: 96,
    h: 64,
    now: NOW,
  });
  const ctx = { root, repoRoot: home, port: PORT, token: TOKEN };
  const file = resolveMedia(root, { kind: "image", imageId }).path;
  return { home, root, ctx, imageId, png, file };
}

async function fetchMedia(ctx, url, headers = {}) {
  const res = fakeRes();
  const req = get(url);
  Object.assign(req.headers, headers);
  await handleMedia(req, res, ctx);
  return res;
}

test("?s= serves a cached thumbnail smaller than the original, longest side = s", async () => {
  const { home, ctx, imageId, png } = setup();
  const url = `/media/art-studio/image/${imageId}.png`;
  const full = await fetchMedia(ctx, url);
  assert.equal(full.statusCode, 200);
  assert.ok(full.body.equals(png), "without ?s the full image is served unchanged");

  const r = await fetchMedia(ctx, `${url}?s=24`);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Content-Type"], "image/png");
  const img = decodePng(r.body);
  assert.equal(Math.max(img.width, img.height), 24, "the longest side is s");
  assert.equal(img.width, 24);
  assert.equal(img.height, 16, "the aspect ratio is kept");
  assert.ok(r.body.length < png.length, `thumbnail ${r.body.length} B < original ${png.length} B`);

  // Same cache, same key as the Gallery previews: <home>/.playdreams/var/art/previews/<key>.png.
  const key = previewKey(sha(png), [], 24);
  const entry = join(previewDir(home), `${key}.png`);
  assert.ok(existsSync(entry), "the thumbnail is stored in the shared preview cache");
  assert.ok(readFileSync(entry).equals(r.body));
  assert.equal(r.headers.ETag, `"${key}"`);
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff", "security headers are kept");
});

test("a cached thumbnail is served from the cache and answers 304 to its ETag", async () => {
  const { home, ctx, imageId, png } = setup();
  const url = `/media/art-studio/image/${imageId}.png?s=24`;
  const first = await fetchMedia(ctx, url);
  // Overwrite the cache entry: a hit must serve the entry, not regenerate.
  const entry = join(previewDir(home), `${previewKey(sha(png), [], 24)}.png`);
  const marker = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 9) });
  writeFileSync(entry, marker);
  const second = await fetchMedia(ctx, url);
  assert.equal(second.statusCode, 200);
  assert.ok(second.body.equals(marker), "a cache hit serves the stored entry");
  const cond = await fetchMedia(ctx, url, { "if-none-match": first.headers.ETag });
  assert.equal(cond.statusCode, 304);
  assert.ok(!cond.body?.length, "a 304 has no body");
});

test("a HEAD for a thumbnail sends the headers and no body", async () => {
  const { ctx, imageId } = setup();
  const res = fakeRes();
  await handleMedia(
    { ...get(`/media/art-studio/image/${imageId}.png?s=24`), method: "HEAD" },
    res,
    ctx,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, undefined);
  assert.ok(Number(res.headers["Content-Length"]) > 0);
});

test("an undecodable image falls back to its full bytes, never an error tile", async () => {
  const { ctx, imageId, file } = setup();
  const junk = Buffer.from("this is not a png at all, but it is what is on disk");
  writeFileSync(file, junk);
  const r = await fetchMedia(ctx, `/media/art-studio/image/${imageId}.png?s=24`);
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.equals(junk), "the full bytes are served");
});

test("an image already within s, or a bad s, serves the full image", async () => {
  const { ctx, imageId, png } = setup();
  const base = `/media/art-studio/image/${imageId}.png`;
  for (const q of ["?s=96", "?s=500", "?s=0", "?s=-3", "?s=abc", "?s=1.5", "?s=99999", "?s="]) {
    const r = await fetchMedia(ctx, base + q);
    assert.equal(r.statusCode, 200, q);
    assert.ok(r.body.equals(png), `${q}: the full image`);
  }
});

test("a context with no studio home serves the full image (no cache to write)", async () => {
  const { ctx, imageId, png } = setup();
  const r = await fetchMedia(
    { ...ctx, repoRoot: undefined },
    `/media/art-studio/image/${imageId}.png?s=24`,
  );
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.equals(png));
});

test("the thumbnail keeps the media gates: no token, no thumbnail", async () => {
  const { ctx, imageId } = setup();
  const res = fakeRes();
  const req = get(`/media/art-studio/image/${imageId}.png?s=24`);
  delete req.headers[TOKEN_HEADER];
  await handleMedia(req, res, ctx);
  assert.notEqual(res.statusCode, 200);
  assert.ok(!existsSync(previewDir(ctx.repoRoot)), "nothing was generated for a refused request");
});

test("the Images grid asks for a thumbnail and keeps the full image as its fallback", async () => {
  const { renderGrid, renderImageDetail, TILE_THUMB_PX } = await import(
    "./sprite-studio-assets/images-view.js"
  );
  const url = "/media/art-studio/image/i-007.png";
  const html = renderGrid([{ imageId: "i-007", url, displayName: "x" }]);
  assert.match(html, new RegExp(`data-src="${url}\\?s=${TILE_THUMB_PX}"`));
  assert.match(html, new RegExp(`data-fallback="${url}"`));
  // Opening an image shows the full image, never the thumbnail.
  const detail = renderImageDetail({ imageId: "i-007", url, displayName: "x" });
  assert.match(detail, new RegExp(`data-src="${url}"`));
  assert.doesNotMatch(detail, /\?s=/);
});

test("a tile whose thumbnail fails loads its fallback (the full image)", async () => {
  const { hydrateImages } = await import("./sprite-studio-assets/ss-common.js");
  globalThis.SS_READY = { ok: true };
  const attrs = { "data-src": "/m/i-1.png?s=256", "data-fallback": "/m/i-1.png" };
  const img = { src: "", alt: "", attrs };
  img.getAttribute = (k) => img.attrs[k] ?? null;
  img.removeAttribute = (k) => delete img.attrs[k];
  const fetched = [];
  const deps = {
    eager: true,
    token: "t",
    fetch: async (u) => {
      fetched.push(u);
      return u.includes("?s=")
        ? { ok: false, status: 404 }
        : { ok: true, blob: async () => new Blob(["x"]) };
    },
  };
  try {
    hydrateImages({ querySelectorAll: () => [img] }, deps);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(fetched, ["/m/i-1.png?s=256", "/m/i-1.png"]);
    assert.match(img.src, /^blob:/, "the full image is shown");
    assert.notEqual(img.alt, "image failed to load");
  } finally {
    delete globalThis.SS_READY;
  }
});
