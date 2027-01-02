// 3D models in the gallery (plan 2026-12-09 §6.1): a .glb is media of kind "model"; no legacy byte
// route serves or reads it whole (file, version, branch preview, preview raw fallback, import,
// ref blobs); the stream ticket serves it; discovery caches made before models existed find them.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadScan, scanCachePath, scanCheckout } from "./art-checkout-scan.mjs";
import { fileShaAsync } from "./art-file-sha.mjs";
import { resetFacts } from "./art-gallery-list-facts.mjs";
import { pathIdOf } from "./art-index.mjs";
import { modelMetaJob } from "./art-model-meta-jobs.mjs";
import { loadIndex, pathKey, registryPaths } from "./art-registry.mjs";
import {
  isMediaPath,
  MEDIA_EXT,
  MEDIA_POLICY,
  mediaKindOf,
  probeMedia,
} from "./art-registry-media.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { readVersion } from "./art-version-source.mjs";
import {
  assertNoAbsPath,
  call,
  gitScene,
  png,
  put,
  settleIndex,
} from "./lib/art-gallery-testkit.mjs";
import { triangleGlb } from "./lib/glb-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const MODEL = "Game/models/tree.glb";
const PID = pathIdOf(pathKey(MODEL));

test("a .glb is media of kind model; .bin is not media; probing reads no dimensions", () => {
  assert.equal(MEDIA_EXT.glb.kind, "model");
  assert.equal(MEDIA_EXT.glb.mediaType, "model/gltf-binary");
  assert.equal(mediaKindOf("a/b/Tree.GLB"), "model");
  assert.equal(mediaKindOf("a/b.png"), "image");
  assert.equal(mediaKindOf("a/b.bin"), null);
  assert.equal(isMediaPath("a/b.bin"), false);
  const dir = makeTempDir("model-probe-");
  writeFileSync(join(dir, "t.glb"), triangleGlb());
  const p = probeMedia(join(dir, "t.glb"));
  assert.equal(p.kind, "model");
  assert.equal(p.w, null);
  assert.equal(p.h, null);
  assert.equal(p.sha256, sha(triangleGlb()));
  const expected = createHash("sha256")
    .update(Object.keys(MEDIA_EXT).sort().join(","))
    .digest("hex");
  assert.equal(MEDIA_POLICY, expected.slice(0, 12));
});

async function modelScene() {
  const bytes = triangleGlb();
  const s = await gitScene("gal-model-", { [MODEL]: bytes, "Game/hero.png": png(2, 4, 4) });
  // The census hashes a model off-thread: let that land, then settle the index again.
  await fileShaAsync(join(s.home, MODEL));
  await settleIndex(s.home, s.jobs);
  return { ...s, bytes, ctx: s.ctxFor(s.home) };
}

test("the model is listed (kind facet), its item answers, and every legacy byte route refuses it", async () => {
  const s = await modelScene();
  const rec = [...loadIndex(s.home).records.values()].find((r) => r.file?.path === MODEL);
  assert.ok(rec, "the scan recorded the model");
  assert.equal(rec.file.kind, "model");
  const list = await call(s.ctx, "GET", "gallery?kind=model");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.json.items.map((i) => i.path),
    [MODEL],
  );
  const item = await call(s.ctx, "GET", `gallery/item/${rec.artId}`);
  assert.equal(item.status, 200);
  assert.equal(item.json.changed, false);
  assert.equal(item.json.missing, false);
  assert.equal(item.json.pathId, PID);
  assertNoAbsPath(item, s.home);

  const file = await call(s.ctx, "GET", `gallery/file/${rec.artId}`);
  assert.equal(file.status, 409);
  assert.equal(file.json.code, "STREAM_ONLY");
  const version = await call(s.ctx, "GET", `gallery/version/${PID}/${sha(s.bytes)}`);
  assert.equal(version.status, 409);
  assert.equal(version.json.code, "STREAM_ONLY");

  const asset = await call(s.ctx, "GET", `gallery/asset/${PID}`);
  assert.equal(asset.status, 200);
  const rev = asset.json.current.rev;
  assert.equal(asset.json.versions[0].bytes, s.bytes.length, "the size comes from the stat fact");
  const prev = await call(s.ctx, "GET", `gallery/preview/${PID}/${sha(s.bytes)}?s=256&r=${rev}`);
  assert.equal(prev.status, 404, "never the model bytes as a thumbnail");
  assert.equal(prev.json.none, "not-rendered");
});

test("the stream ticket serves the model as model/gltf-binary with its exact size", async () => {
  const s = await modelScene();
  const t = await call(s.ctx, "GET", `gallery/stream-ticket/${PID}/${sha(s.bytes)}`);
  assert.equal(t.status, 200, JSON.stringify(t.json));
  const head = await call(s.ctx, "HEAD", t.json.url.slice("/api/art-studio/".length));
  assert.equal(head.status, 200);
  assert.equal(head.headers["Content-Type"], "model/gltf-binary");
  assert.equal(head.headers["Content-Length"], s.bytes.length);
});

test("import refuses a model before reading it; a generation reference cannot be a model", async () => {
  const s = await modelScene();
  assert.throws(
    () => readVersion(s.home, { pathId: PID, sha256: sha(s.bytes) }),
    (e) => e.code === "BAD_ARGS" && /3D model/.test(e.message),
  );
  const ref = await call(s.ctx, "GET", `gallery/ref/${"a".repeat(64)}`);
  assert.notEqual(ref.status, 200);
});

