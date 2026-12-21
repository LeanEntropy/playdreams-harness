// The shell's generic extra-asset-map seam (sprite-studio-shell-assets.mjs registerAssetMap): exact
// suffixes only, the gate, the page's one import map in <head> before any module script, and
// the shell serving a registered file (and nothing near it).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ASSET_PREFIX, handleShell, renderShell } from "./sprite-studio-shell.mjs";
import { extraAsset, importMap, registerAssetMap } from "./sprite-studio-shell-assets.mjs";

const PORT = 4178;
const res = () => ({
  statusCode: null,
  headers: null,
  body: null,
  writeHead(c, h) {
    this.statusCode = c;
    this.headers = h;
  },
  end(b) {
    this.body = b == null ? null : Buffer.from(b);
  },
});
const req = (url) => ({ method: "GET", url, headers: { host: `127.0.0.1:${PORT}` } });

function fixture() {
  const dir = makeTempDir("asset-map-");
  mkdirSync(join(dir, "lib", "sub"), { recursive: true });
  writeFileSync(join(dir, "lib", "a.js"), "export const a = 1;\n");
  writeFileSync(join(dir, "lib", "sub", "d.wasm"), Buffer.from([0, 97, 115, 109]));
  writeFileSync(join(dir, "secret.js"), "nope");
  return dir;
}

test("registration validates prefixes, suffixes and import targets", () => {
  const root = () => "/x";
  assert.throws(() => registerAssetMap("Bad", { files: {}, root }), /prefix/);
  assert.throws(() => registerAssetMap("sprite-studio-assets", { files: {}, root }), /taken/);
  assert.throws(() => registerAssetMap("t1", { files: { "../a.js": true }, root }), /bad entry/);
  assert.throws(() => registerAssetMap("t2", { files: { "a/./b.js": true }, root }), /bad entry/);
  assert.throws(() => registerAssetMap("t3", { files: { "a.exe": true }, root }), /bad entry/);
  assert.throws(
    () => registerAssetMap("t4", { files: { "a.js": true }, root, imports: { x: "b.js" } }),
    /outside/,
  );
  const off = registerAssetMap("t5", { files: { "a.js": true }, root });
  assert.throws(() => registerAssetMap("t5", { files: {}, root }), /taken/);
  off();
});

test("lookups: exact suffixes only, the gate decides, the type comes from the extension", async () => {
  const dir = fixture();
  let open = true;
  const off = registerAssetMap("tmap", {
    files: { "lib/a.js": true, "lib/sub/d.wasm": true },
    root: () => dir,
    gate: async () => open,
    imports: { pkg: "lib/a.js", "pkg/": "lib/" },
  });
  try {
    const a = await extraAsset("tmap/lib/a.js", {});
    assert.equal(a.abs, join(dir, "lib", "a.js"));
    assert.match(a.type, /^text\/javascript/);
    assert.equal((await extraAsset("tmap/lib/sub/d.wasm", {})).type, "application/wasm");
    for (const miss of [
      "tmap/secret.js",
      "tmap/lib/../secret.js",
      "tmap/lib/A.js",
      "tmap",
      "nomap/lib/a.js",
    ])
      assert.equal(await extraAsset(miss, {}), null, miss);
    open = false;
    assert.equal(await extraAsset("tmap/lib/a.js", {}), null, "the gate closed");
    assert.deepEqual(importMap("/p/").imports.pkg, "/p/tmap/lib/a.js");
    assert.deepEqual(importMap("/p/").imports["pkg/"], "/p/tmap/lib/");
  } finally {
    off();
  }
});

test("the shell serves a registered file, 404s its neighbours, and puts the import map in <head>", async () => {
  const dir = fixture();
  const off = registerAssetMap("tshell", {
    files: { "lib/a.js": true },
    root: () => dir,
    imports: { pkg: "lib/a.js" },
  });
  const ctx = { port: PORT, repoRoot: dir, root: dir };
  try {
    const ok = res();
    assert.equal(await handleShell(req(`${ASSET_PREFIX}tshell/lib/a.js`), ok, ctx), true);
    assert.equal(ok.statusCode, 200);
    assert.match(ok.headers["Content-Type"], /^text\/javascript/);
    assert.equal(ok.body.toString(), "export const a = 1;\n");
    for (const url of [
      `${ASSET_PREFIX}tshell/secret.js`,
      `${ASSET_PREFIX}tshell/lib/%2e%2e/secret.js`,
    ]) {
      const r = res();
      await handleShell(req(url), r, ctx);
      assert.equal(r.statusCode, 404, url);
    }
    const html = renderShell({ route: "gallery" });
    const map = html.indexOf('<script type="importmap">');
    assert.ok(map > 0 && map < html.indexOf("</head>"));
    assert.ok(map < html.indexOf('<script type="module"'), "before every module script");
    assert.match(html, /"pkg":"\/[^"]*tshell\/lib\/a\.js"/);
  } finally {
    off();
  }
  assert.doesNotMatch(renderShell({ route: "gallery" }), /tshell/);
});
