// A .gltf's sidecars (art-model-sidecars.mjs, plan 2026-12-09 step 9): URI path forms (percent-
// encoded, backslash, case, drive letter, scheme, climbs), the manifest per checkout and its digest,
// the ticket-bound sidecar route, meta treating relative URIs as sidecars, and trash leftovers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { fileShaAsync } from "./art-file-sha.mjs";
import { handleGalleryApi } from "./art-gallery-api.mjs";
import { pathIdOf } from "./art-index.mjs";
import { readGlbMeta } from "./art-model-meta.mjs";
import { gltfManifest, sidecarRel, sidecarsOnDisk } from "./art-model-sidecars.mjs";
import { pathKey } from "./art-registry.mjs";
import { call, gitScene, settleIndex } from "./lib/art-gallery-testkit.mjs";
import { triangleBin, triangleGltf } from "./lib/glb-testkit.mjs";
import { request } from "./lib/sprite-studio-api-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const gltf = (uri = "tree.bin", images = []) => {
  const j = triangleGltf();
  j.buffers = [{ byteLength: triangleBin().length, uri }];
  if (images.length) j.images = images.map((u) => ({ uri: u }));
  return Buffer.from(JSON.stringify(j));
};

test("URI forms: plain, nested and percent-encoded pass; every escape or odd form is refused", () => {
  const at = "Game/models/tree.gltf";
  assert.equal(sidecarRel(at, "tree.bin"), "Game/models/tree.bin");
  assert.equal(sidecarRel(at, "tex/a%20b.png"), "Game/models/tex/a b.png");
  assert.equal(
    sidecarRel(at, "../shared/t.ktx2"),
    "Game/shared/t.ktx2",
    "a climb that stays inside",
  );
  for (const bad of [
    "../../../x.bin", // above the root
    "..%2F..%2F..%2Fx.bin", // the same, encoded
    "a\\b.bin",
    "a%5Cb.bin", // backslash, raw and encoded
    "C:/x.bin",
    "c:x.bin", // drive letters
    "/abs.bin",
    "//host/x.bin",
    "http://evil.example/x.bin",
    "file:///etc/x.bin",
    "x.bin?v=1",
    "x.bin%3Fv",
    "x.bin#f",
    "%00.bin",
    "%E0%A4%A.bin", // malformed escape
  ])
    assert.equal(sidecarRel(at, bad), null, bad);
});

test("the manifest: listed files with size and sha; missing, wrong type and wrong case are refused", async () => {
  const root = makeTempDir("sidecar-man-");
  mkdirSync(join(root, "m"), { recursive: true });
  writeFileSync(join(root, "m", "tree.bin"), triangleBin());
  writeFileSync(join(root, "m", "notes.txt"), "x");
  writeFileSync(join(root, "m", "a.gltf"), gltf());
  const m = await gltfManifest(root, "m/a.gltf");
  assert.equal(m.ok, true);
  assert.deepEqual(
    m.entries.map((e) => [e.uri, e.rel, e.sha256]),
    [["tree.bin", "m/tree.bin", sha(triangleBin())]],
  );
  assert.match(m.digest, /^[0-9a-f]{64}$/);
  writeFileSync(join(root, "m", "b.gltf"), gltf("gone.bin"));
  assert.equal((await gltfManifest(root, "m/b.gltf")).code, "MISSING_SIDECAR");
  writeFileSync(join(root, "m", "c.gltf"), gltf("notes.txt"));
  assert.equal((await gltfManifest(root, "m/c.gltf")).code, "BAD_SIDECAR");
  writeFileSync(join(root, "m", "d.gltf"), gltf("TREE.BIN"));
  assert.ok(
    ["BAD_SIDECAR", "MISSING_SIDECAR"].includes((await gltfManifest(root, "m/d.gltf")).code),
    "case must match",
  );
  writeFileSync(join(root, "m", "e.gltf"), gltf("http://evil.example/x.bin"));
  assert.equal((await gltfManifest(root, "m/e.gltf")).code, "BAD_SIDECAR");
  assert.deepEqual(sidecarsOnDisk(root, "m/a.gltf"), ["m/tree.bin"]);
});

