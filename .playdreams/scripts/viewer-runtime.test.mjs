// The 3D viewer runtime, downloaded on first use (plan 2026-12-09 §4.1a). No live network: a fake
// fetch serves a small fixture inventory. Hash pinning, tamper rejection (download and serve
// time), size caps, CDN fallback, redirects, the offline state, a cache hit with no network, the
// mirror/dir overrides and the shipped licence texts.
// @policy-exempt: reads the shipped viewer inventory and its licence files, not a repo-wide rule
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { call, makeRepo } from "./lib/art-gallery-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { sourcesOf } from "./viewer-fetch.mjs";
import {
  cacheDir,
  requestViewer,
  serveCheck,
  setViewerInventory,
  viewerJob,
  viewerStatus,
} from "./viewer-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const CORE = Buffer.from("export const REVISION = 'fixture';\n");
const ADDON = Buffer.from("export const addon = 1;\n");
const WASM = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const BYTES = {
  "build/three.module.js": CORE,
  "examples/jsm/loaders/GLTFLoader.js": ADDON,
  "examples/jsm/libs/draco/gltf/draco_decoder.wasm": WASM,
};
const file = (path, group) => ({
  path,
  bytes: BYTES[path].length,
  sha256: sha(BYTES[path]),
  group,
  licence: "three.js",
});
const FIXTURE = {
  package: "three",
  version: "9.9.9",
  files: [
    file("build/three.module.js", "core"),
    file("examples/jsm/loaders/GLTFLoader.js", "gltf"),
    file("examples/jsm/libs/draco/gltf/draco_decoder.wasm", "draco"),
  ],
};

/** A fake fetch: per-host byte overrides, a call log, optional throw. */
function fakeFetch({ serve = {}, fail = null } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (fail) throw fail(url);
    const u = new URL(url);
    const path = u.pathname.replace(/^\/(npm\/)?three@9\.9\.9\//, "");
    const over = serve[u.host];
    if (typeof over === "function") return over(u, path);
    const body = over?.[path] ?? BYTES[path];
    if (!body) return new Response("nope", { status: 404 });
    return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  };
  return { impl, calls };
}
const offline = () =>
  Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });

beforeEach(() => setViewerInventory(FIXTURE));
after(() => setViewerInventory());

const home = () => {
  const h = makeTempDir("viewer-rt-");
  mkdirSync(join(h, ".playdreams"), { recursive: true });
  return h;
};

test("first use downloads, checks every pinned hash, and marks each group complete", async () => {
  const h = home();
  const f = fakeFetch();
  assert.equal(viewerStatus(h).state, "needs-fetch");
  assert.equal(requestViewer(h, ["core", "gltf"], { fetchImpl: f.impl }).state, "fetching");
  await viewerJob(h);
  const st = viewerStatus(h, ["core", "gltf"]);
  assert.equal(st.state, "ready");
  assert.ok(f.calls.every((u) => u.startsWith("https://cdn.jsdelivr.net/npm/three@9.9.9/")));
  assert.equal(readFileSync(join(cacheDir(h), "build", "three.module.js")).equals(CORE), true);
  assert.equal(await serveCheck(h, "build/three.module.js"), true);
  assert.equal(
    await serveCheck(h, "examples/jsm/libs/draco/gltf/draco_decoder.wasm"),
    false,
    "draco not fetched",
  );
  assert.equal(await serveCheck(h, "../../config.json"), false);
});

test("a tampered download is refused and deleted; the next CDN is tried", async () => {
  const h = home();
  const f = fakeFetch({
    serve: {
      "cdn.jsdelivr.net": {
        "build/three.module.js": Buffer.from("evil code;\n".padEnd(CORE.length, " ")),
      },
    },
  });
  requestViewer(h, ["core"], { fetchImpl: f.impl });
  await viewerJob(h);
  assert.equal(viewerStatus(h).state, "ready");
  assert.ok(
    f.calls.some((u) => u.startsWith("https://unpkg.com/three@9.9.9/")),
    "fell back to unpkg",
  );
  assert.equal(readFileSync(join(cacheDir(h), "build", "three.module.js")).equals(CORE), true);
  assert.deepEqual(
    readdirSync(join(cacheDir(h), "build")).filter((n) => n.endsWith(".part")),
    [],
  );
});

test("every source tampered or oversized: failed, no marker, no file", async () => {
  const h = home();
  const big = Buffer.alloc(CORE.length + 10, 32);
  const f = fakeFetch({
    serve: {
      "cdn.jsdelivr.net": { "build/three.module.js": big },
      "unpkg.com": { "build/three.module.js": Buffer.alloc(CORE.length, 32) },
    },
  });
  requestViewer(h, ["core"], { fetchImpl: f.impl });
  await viewerJob(h);
  const st = viewerStatus(h);
  assert.equal(st.state, "failed");
  assert.match(st.reason, /pinned/);
  assert.equal(existsSync(join(cacheDir(h), "core.complete.json")), false);
  assert.equal(existsSync(join(cacheDir(h), "build", "three.module.js")), false);
});

