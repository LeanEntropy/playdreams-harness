// 3D model thumbnails (art-model-thumbs.mjs, plan 2026-12-09 §6.3): both sides of every header
// limit, a bad IHDR never reaching inflate, the canonical re-encode, create vs replace (and their
// race), a busy pointer rename answering RETRY, and the upload + serve routes end to end.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileShaAsync } from "./art-file-sha.mjs";
import { handleGalleryApi } from "./art-gallery-api.mjs";
import { pathIdOf } from "./art-index.mjs";
import {
  checkThumbHeader,
  readThumb,
  storeThumb,
  THUMB_MAX_BODY,
  thumbKey,
} from "./art-model-thumbs.mjs";
import { loadIndex, pathKey } from "./art-registry.mjs";
import { call, gitScene, png, settleIndex } from "./lib/art-gallery-testkit.mjs";
import { triangleGlb } from "./lib/glb-testkit.mjs";
import { rawRequest, res } from "./lib/sprite-studio-api-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const img = (w, h, fill = 90) =>
  encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, fill) });
const KEY = thumbKey("a".repeat(64));
const withIhdr = (buf, at, value, bytes = 4) => {
  const b = Buffer.from(buf);
  if (bytes === 4) b.writeUInt32BE(value, at);
  else b[at] = value;
  return b;
};

test("header limits: both sides of each, checked on the header alone", () => {
  assert.deepEqual(checkThumbHeader(img(16, 256)), { width: 16, height: 256 });
  assert.deepEqual(checkThumbHeader(img(256, 16)), { width: 256, height: 16 });
  for (const [w, h] of [
    [15, 32],
    [32, 15],
    [257, 32],
    [32, 257],
  ])
    assert.throws(
      () => checkThumbHeader(withIhdr(withIhdr(img(32, 32), 16, w), 20, h)),
      /16 to 256/,
      `${w}x${h}`,
    );
  assert.throws(() => checkThumbHeader(withIhdr(img(32, 32), 24, 16, 1)), /8-bit/);
  assert.throws(() => checkThumbHeader(withIhdr(img(32, 32), 25, 4, 1)), /8-bit RGB/);
  assert.throws(() => checkThumbHeader(withIhdr(img(32, 32), 28, 1, 1)), /interlaced/);
  assert.throws(
    () => checkThumbHeader(Buffer.from("not a png at all, no signature here")),
    /not a PNG/,
  );
  const decoy = Buffer.concat([
    img(32, 32).subarray(0, 8),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("tEXt"),
    img(32, 32).subarray(8),
  ]);
  assert.throws(() => checkThumbHeader(decoy), /IHDR must be the first/);
});

test("a header claiming a huge image never reaches the decoder (inflate spy)", () => {
  const home = makeTempDir("mthumb-spy-");
  let decoded = 0;
  const decode = (b, o) => {
    decoded++;
    return decodePng(b, o);
  };
  const huge = withIhdr(withIhdr(img(32, 32), 16, 50000), 20, 50000);
  assert.throws(() => storeThumb(home, KEY, huge, { decode }), /16 to 256/);
  assert.equal(decoded, 0);
  storeThumb(home, KEY, img(32, 32), { decode });
  assert.equal(decoded, 1);
});

test("the stored PNG is a canonical re-encode, and create keeps an existing thumbnail", () => {
  const home = makeTempDir("mthumb-store-");
  const rgb = encodePng({ width: 20, height: 20, data: Buffer.alloc(1600, 50), colorType: 2 });
  const first = storeThumb(home, KEY, rgb, { rev: "r1" });
  assert.equal(first.adopted, false);
  const t = readThumb(home, KEY);
  const stored = nodeFs.readFileSync(t.path);
  assert.notDeepEqual(stored, rgb, "never the uploaded bytes");
  assert.equal(sha(stored), first.png);
  assert.equal(stored[25], 6, "re-encoded as RGBA");
  const again = storeThumb(home, KEY, img(64, 64, 200), { mode: "create" });
  assert.deepEqual(again, { png: first.png, adopted: true });
  const rep = storeThumb(home, KEY, img(64, 64, 200), { mode: "replace" });
  assert.notEqual(rep.png, first.png);
  assert.equal(readThumb(home, KEY).png, rep.png);
});