test("identical JSON with different sidecars in two checkouts gives two digests", async () => {
  const [a, b] = [makeTempDir("sidecar-a-"), makeTempDir("sidecar-b-")];
  for (const [root, fill] of [
    [a, 0],
    [b, 1],
  ]) {
    writeFileSync(join(root, "t.gltf"), gltf());
    const bin = Buffer.from(triangleBin());
    bin[0] ^= fill;
    writeFileSync(join(root, "tree.bin"), bin);
  }
  const [ma, mb] = [await gltfManifest(a, "t.gltf"), await gltfManifest(b, "t.gltf")];
  assert.ok(ma.ok && mb.ok);
  assert.notEqual(ma.digest, mb.digest);
});

test("meta: relative URIs are sidecars, an absolute one is external", () => {
  const root = makeTempDir("sidecar-meta-");
  writeFileSync(join(root, "a.gltf"), gltf());
  writeFileSync(join(root, "b.gltf"), gltf("https://evil.example/x.bin"));
  const a = readGlbMeta(join(root, "a.gltf"));
  assert.equal(a.format, "gltf");
  assert.equal(a.externalResources, false);
  assert.equal(a.sidecars, 1);
  assert.equal(a.triangles.unique, 1);
  assert.equal(readGlbMeta(join(root, "b.gltf")).externalResources, true);
});

const MODEL = "Game/models/tree.gltf";
const PID = pathIdOf(pathKey(MODEL));
const rest = (url) => url.replace("/api/art-studio/", "");
class Res extends Writable {
  chunks = [];
  writeHead(c, h) {
    this.statusCode = c;
    this.headers = h;
  }
  _write(chunk, _e, cb) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
}
/** A streaming GET (the stream route pipes a file into the response). */
async function get(ctx, path) {
  const r = new Res();
  const done = new Promise((ok) => r.on("finish", ok));
  await handleGalleryApi(request("GET", `/api/art-studio/${path}`), r, ctx);
  await done;
  return { status: r.statusCode, headers: r.headers ?? {}, body: Buffer.concat(r.chunks) };
}

test("ticket-bound sidecars: served by index, refused out of range, gone when the file changes", async () => {
  const json = gltf();
  const s = await gitScene("sidecar-route-", {
    [MODEL]: json,
    "Game/models/tree.bin": triangleBin(),
  });
  await fileShaAsync(join(s.home, MODEL));
  await settleIndex(s.home, s.jobs);
  const ctx = s.ctxFor(s.home);
  const t = await call(ctx, "GET", `gallery/stream-ticket/${PID}/${sha(json)}`);
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.equal(t.json.sidecars.length, 1);
  assert.equal(t.json.sidecars[0].uri, "tree.bin");
  assert.match(t.json.depsDigest, /^[0-9a-f]{64}$/);
  const model = await get(ctx, rest(t.json.url));
  assert.equal(model.status, 200);
  assert.deepEqual(model.body, json);
  const side = await get(ctx, rest(t.json.sidecars[0].url));
  assert.equal(side.status, 200);
  assert.equal(side.headers["Content-Type"], "application/octet-stream");
  assert.deepEqual(side.body, triangleBin());
  assert.equal((await get(ctx, `${rest(t.json.url)}/1`)).status, 404);
  assert.equal((await get(ctx, `${rest(t.json.url)}/..%2F..%2Fx`)).status, 404);
  const bin = Buffer.from(triangleBin());
  bin[0] ^= 1;
  writeFileSync(join(s.home, "Game/models/tree.bin"), bin);
  assert.equal((await get(ctx, rest(t.json.sidecars[0].url))).status, 404, "the manifest moved on");
});

test("an FBX is media of kind model; its meta is its size alone, view-only", async () => {
  const { mediaKindOf } = await import("./art-registry-media.mjs");
  assert.equal(mediaKindOf("a/Crate.FBX"), "model");
  const root = makeTempDir("fbx-meta-");
  writeFileSync(join(root, "c.fbx"), Buffer.alloc(100, 1));
  assert.deepEqual(readGlbMeta(join(root, "c.fbx")), {
    v: 1,
    format: "fbx",
    bytes: 100,
    status: "ok",
    viewOnly: true,
    measured: false,
  });
});
