// The 3D viewer's pure guards (model-viewer-core.js): the preflight budget from server facts
// (both sides of each limit, auto vs manual) and the resource policy (only the job's ticket,
// bounded data: URIs and the loader's blob: URLs; everything else refused and recorded).
import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS, preflight, urlPolicy } from "./model-viewer-core.js";

const ok = {
  status: "ok",
  triangles: { drawn: 10, unique: 10 },
  vertices: { drawn: 30 },
  images: [],
  texturePixels: 0,
};

test("preflight: states that never load", () => {
  assert.equal(preflight(null).code, "pending");
  assert.equal(preflight({ status: "pending" }).code, "pending");
  assert.equal(preflight({ status: "invalid" }).code, "invalid");
  assert.equal(preflight({ ...ok, externalResources: true }).code, "external");
  assert.equal(preflight({ ...ok, extensions: { unsupported: ["X_y"] } }).code, "unsupported");
  assert.equal(preflight({ ...ok, noScene: true }).code, "no-scene");
  assert.equal(preflight({ ...ok, status: "partial" }, "auto").code, "partial");
  assert.equal(preflight({ ...ok, status: "partial" }, "manual").ok, true);
  assert.equal(preflight(ok).ok, true);
});

test("preflight: both sides of the triangle and texture limits, auto vs manual", () => {
  const tris = (n) => ({ ...ok, triangles: { drawn: n } });
  assert.equal(preflight(tris(LIMITS.auto.triangles), "auto").ok, true);
  assert.equal(preflight(tris(LIMITS.auto.triangles + 1), "auto").code, "too-big-auto");
  assert.equal(preflight(tris(LIMITS.auto.triangles + 1), "manual").ok, true);
  assert.equal(preflight(tris(LIMITS.manual.triangles + 1), "manual").code, "too-big");
  const imgs = (n) => ({ ...ok, images: Array.from({ length: n }, () => ({})) });
  assert.equal(preflight(imgs(LIMITS.manual.textures)).ok, true);
  assert.equal(preflight(imgs(LIMITS.manual.textures + 1)).code, "too-big");
  assert.equal(preflight({ ...ok, texturePixels: LIMITS.manual.pixels + 1 }).code, "too-big");
});

test("resource policy: the ticket, bounded data:, blob: pass; any other URL is refused", () => {
  const t = "/api/art-studio/gallery/stream/abc.def";
  const p = urlPolicy(new Set([t]), { maxDataBytes: 10 });
  assert.equal(p.modify(t), t);
  assert.equal(p.modify("blob:http://127.0.0.1/x"), "blob:http://127.0.0.1/x");
  assert.equal(p.modify("data:,abc"), "data:,abc");
  for (const bad of [
    "http://127.0.0.1:9/x.bin",
    "https://evil.example/t.png",
    "tex.png",
    `data:,${"a".repeat(400)}`,
  ])
    assert.equal(p.modify(bad), "data:application/octet-stream;base64,", bad);
  assert.equal(p.refused.length, 4);
});

test("decoder policy: the pinned decoderBase loads; outside it, or climbing out of it, is refused", () => {
  const base = "http://127.0.0.1:5000/viewer/three/examples/jsm/libs/";
  const ticket = "/api/art-studio/gallery/stream/abc.def";
  const p = urlPolicy(new Set([ticket]), { prefixes: [base] });
  for (const ok of [
    `${base}basis/basis_transcoder.wasm`,
    `${base}draco/gltf/draco_wasm_wrapper.js`,
    ticket,
    "blob:x",
  ])
    assert.equal(p.modify(ok), ok, ok);
  const bad = [
    "https://evil.example/basis_transcoder.wasm", // a KTX2 texture URI pointing off-box
    "http://127.0.0.1:5000/api/art-studio/gallery/file/art_1", // same origin, outside the prefix
    `${base}../../../../../api/art-studio/gallery`, // climbs out
    `${base}%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/api/x`, // climbs out, encoded
    "http://127.0.0.1:5000/viewer/three/examples/jsm/libsX/a.js", // prefix without its slash
  ];
  for (const u of bad) assert.equal(p.modify(u), "data:application/octet-stream;base64,", u);
  assert.equal(p.refused.length, bad.length);
  assert.equal(
    urlPolicy(new Set(), { prefixes: ["http://h/no-slash"] }).modify("http://h/no-slash/x"),
    "data:application/octet-stream;base64,",
  );
});

test("a .gltf's manifest sidecars load only through their ticket URLs; unlisted URIs are refused", async () => {
  const { rewriteOf } = await import("./model-viewer-core.js");
  const side = "/api/art-studio/gallery/stream/tk/0";
  const rewrite = rewriteOf([
    { uri: "tex/a%20b.png", url: side },
    { uri: 5, url: "x" },
  ]);
  const p = urlPolicy(new Set(["/api/art-studio/gallery/stream/tk"]), { rewrite });
  assert.equal(p.modify("tex/a%20b.png"), side);
  assert.equal(p.modify("tex/a b.png"), side, "the decoded spelling maps too");
  for (const bad of ["tex/other.png", "../tex/a%20b.png", "http://127.0.0.1/tex/a%20b.png"])
    assert.equal(p.modify(bad), "data:application/octet-stream;base64,", bad);
  assert.equal(rewrite.size, 2);
});

test("FBX (view-only): the file size is the budget, and counts are measured after loading", async () => {
  const { measure } = await import("./model-viewer-core.js");
  const fbx = (bytes) => ({ status: "ok", format: "fbx", bytes });
  assert.equal(preflight(fbx(1024)).ok, true);
  assert.equal(preflight(fbx(LIMITS.auto.bytes / 4 + 1), "auto").code, "too-big-auto");
  assert.equal(preflight(fbx(LIMITS.auto.bytes / 4 + 1), "manual").ok, true);
  assert.equal(preflight(fbx(LIMITS.manual.bytes / 4 + 1)).code, "too-big");
  const mesh = (count, index) => ({
    isMesh: true,
    geometry: { attributes: { position: { count } }, index },
  });
  const kids = [mesh(3, null), mesh(4, { count: 6 }), { isMesh: false }];
  assert.deepEqual(measure({ traverse: (fn) => kids.forEach(fn) }), { triangles: 3, vertices: 7 });
});