test("a create racing a replace: the create adopts whatever pointer won", () => {
  const home = makeTempDir("mthumb-race-");
  const real = nodeFs;
  let raced = false;
  const fsLike = {
    ...real,
    writeFileSync(p, data, o) {
      // Just before the create's exclusive pointer write, a replace lands.
      if (!raced && o?.flag === "wx") {
        raced = true;
        storeThumb(home, KEY, img(40, 40, 10), { mode: "replace" });
      }
      return real.writeFileSync(p, data, o);
    },
  };
  const out = storeThumb(home, KEY, img(40, 40, 99), { mode: "create", fsLike });
  assert.equal(out.adopted, true);
  assert.equal(readThumb(home, KEY).png, out.png);
});

test("a pointer rename that keeps failing (Windows open handle) answers RETRY, never success", () => {
  const home = makeTempDir("mthumb-busy-");
  storeThumb(home, KEY, img(32, 32, 1));
  const before = readThumb(home, KEY).png;
  const fsLike = {
    ...nodeFs,
    renameSync: (a, b) =>
      a.endsWith(".tmp") && b.endsWith(".ptr")
        ? (() => {
            throw Object.assign(new Error("busy"), { code: "EPERM" });
          })()
        : nodeFs.renameSync(a, b),
  };
  assert.throws(
    () => storeThumb(home, KEY, img(32, 32, 2), { mode: "replace", fsLike }),
    (e) => e.code === "RETRY" && e.status === 409,
  );
  assert.equal(readThumb(home, KEY).png, before);
  assert.deepEqual(
    nodeFs
      .readdirSync(join(home, ".playdreams/var/art/previews/model-thumbs"))
      .filter((n) => n.endsWith(".tmp")),
    [],
  );
});

const MODEL = "Game/models/tree.glb";
const PID = pathIdOf(pathKey(MODEL));
async function upload(ctx, q, body, headers = {}) {
  const r = res();
  const req = rawRequest("POST", `/api/art-studio/gallery/model-thumb/${PID}/${q}`, body, {
    "content-type": "image/png",
    "content-length": String(body.length),
    ...headers,
  });
  await handleGalleryApi(req, r, ctx);
  return { status: r.statusCode, json: JSON.parse(r.body) };
}

test("upload then serve: rev and size checked, digest in the list, the item and the ETag", async () => {
  const bytes = triangleGlb();
  const s = await gitScene("mthumb-route-", { [MODEL]: bytes, "Game/hero.png": png(2, 4, 4) });
  await fileShaAsync(join(s.home, MODEL));
  await settleIndex(s.home, s.jobs);
  const ctx = s.ctxFor(s.home);
  const v = sha(bytes);
  const list = await call(ctx, "GET", "gallery?kind=model&versions=1");
  const rev = list.json.items[0].rev;
  assert.equal(list.json.items[0].thumb, undefined);
  const none = await call(ctx, "GET", `gallery/preview/${PID}/${v}?s=256&r=${rev}`);
  assert.equal(none.json?.none, "not-rendered", JSON.stringify([none.status, none.json, rev]));
  assert.equal(
    (await upload(ctx, `${v}?rev=stale&deps=&mode=create`, img(32, 32))).json.code,
    "CHANGED",
  );
  assert.equal(
    (await upload(ctx, `${v}?rev=${rev}&deps=${"b".repeat(64)}&mode=create`, img(32, 32))).status,
    400,
  );
  assert.equal(
    (await upload(ctx, `${v}?rev=${rev}&deps=&mode=create`, Buffer.alloc(THUMB_MAX_BODY + 1)))
      .status,
    413,
  );
  const wrongType = await upload(ctx, `${v}?rev=${rev}&deps=&mode=create`, img(32, 32), {
    "content-type": "application/json",
  });
  assert.notEqual(wrongType.status, 200);
  const ok = await upload(ctx, `${v}?rev=${rev}&deps=&mode=create`, img(32, 32));
  assert.equal(ok.status, 200);
  const served = await call(ctx, "GET", `gallery/preview/${PID}/${v}?s=256&r=${rev}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.ETag, `"${ok.json.thumb}"`);
  assert.equal(
    (await call(ctx, "GET", "gallery?kind=model&versions=1")).json.items[0].thumb,
    ok.json.thumb,
  );
  const rec = [...loadIndex(s.home).records.values()].find((r) => r.file?.path === MODEL);
  assert.equal((await call(ctx, "GET", `gallery/item/${rec.artId}`)).json.thumb, ok.json.thumb);
  const rep = await upload(ctx, `${v}?rev=${rev}&deps=&mode=replace`, img(48, 48, 7));
  const second = await call(ctx, "GET", `gallery/preview/${PID}/${v}?s=256&r=${rev}`);
  assert.equal(second.headers.ETag, `"${rep.json.thumb}"`, "a second tab sees the replacement");
});