test("upgrade: a registry scan cache made before models existed finds an existing .glb", () => {
  const root = makeTempDir("model-upgrade-");
  put(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  put(root, "Game/a.png", png(1));
  const dir = join(root, "Game");
  const T = new Date(1_700_000_000_000); // whole seconds: utimes round-trips it exactly
  utimesSync(dir, T, T);
  refreshArt(root, { budgetMs: 20000 });
  put(root, "Game/tree.glb", triangleGlb());
  utimesSync(dir, T, T); // the folder looks unchanged to a dir-mtime scan
  const cachePath = registryPaths(root).scanCache;
  const stale = (policy) => {
    const c = JSON.parse(readFileSync(cachePath, "utf8"));
    c.policy = policy;
    writeFileSync(cachePath, JSON.stringify(c));
  };
  const paths = () => [...loadIndex(root).records.values()].map((r) => r.file?.path);
  // Control: with the current policy the unchanged folder is not re-listed.
  stale(JSON.parse(readFileSync(cachePath, "utf8")).policy);
  refreshArt(root, { budgetMs: 20000 });
  assert.ok(!paths().includes("Game/tree.glb"), "control: an unchanged folder is not re-read");
  // A pre-model cache stored the exclusion hash alone: the media policy moved, so it re-lists.
  stale(JSON.parse(readFileSync(cachePath, "utf8")).policy.split(":")[0]);
  refreshArt(root, { budgetMs: 20000 });
  assert.ok(paths().includes("Game/tree.glb"), "the pre-model cache found the existing model");
});

test("upgrade: a checkout census made before models existed lists an existing .glb; models are never read whole there", async () => {
  const root = makeTempDir("model-census-");
  put(root, "Game/a.png", png(1));
  const ctx = { gameDir: "Game", gameDirMode: "subdir", devRepo: false };
  const co = { id: "w-main", root };
  const dir = join(root, "Game");
  const T = new Date(1_700_000_000_000);
  utimesSync(dir, T, T);
  scanCheckout(root, co, { ctx });
  put(root, "Game/tree.glb", triangleGlb());
  utimesSync(dir, T, T);
  const path = scanCachePath(root, "w-main");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  raw.ctx = JSON.stringify(["Game", "subdir", false]); // the context key before MEDIA_POLICY
  writeFileSync(path, JSON.stringify(raw));
  let modelReads = 0;
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      if (String(p).endsWith(".glb")) modelReads++;
      return nodeFs.readFileSync(p, ...a);
    },
  };
  scanCheckout(root, co, { ctx, fsLike });
  const state = JSON.parse(readFileSync(path, "utf8"));
  assert.ok(Object.keys(state.files).includes("Game/tree.glb"), "the census re-listed the folder");
  assert.equal(modelReads, 0, "no synchronous whole-model read");
  // With the real fs the model is hashed off-thread and picked up by a later pass.
  scanCheckout(root, co, { ctx });
  await fileShaAsync(join(root, "Game/tree.glb"));
  scanCheckout(root, co, { ctx });
  const files = loadScan(root, "w-main").files;
  assert.equal(files.get(pathKey("Game/tree.glb"))?.sha256, sha(triangleGlb()));
});

test("the item answers the model's facts once its one parse job lands; the list shows triangles", async () => {
  const s = await modelScene();
  const rec = [...loadIndex(s.home).records.values()].find((r) => r.file?.path === MODEL);
  const first = await call(s.ctx, "GET", `gallery/item/${rec.artId}`);
  if (first.json.model.status === "pending") await modelMetaJob(s.home, sha(s.bytes));
  const item = await call(s.ctx, "GET", `gallery/item/${rec.artId}`);
  assert.equal(item.json.model.status, "ok");
  assert.deepEqual(item.json.model.triangles, { drawn: 1, unique: 1 });
  assert.match(item.json.rev, /^[0-9a-f]{64}$/);
  resetFacts();
  const list = await call(s.ctx, "GET", "gallery?kind=model");
  assert.equal(list.json.items[0].triangles, 1);
});

test("a version's facts by pathId + sha: pending, then the parsed facts; not a model is a 404", async () => {
  const s = await modelScene();
  const url = `gallery/model-meta/${PID}/${sha(s.bytes)}`;
  const first = await call(s.ctx, "GET", url);
  assert.equal(first.status, 200);
  if (first.json.model.status === "pending") await modelMetaJob(s.home, sha(s.bytes));
  const done = await call(s.ctx, "GET", url);
  assert.equal(done.json.model.triangles.unique, 1);
  const png = pathIdOf(pathKey("Game/hero.png"));
  assert.equal((await call(s.ctx, "GET", `gallery/model-meta/${png}/${sha(s.bytes)}`)).status, 404);
  assert.equal((await call(s.ctx, "GET", `gallery/model-meta/p-zz/${sha(s.bytes)}`)).status, 404);
});

test("art_show on a model: facts per version, viewer status, and a version needs no read", async () => {
  const s = await modelScene();
  const { invoke } = await import("./playdreams-mcp/action-registry.mjs");
  const deps = { studio: { repoRoot: s.home } };
  const show = (args) => invoke("art_show", args, { via: "mcp" }, { deps });
  const before = await show({ path: MODEL });
  assert.equal(before.untrusted.model.facts[sha(s.bytes)].status, "unread");
  assert.ok(["needs-fetch", "ready"].includes(before.untrusted.model.viewer.state));
  await call(s.ctx, "GET", `gallery/model-meta/${PID}/${sha(s.bytes)}`);
  await modelMetaJob(s.home, sha(s.bytes));
  const after = await show({ path: MODEL, sha256: sha(s.bytes) });
  assert.equal(after.untrusted.version.sha256, sha(s.bytes));
  assert.equal(after.untrusted.version.deps, null);
  assert.equal(after.untrusted.model.facts[sha(s.bytes)].triangles.unique, 1);
});
