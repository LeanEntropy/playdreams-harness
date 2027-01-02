// The project-assets extension point: a browser module named by `artStudio.projectAssets` is served
// behind the token gate for the Gallery to mount; nothing is served when it is absent (the older
// `spriteStudio.projectAssets` key meant a server-side provider and is NOT read), and a path that
// leaves the project, names harness state, or a module importing Node builtins is refused.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { projectAssetsModule } from "./art-studio-project-assets.mjs";
import { createCompanionServer, spriteStudioContext } from "./companion-serve.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SHELL_ASSETS } from "./sprite-studio-shell.mjs";

const SRC = "export function mount(section) { section.textContent = 'tiles'; }\n";

function repoWith(config) {
  const repo = makeTempDir("art-studio-project-assets-");
  mkdirSync(join(repo, ".playdreams/var/jen/sprite-studio"), { recursive: true });
  mkdirSync(join(repo, "dev/tools/studio-assets"), { recursive: true });
  writeFileSync(join(repo, "dev/tools/studio-assets/section.js"), SRC);
  writeFileSync(join(repo, "dev/tools/studio-assets/other.mjs"), SRC);
  writeFileSync(join(repo, ".playdreams/var/jen/evil.js"), SRC);
  if (config !== undefined)
    writeFileSync(join(repo, ".playdreams/config.json"), JSON.stringify(config));
  return repo;
}

function raw(port, path, headers = {}) {
  return new Promise((res, rej) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (r) => {
        let text = "";
        r.setEncoding("utf8");
        r.on("data", (c) => {
          text += c;
        });
        r.on("end", () => res({ status: r.statusCode, headers: r.headers, text }));
      },
    );
    req.on("error", rej);
    req.end();
  });
}

async function withServer(repo, fn) {
  const ss = spriteStudioContext({
    root: repo,
    port: 0,
    env: {},
    storeDeps: { exec: () => ({ status: 0 }) },
  });
  const server = createCompanionServer({ root: repo, spriteStudio: ss });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ss.port = server.address().port;
  try {
    await fn({
      anon: (p) => raw(ss.port, p),
      authed: (p) => raw(ss.port, p, { "x-sprite-studio-token": ss.token }),
    });
  } finally {
    server.close();
  }
}

test("the Gallery's loader is an allowlisted shell asset", () => {
  assert.ok(SHELL_ASSETS["project-assets.js"]);
});

test("absent config: not configured, no module served", async () => {
  for (const config of [
    undefined,
    {},
    { spriteStudio: {} },
    { spriteStudio: { projectAssets: "dev/tools/studio-assets/section.js" } },
  ]) {
    assert.deepEqual(projectAssetsModule(repoWith(config)), { configured: false });
  }
  await withServer(repoWith({}), async (s) => {
    const st = await s.authed("/api/art-studio/project-assets");
    assert.equal(st.status, 200);
    assert.deepEqual(JSON.parse(st.text), { ok: true, configured: false, module: null });
    assert.equal((await s.authed("/api/art-studio/project-assets/module.js")).status, 404);
  });
});

test("configured: the module is served to a token holder; only artStudio is read", async () => {
  const legacy = repoWith({
    artStudio: { projectAssets: "dev/tools/studio-assets/section.js" },
  });
  assert.equal(projectAssetsModule(legacy).rel, "dev/tools/studio-assets/section.js");
  const both = repoWith({
    spriteStudio: { projectAssets: "dev/tools/studio-assets/section.js" },
    artStudio: { projectAssets: "dev/tools/studio-assets/other.mjs" },
  });
  assert.equal(projectAssetsModule(both).rel, "dev/tools/studio-assets/other.mjs");
  await withServer(legacy, async (s) => {
    const st = JSON.parse((await s.authed("/api/art-studio/project-assets")).text);
    assert.deepEqual(st, {
      ok: true,
      configured: true,
      module: "dev/tools/studio-assets/section.js",
    });
    for (const p of [
      "/api/art-studio/project-assets/module.js",
      "/api/sprite-studio/project-assets/module.js",
    ]) {
      const mod = await s.authed(p);
      assert.equal(mod.status, 200, p);
      assert.match(mod.headers["content-type"], /text\/javascript/);
      assert.equal(mod.text, SRC);
      assert.equal((await s.anon(p)).status, 403, `${p} without a token`);
    }
    assert.equal((await s.anon("/api/art-studio/project-assets")).status, 403);
  });
});

test("a path outside the project, into harness state, or not a module is refused", async () => {
  const outside = makeTempDir("art-studio-outside-");
  writeFileSync(join(outside, "x.js"), SRC);
  for (const p of [
    "../x.js",
    join(outside, "x.js"),
    "dev/../../x.js",
    ".playdreams/var/jen/evil.js",
    ".playdreams/var/jen/sprite-studio/session-token",
    "dev/tools/studio-assets",
    "dev/tools/studio-assets/missing.js",
  ]) {
    const repo = repoWith({ artStudio: { projectAssets: p } });
    const mod = projectAssetsModule(repo);
    assert.equal(mod.configured, true, p);
    assert.equal(mod.rel, undefined, p);
    assert.equal(typeof mod.error, "string", p);
    await withServer(repo, async (s) => {
      const st = JSON.parse((await s.authed("/api/art-studio/project-assets")).text);
      assert.equal(st.module, null, p);
      assert.ok(!st.error.includes(repo) && !st.error.includes(outside), "no path on the wire");
      assert.equal((await s.authed("/api/art-studio/project-assets/module.js")).status, 404, p);
    });
  }
});

test("a module that imports Node builtins is refused with a reason, not served", async () => {
  const sources = [
    'import { readFileSync } from "node:fs";\nexport function mount() {}\n',
    "import path from 'path';\nexport function mount() {}\n",
    'export { promises } from "fs/promises";\nexport function mount() {}\n',
    'export async function mount() { await import("node:child_process"); }\n',
    'const fs = require("fs");\nexport function mount() {}\n',
  ];
  for (const src of sources) {
    const repo = repoWith({ artStudio: { projectAssets: "dev/tools/studio-assets/node.js" } });
    writeFileSync(join(repo, "dev/tools/studio-assets/node.js"), src);
    const mod = projectAssetsModule(repo);
    assert.equal(mod.configured, true, src);
    assert.equal(mod.rel, undefined, src);
    assert.match(mod.error, /Node builtin/, src);
    assert.match(mod.error, /browser/, src);
    await withServer(repo, async (s) => {
      const st = JSON.parse((await s.authed("/api/art-studio/project-assets")).text);
      assert.equal(st.module, null, src);
      assert.match(st.error, /Node builtin/, src);
      assert.equal((await s.authed("/api/art-studio/project-assets/module.js")).status, 404, src);
    });
  }
  const ok = repoWith({ artStudio: { projectAssets: "dev/tools/studio-assets/ok.js" } });
  writeFileSync(
    join(ok, "dev/tools/studio-assets/ok.js"),
    'import { x } from "./bundled.js";\nimport "https://example.test/lib.js";\nexport function mount() {}\n',
  );
  assert.equal(projectAssetsModule(ok).rel, "dev/tools/studio-assets/ok.js");
});
