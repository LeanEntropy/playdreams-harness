// A 3D model's facts (plan 2026-12-09 §5.1): the pure glTF walk (counts, instancing, bounds,
// validation, caps), the GLB reader's header checks and embedded-image dimensions, the per-sha
// cache, and one shared job per sha (worker and inline runner).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cachedModelMeta, PARSER_VERSION, readGlbMeta, writeModelMeta } from "./art-model-meta.mjs";
import {
  modelMetaFor,
  modelMetaJob,
  parseAndCache,
  setModelMetaRunner,
} from "./art-model-meta-jobs.mjs";
import { CAPS, walkGltf } from "./art-model-walk.mjs";
import { png } from "./lib/art-gallery-testkit.mjs";
import { glb, triangleBin, triangleGlb, triangleGltf } from "./lib/glb-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const SHA = "a".repeat(64);

test("walk: one triangle — counts, exact bounds, no scene issues", () => {
  const f = walkGltf(triangleGltf());
  assert.equal(f.status, "ok");
  assert.deepEqual(f.triangles, { drawn: 1, unique: 1 });
  assert.deepEqual(f.vertices, { drawn: 3, unique: 3 });
  assert.deepEqual(f.boundsM, { x: 1, y: 1, z: 0, quality: "exact" });
  assert.equal(f.meshes, 1);
  assert.equal(f.externalResources, false);
  assert.equal(f.untrusted.generator, "glb-testkit");
});

test("walk: a reused mesh, a translated/scaled node, a strip and instancing", () => {
  const g = triangleGltf({
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { mesh: 0, translation: [10, 0, 0], scale: [2, 2, 2] }],
  });
  const f = walkGltf(g);
  assert.deepEqual(f.triangles, { drawn: 2, unique: 1 });
  assert.deepEqual(f.boundsM, { x: 12, y: 2, z: 0, quality: "exact" });
  const strip = triangleGltf();
  strip.meshes[0].primitives[0].mode = 5;
  assert.equal(walkGltf(strip).triangles.unique, 1);
  const inst = triangleGltf({
    extensionsUsed: ["EXT_mesh_gpu_instancing"],
    nodes: [
      { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } },
    ],
  });
  inst.accessors.push({ componentType: 5126, count: 50, type: "VEC3" });
  const fi = walkGltf(inst);
  assert.equal(fi.triangles.drawn, 50);
  assert.equal(fi.boundsM.quality, "unavailable");
});

test("walk: broken indices, two parents and a bad version are invalid; no scene is flagged", () => {
  const two = triangleGltf({
    nodes: [{ children: [2] }, { children: [2] }, { mesh: 0 }],
    scenes: [{ nodes: [0, 1] }],
  });
  assert.equal(walkGltf(two).invalid, "node-two-parents");
  const idx = triangleGltf({ nodes: [{ mesh: 7 }] });
  assert.equal(walkGltf(idx).invalid, "node-mesh");
  const attr = triangleGltf();
  attr.meshes[0].primitives[0].attributes.POSITION = 99;
  assert.equal(walkGltf(attr).invalid, "primitive-attribute");
  const cnt = triangleGltf();
  cnt.accessors[0].count = -1;
  assert.equal(walkGltf(cnt).invalid, "accessor-count");
  assert.equal(walkGltf({ asset: { version: "1.0" } }).invalid, "asset-version");
  assert.equal(walkGltf(null).status, "invalid");
  const none = walkGltf(triangleGltf({ scenes: [], scene: undefined }));
  assert.equal(none.noScene, true);
  assert.equal(none.triangles.drawn, null);
  assert.equal(none.triangles.unique, 1);
});

test("walk: work caps give partial facts, never an exception", () => {
  const big = triangleGltf({ nodes: Array.from({ length: CAPS.nodes + 1 }, () => ({})) });
  const f = walkGltf(big);
  assert.equal(f.status, "partial");
  assert.equal(f.partial, "too-many-nodes");
  assert.equal(f.meshes, 1);
});

test("walk: extensions, decoders, unsupported, external resources, untrusted names are capped", () => {
  const g = triangleGltf({
    extensionsUsed: ["KHR_draco_mesh_compression", "KHR_texture_basisu"],
    extensionsRequired: ["KHR_draco_mesh_compression", "VENDOR_magic"],
    images: [{ uri: "tex.png" }],
    nodes: [{ mesh: 0, name: "x".repeat(500) }],
  });
  const f = walkGltf(g);
  assert.deepEqual(f.extensions.decoders.sort(), ["draco", "ktx2"]);
  assert.deepEqual(f.extensions.unsupported, ["VENDOR_magic"]);
  assert.equal(f.externalResources, true);
  assert.equal(f.untrusted.names[0].length, 120);
});