test("offline with no cache: the offline state, with the size it needs", async () => {
  const h = home();
  requestViewer(h, ["core"], { fetchImpl: fakeFetch({ fail: offline }).impl });
  await viewerJob(h);
  const st = viewerStatus(h);
  assert.equal(st.state, "offline");
  assert.equal(st.reason, "no internet connection");
  assert.ok(st.total > 0);
});

test("a cache hit needs no network at all", async () => {
  const h = home();
  requestViewer(h, ["core", "gltf"], { fetchImpl: fakeFetch().impl });
  await viewerJob(h);
  const none = fakeFetch({ fail: offline });
  assert.equal(requestViewer(h, ["core", "gltf"], { fetchImpl: none.impl }).state, "ready");
  assert.equal(viewerJob(h), null);
  assert.deepEqual(none.calls, []);
});

test("serve time: a file changed in the cache is refused, deleted, and its group refetched", async () => {
  const h = home();
  requestViewer(h, ["core"], { fetchImpl: fakeFetch().impl });
  await viewerJob(h);
  const abs = join(cacheDir(h), "build", "three.module.js");
  writeFileSync(abs, Buffer.alloc(CORE.length, 65));
  assert.equal(await serveCheck(h, "build/three.module.js"), false);
  assert.equal(existsSync(abs), false);
  assert.equal(viewerStatus(h).state, "needs-fetch");
});

test("redirects: https on an allowed host is followed; http or another host is refused", async () => {
  const h = home();
  const toHttp = fakeFetch({
    serve: {
      "cdn.jsdelivr.net": () =>
        new Response(null, { status: 302, headers: { location: "http://cdn.jsdelivr.net/x" } }),
      "unpkg.com": () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }),
    },
  });
  requestViewer(h, ["core"], { fetchImpl: toHttp.impl });
  await viewerJob(h);
  assert.equal(viewerStatus(h).state, "failed");
  assert.ok(!toHttp.calls.some((u) => u.startsWith("http:") || u.includes("evil")));
});

test("overrides: an https mirror replaces the CDNs; a project folder is copied under the same checks", async () => {
  const h = home();
  assert.deepEqual(
    sourcesOf(h, "9.9.9", { artStudio: { viewerRuntime: { mirror: "http://x" } } }),
    [],
  );
  const m = sourcesOf(h, "9.9.9", {
    artStudio: { viewerRuntime: { mirror: "https://npm.corp/three" } },
  });
  assert.deepEqual(
    m.map((s) => s.base),
    ["https://npm.corp/three/"],
  );
  assert.deepEqual(
    sourcesOf(h, "9.9.9", { artStudio: { viewerRuntime: { dir: ".playdreams/x" } } }),
    [],
  );
  assert.deepEqual(
    sourcesOf(h, "9.9.9", { artStudio: { viewerRuntime: { dir: "../outside" } } }),
    [],
  );
  for (const [p, b] of Object.entries(BYTES)) {
    mkdirSync(join(h, "vendor", "three", dirname(p)), { recursive: true });
    writeFileSync(join(h, "vendor", "three", p), b);
  }
  const none = fakeFetch({ fail: offline });
  const cfg = { artStudio: { viewerRuntime: { dir: "vendor/three" } } };
  requestViewer(h, ["core", "draco"], { fetchImpl: none.impl, cfg });
  await viewerJob(h);
  assert.equal(viewerStatus(h, ["core", "draco"]).state, "ready");
  assert.deepEqual(none.calls, []);
});

test("the shipped inventory pins sha256 per file and every licence id has a shipped text", () => {
  setViewerInventory();
  const inv = JSON.parse(readFileSync(join(HERE, "viewer-inventory.json"), "utf8"));
  assert.equal(inv.version, "0.187.0");
  for (const f of inv.files) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.path);
    assert.ok(Number.isSafeInteger(f.bytes) && f.bytes > 0, f.path);
    assert.ok(existsSync(join(HERE, "..", "..", "LICENSES", `${f.licence}.txt`)), f.licence);
  }
  const base = inv.files.filter((f) => ["core", "gltf", "view", "meshopt"].includes(f.group));
  assert.ok(base.reduce((n, f) => n + f.bytes, 0) < 4 * 1024 * 1024);
});

test("routes: status answers at once; fetch starts the job and never waits on it", async () => {
  const { repoRoot, ctx } = makeRepo("viewer-routes-");
  const st = await call(ctx, "GET", "gallery/viewer/status");
  assert.equal(st.status, 200);
  assert.equal(st.json.state, "needs-fetch");
  assert.equal(st.json.version, "9.9.9");
  const f = fakeFetch();
  const go = await call(
    { ...ctx, viewerFetch: f.impl },
    "POST",
    "gallery/viewer/fetch",
    {},
    { groups: ["draco", "bogus"] },
  );
  assert.equal(go.status, 200);
  assert.equal(go.json.state, "fetching");
  assert.deepEqual(Object.keys(go.json.groups).sort(), ["core", "draco", "gltf"]);
  await viewerJob(repoRoot);
  const done = await call(ctx, "GET", "gallery/viewer/status?groups=draco");
  assert.equal(done.json.state, "ready");
});
