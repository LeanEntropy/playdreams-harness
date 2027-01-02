// Every browser module the Studio pages load is served by the shell's asset handler. A static import
// of a file missing from the frozen allowlist (sprite-studio-shell-assets.mjs) is a 404, and one
// failed static import stops the WHOLE importing module: settings-folders.js once left the entire
// Settings page uninitialised. The walk starts from the <script> tags of every rendered shell (and
// every allowlisted .js), fetches each module THROUGH handleShell and follows its imports.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSET_PREFIX, handleShell, SHELL_ASSETS, SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { extraAssetListed, importMap } from "./sprite-studio-shell-assets.mjs";
import { registerViewerAssets } from "./viewer-runtime.mjs";

registerViewerAssets(); // as sprite-studio-mount does: "three" resolves through the page import map

const PORT = 4178;
const ROOT = process.cwd();
const ctx = { port: PORT, token: "t".repeat(64), repoRoot: ROOT, root: ROOT };

async function get(url) {
  const r = {
    statusCode: null,
    body: null,
    writeHead(c) {
      this.statusCode = c;
    },
    end(b) {
      this.body = b == null ? "" : String(b);
    },
  };
  await handleShell({ method: "GET", url, headers: { host: `127.0.0.1:${PORT}` } }, r, ctx);
  return r;
}

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** Relative module specifiers of one module: static, side-effect, re-export and dynamic imports. */
function importsOf(src) {
  const code = strip(src);
  const out = new Set();
  const forms = [
    /^\s*import\s+[^"'`;()]*?\bfrom\s*["']([^"']+)["']/gm,
    /^\s*import\s*["']([^"']+)["']/gm,
    /^\s*export\s+[^"'`;()]*?\bfrom\s*["']([^"']+)["']/gm,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of forms) for (const m of code.matchAll(re)) out.add(m[1]);
  return [...out];
}

/** `spec` through the page's import map -> the URL rest after ASSET_PREFIX, or null (not mapped). */
function mapSpecifier(spec) {
  const imports = importMap(ASSET_PREFIX)?.imports ?? {};
  const hit = Object.hasOwn(imports, spec)
    ? imports[spec]
    : Object.entries(imports)
        .filter(([k]) => k.endsWith("/") && spec.startsWith(k))
        .map(([k, v]) => v + spec.slice(k.length))[0];
  return hit ? hit.slice(ASSET_PREFIX.length) : null;
}

test("importsOf reads every import form", () => {
  const src = [
    'import { a } from "./a.js";',
    'import "./b.js";',
    'import * as c from "./c.js";',
    'export { d } from "./d.js";',
    'const e = await import("./e.js");',
    '// import "./commented.js";',
  ].join("\n");
  assert.deepEqual(importsOf(src).sort(), ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js"]);
});

test("every module a Studio page loads, and every module those import, is served (200)", async () => {
  const roots = new Set(Object.keys(SHELL_ASSETS).filter((n) => n.endsWith(".js")));
  for (const url of Object.values(SHELL_PATHS)) {
    const page = await get(url);
    assert.equal(page.statusCode, 200, url);
    for (const m of page.body.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
      assert.ok(m[1].startsWith(ASSET_PREFIX), `${url}: script outside the asset prefix: ${m[1]}`);
      roots.add(m[1].slice(ASSET_PREFIX.length));
    }
  }
  const seen = new Set();
  const missing = [];
  const queue = [...roots].map((name) => ({ name, from: "shell" }));
  while (queue.length) {
    const { name, from } = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const r = await get(`${ASSET_PREFIX}${name}`);
    if (r.statusCode !== 200) {
      missing.push(`${name} (imported by ${from}) -> ${r.statusCode}`);
      continue;
    }
    for (const spec of importsOf(r.body)) {
      // A bare specifier must resolve through the import map to a registered extra asset (served
      // only once downloaded, so it is checked as listed, not fetched).
      const mapped = mapSpecifier(spec);
      if (mapped !== null) {
        assert.ok(extraAssetListed(mapped), `${name}: "${spec}" maps to an unlisted asset`);
        continue;
      }
      assert.match(spec, /^\.\/[a-z][a-z0-9-]*\.js$/, `${name}: import "${spec}" is not a sibling`);
      queue.push({ name: spec.slice(2), from: name });
    }
  }
  assert.deepEqual(missing, [], "a browser module dependency the asset handler does not serve");
  assert.ok(seen.has("settings-folders.js"), "the walk reached the Settings page's folder module");
});