test("reader: a GLB's facts, header refusals, embedded image dimensions, a moved file", () => {
  const dir = makeTempDir("model-meta-");
  const ok = join(dir, "t.glb");
  writeFileSync(ok, triangleGlb());
  const f = readGlbMeta(ok);
  assert.equal(f.status, "ok");
  assert.equal(f.v, PARSER_VERSION);
  assert.equal(f.bytes, triangleGlb().length);
  const bad = (name, buf) => {
    writeFileSync(join(dir, name), buf);
    return readGlbMeta(join(dir, name)).invalid;
  };
  assert.equal(bad("m.glb", glb(triangleGltf(), triangleBin(), { magic: 1 })), "not-glb");
  assert.equal(bad("v.glb", glb(triangleGltf(), triangleBin(), { version: 1 })), "glb-version");
  assert.equal(
    bad("l.glb", glb(triangleGltf(), triangleBin(), { declaredLength: 1 << 30 })),
    "glb-length",
  );
  assert.equal(
    bad("j.glb", glb(triangleGltf(), null, { jsonLength: 1 << 20 })),
    "json-chunk-length",
  );
  assert.equal(bad("x.glb", glb("{not json", null)), "bad-json");
  // An embedded PNG: its dimensions come from a bounded header read at the bufferView offset.
  const image = png(3, 7, 5);
  const bin = Buffer.concat([triangleBin(), image]);
  const g = triangleGltf({
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: image.length },
    ],
    buffers: [{ byteLength: bin.length }],
    images: [{ bufferView: 1, mimeType: "image/png" }],
    textures: [{ source: 0 }],
  });
  writeFileSync(join(dir, "img.glb"), glb(g, bin));
  const fi = readGlbMeta(join(dir, "img.glb"));
  assert.deepEqual(fi.images, [{ source: "embedded", mime: "image/png", w: 7, h: 5 }]);
  assert.equal(fi.texturePixels, 35);
  assert.equal(readGlbMeta(ok, { expect: { size: 1, mtimeMs: 0 } }).status, "changed");
});

test("cache: write then read by sha; a changed result is never cached", () => {
  const home = makeTempDir("model-meta-cache-");
  assert.equal(cachedModelMeta(home, SHA), null);
  writeModelMeta(home, SHA, { v: PARSER_VERSION, status: "ok", bytes: 3 });
  assert.equal(cachedModelMeta(home, SHA).bytes, 3);
  writeModelMeta(home, "b".repeat(64), { v: PARSER_VERSION, status: "changed" });
  assert.equal(cachedModelMeta(home, "b".repeat(64)), null);
  writeModelMeta(home, "c".repeat(64), { v: PARSER_VERSION + 1, status: "ok" });
  assert.equal(cachedModelMeta(home, "c".repeat(64)), null, "another parser version is ignored");
  assert.equal(cachedModelMeta(home, "../x"), null);
});

test("jobs: pending, one shared job per sha, then the cache answers", async () => {
  const home = makeTempDir("model-meta-jobs-");
  const abs = join(home, "t.glb");
  writeFileSync(abs, triangleGlb());
  let runs = 0;
  setModelMetaRunner(async (job) => {
    runs++;
    await new Promise((r) => setImmediate(r));
    await parseAndCache(job);
  });
  try {
    assert.equal(modelMetaFor(home, abs, null, SHA).status, "pending");
    assert.equal(modelMetaFor(home, abs, null, SHA).status, "pending");
    await modelMetaJob(home, SHA);
    assert.equal(runs, 1);
    assert.equal(modelMetaFor(home, abs, null, SHA).triangles.drawn, 1);
  } finally {
    setModelMetaRunner(null);
  }
});

test("jobs: the real worker thread parses and caches", async () => {
  const home = makeTempDir("model-meta-worker-");
  const abs = join(home, "t.glb");
  writeFileSync(abs, triangleGlb());
  assert.equal(modelMetaFor(home, abs, null, SHA).status, "pending");
  await modelMetaJob(home, SHA);
  assert.equal(cachedModelMeta(home, SHA)?.triangles.unique, 1);
});
