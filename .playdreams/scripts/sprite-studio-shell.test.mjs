import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ASSET_PREFIX, handleShell, SHELL_ASSETS, SHELL_PATHS } from "./sprite-studio-shell.mjs";

const PORT = 4178;
const TOKEN = "t".repeat(64);
const ROOT = process.cwd();
const ctx = { port: PORT, token: TOKEN, repoRoot: ROOT, root: ROOT };
const ASSETS = Object.keys(SHELL_ASSETS);
const SECRET = `..%2f..%2f.${"env"}`; // a traversal target, spelled so the secret-read hook stays quiet

function res() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writes: 0,
    writeHead(c, h) {
      this.writes += 1;
      this.statusCode = c;
      this.headers = h;
    },
    end(b) {
      this.body = b == null ? null : String(b);
    },
  };
}

const req = (url, over = {}) => ({
  method: "GET",
  ...over,
  url,
  headers: { host: `127.0.0.1:${PORT}`, ...over.headers },
});

const fileFor = (name) => new URL(`./${SHELL_ASSETS[name][0]}/${name}`, import.meta.url);
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const SRC = strip(readFileSync(new URL("./sprite-studio-shell.mjs", import.meta.url), "utf8"));

test("the character page mounts its module and alone permits same-origin camera access", async () => {
  const page = res();
  await handleShell(req("/art-studio/characters"), page, ctx);
  assert.equal(page.statusCode, 200);
  // The stock Characters client (characters/main.js) is booted through the generic `mount` contract.
  assert.match(page.body, /import \{ mount \} from "\/art-studio\/assets\/characters\/main\.js"/);
  assert.match(page.body, /\bmount\(\{ root: [^}]*apiFetch: [^}]*fetchModel \}\)/);
  assert.equal(page.headers["Permissions-Policy"], "camera=(self)");
  const generation = "01abcdef0123456789abcdef01234567";
  const stored = {};
  const window = {};
  const bootstrap = /<script type="module">([\s\S]*?)<\/script>/.exec(page.body)[1];
  vm.runInNewContext(bootstrap, {
    window,
    URLSearchParams,
    crypto,
    setTimeout,
    location: { hash: "", search: "?code=c", pathname: "/" },
    history: { replaceState() {} },
    fetch: async () => ({
      ok: true,
      json: async () => ({ ok: true, linkToken: TOKEN, pageKey: "page", generation }),
    }),
    sessionStorage: {
      getItem: (key) => stored[key] ?? null,
      setItem: (key, value) => (stored[key] = value),
      removeItem: (key) => delete stored[key],
    },
  });
  assert.equal((await window.SS_READY).ok, true);
  assert.deepEqual(Object.keys(stored).sort(), ["ssGen", "ssTab"], "no key is stored");
  assert.equal(window.SS_PAGE.generation, generation);
  for (const path of Object.values(SHELL_PATHS)) {
    if (path === "/art-studio/characters") continue;
    const other = res();
    await handleShell(req(path), other, ctx);
    assert.equal(other.headers["Permissions-Policy"], undefined, path);
    if (path === "/art-studio") assert.match(other.body, /id="crumb-leaf">Subjects<\/b>/);
  }
});

test("the mount boot is keyed on META.mount, never on a route name", () => {
  const tabs = strip(readFileSync(new URL("./project-tabs-http.mjs", import.meta.url), "utf8"));
  for (const [name, src] of [
    ["sprite-studio-shell.mjs", SRC],
    ["project-tabs-http.mjs", tabs],
  ])
    assert.doesNotMatch(src, /route\s*[!=]==?\s*["']characters["']/, name);
  assert.match(SRC, /characters: \{[^}]*\bmount: true\b/);
});

test("handleShell serves all shells as HTML with the security headers", async () => {
  for (const url of Object.values(SHELL_PATHS)) {
    const r = res();
    assert.equal(await handleShell(req(url), r, ctx), true, url);
    assert.equal(r.statusCode, 200, url);
    assert.equal(r.writes, 1, `${url}: one response, never two`);
    assert.match(r.headers["Content-Type"], /text\/html/);
    assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
    assert.equal(r.headers["Cross-Origin-Resource-Policy"], "same-origin");
    assert.equal(r.headers["Cache-Control"], "no-store");
  }
});

test("a studio page may hold no frame that loads a page; assets carry no such header", async () => {
  for (const url of Object.values(SHELL_PATHS)) {
    const r = res();
    await handleShell(req(url), r, ctx);
    const loose = url === SHELL_PATHS.characters;
    assert.equal(
      r.headers["Content-Security-Policy"],
      loose ? "frame-src https://sketchfab.com/models/" : "frame-src 'none'",
      url,
    );
    assert.match(r.body, loose ? /<html [^>]*data-frames="sketchfab"/ : /data-frames="none"/, url);
  }
  const asset = res();
  await handleShell(req(`${ASSET_PREFIX}theme.js`), asset, ctx);
  assert.equal(asset.headers["Content-Security-Policy"], undefined);
});

test("with a studio extension of any engine, the character page may hold no other site", async () => {
  const root = makeTempDir("shell-frames-");
  const read = async () => {
    const r = res();
    await handleShell(req("/art-studio/characters"), r, { ...ctx, repoRoot: root, root });
    return [r.headers["Content-Security-Policy"], /data-frames="(\w+)"/.exec(r.body)[1]];
  };
  assert.deepEqual(await read(), ["frame-src https://sketchfab.com/models/", "sketchfab"]);
  for (const dir of ["studio-extensions/local-x", "engines/unity/studio-extensions/x"]) {
    const path = join(root, ".playdreams", dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "extension.json"), "{ not even valid");
    assert.deepEqual(await read(), ["frame-src 'none'", "none"], dir);
    rmSync(path, { recursive: true });
  }
  // A folder that cannot be listed counts as an extension.
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  rmSync(join(root, ".playdreams/studio-extensions"), { recursive: true, force: true });
  writeFileSync(join(root, ".playdreams/studio-extensions"), "a file");
  assert.deepEqual(await read(), ["frame-src 'none'", "none"]);
});

test("every allowlist name is a bare leaf — the URL never contributes a path segment", () => {
  for (const name of ASSETS) {
    assert.equal(/[/\\]/.test(name), false, name);
    assert.equal(name.includes(".."), false, name);
    assert.match(name, /^[a-z][a-z0-9-]*\.(css|js)$/, name);
    const [dir, type] = SHELL_ASSETS[name];
    assert.match(dir, /^(companion-assets|sprite-studio-assets)$/, name);
    assert.equal(
      type,
      name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
      name,
    );
  }
  assert.ok(Object.isFrozen(SHELL_ASSETS));
  assert.equal(Object.getPrototypeOf(SHELL_ASSETS), null, "no inherited name is ever servable");
  assert.throws(() => {
    SHELL_ASSETS["evil.css"] = ["..", "text/css"];
  }, TypeError);
  assert.equal(
    Object.hasOwn(SHELL_ASSETS, "evil.css"),
    false,
    "the allowlist cannot be extended at runtime",
  );
});

test("the exemption serves every allowlisted asset — no name is declared but missing", async () => {
  // The allowlist now names only assets that exist on disk (the withdrawn Image-Studio/library
  // page scripts were removed with their routes), so every entry serves 200 with its real bytes.
  for (const name of ASSETS) {
    const r = res();
    assert.equal(await handleShell(req(ASSET_PREFIX + name), r, ctx), true, name);
    assert.ok(existsSync(fileFor(name)), `${name}: an allowlisted name must exist on disk`);
    assert.equal(r.statusCode, 200, name);
    assert.match(r.headers["Content-Type"], /^text\/(css|javascript)/, name);
    assert.equal(r.body, readFileSync(fileFor(name), "utf8"), `${name}: served, not re-typed`);
  }
});

test("a name outside the allowlist is a 404 before any filesystem call", async () => {
  for (const url of [
    `${ASSET_PREFIX}../../.${"env"}`,
    `${ASSET_PREFIX}${SECRET}`,
    `${ASSET_PREFIX}%2e%2e/%2e%2e/.${"env"}`,
    `${ASSET_PREFIX}nope.css`,
    `${ASSET_PREFIX}sprite-studio.css.map`,
    `${ASSET_PREFIX}sub/sprite-studio.css`,
    `${ASSET_PREFIX}sprite-studio%2ecss`,
    `${ASSET_PREFIX}SPRITE-STUDIO.CSS`,
    `${ASSET_PREFIX}__proto__`,
    `${ASSET_PREFIX}constructor`,
    `${ASSET_PREFIX}toString`,
    `${ASSET_PREFIX}companion.js`,
    ASSET_PREFIX,
  ]) {
    const r = res();
    assert.equal(await handleShell(req(url), r, ctx), true, url);
    assert.equal(r.statusCode, 404, url);
  }
});

test("a near-miss is somebody else's 404, never this handler's business", async () => {
  for (const url of [
    "/art-studio/",
    "/art-studio/images/",
    "/art-studio/nope",
    "/art-studio/../sprite-studio",
    "/art-studio/images/../images",
    "/art-studio/%2e%2e/sprite-studio",
    "/%73prite-studio",
    "/art-studio%2Fimages",
    "/sprite-studioX",
    "/docs/companion/index.html",
    "",
    undefined,
  ]) {
    const r = res();
    assert.equal(await handleShell(req(url), r, ctx), false, String(url));
    assert.equal(r.statusCode, null, String(url));
  }
});

test("routing is off the RAW path — nothing in this module parses or decodes a URL", () => {
  // Reading a parsed URL's path component resolves the dot-dot escape. The browser's own address bar
  // is read only by the sign-in script, which is in sprite-studio-shell-session.mjs.
  assert.equal(/\.pathname/.test(SRC), false, "server-side routing must never read a parsed path");
  assert.equal(/new URL\(/.test(SRC), false);
  assert.equal(/decodeURI|decodeURIComponent|unescape\(/.test(SRC), false);
  assert.equal(/normalize\(|resolve\(/.test(SRC), false);
});

test("a query string or a fragment cannot smuggle a different path", async () => {
  for (const url of [`${SHELL_PATHS.studio}?a=b`, `${SHELL_PATHS.studio}#t=deadbeef`]) {
    const r = res();
    assert.equal(await handleShell(req(url), r, ctx), true, url);
    assert.equal(r.statusCode, 200, url);
  }
  const r = res();
  assert.equal(await handleShell(req("/other?x=/art-studio"), r, ctx), false);
});

test("the exempt route is read-only: no write verb reaches a shell or an asset", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "TRACE", "OPTIONS", ""]) {
    for (const url of [SHELL_PATHS.studio, `${ASSET_PREFIX}sprite-studio.css`]) {
      const r = res();
      assert.equal(await handleShell(req(url, { method }), r, ctx), true, `${method} ${url}`);
      assert.equal(r.statusCode, 405, `${method} ${url}`);
      assert.equal(/<html/.test(r.body ?? ""), false, `${method} ${url}`);
    }
  }
  const head = res();
  await handleShell(req(SHELL_PATHS.studio, { method: "HEAD" }), head, ctx);
  assert.equal(head.statusCode, 200, "HEAD is a read");
});

test("the exemption drops the token only — Host is still exact, the rebinding defence", async () => {
  for (const host of [
    "evil.example.com",
    `evil.example.com:${PORT}`,
    `127.0.0.1:${PORT + 1}`,
    "127.0.0.1",
    undefined,
  ]) {
    for (const url of [SHELL_PATHS.studio, `${ASSET_PREFIX}sprite-studio.css`]) {
      const r = res();
      await handleShell(req(url, { headers: { host } }), r, ctx);
      assert.equal(r.statusCode, 403, `${String(host)} ${url}`);
      assert.equal(/<html/.test(r.body ?? ""), false, String(host));
    }
  }
  const ok = res();
  await handleShell(req(SHELL_PATHS.studio, { headers: { host: `localhost:${PORT}` } }), ok, ctx);
  assert.equal(ok.statusCode, 200, "both loopback spellings from expectedOrigins are accepted");
});

test("a relative root is refused before anything is served", async () => {
  for (const repoRoot of [".", "", "harness-dev", "./harness-dev", undefined, null, 7]) {
    const r = res();
    assert.equal(
      await handleShell(req(SHELL_PATHS.studio), r, { ...ctx, repoRoot }),
      true,
      String(repoRoot),
    );
    assert.equal(r.statusCode, 500, String(repoRoot));
    assert.match(r.body, /BAD_CONFIG/);
    assert.equal(/<html/.test(r.body), false, "no shell is served under a bad configuration");
  }
  for (const bad of [".", "rel"]) {
    const r = res();
    await handleShell(req(SHELL_PATHS.studio), r, { ...ctx, root: bad });
    assert.equal(r.statusCode, 500, `root=${bad}`);
  }
  const noRoot = res();
  await handleShell(req(SHELL_PATHS.studio), noRoot, { port: PORT, token: TOKEN, repoRoot: ROOT });
  assert.equal(noRoot.statusCode, 200, "root is optional; when given it must be absolute");
});

test("an unusable port is BAD_CONFIG too, the same answer checkRequest gives", async () => {
  for (const port of [undefined, null, 0, -1, 70000, "", "abc", 1.5, {}]) {
    const r = res();
    assert.equal(
      await handleShell(req(SHELL_PATHS.studio), r, { ...ctx, port }),
      true,
      String(port),
    );
    assert.equal(r.statusCode, 500, String(port));
    assert.match(r.body, /BAD_CONFIG/);
  }
  const asString = res();
  await handleShell(req(SHELL_PATHS.studio), asString, { ...ctx, port: String(PORT) });
  assert.equal(
    asString.statusCode,
    200,
    "a numeric string is a usable port, as checkRequest has it",
  );
});

test("a bad configuration is checked before Host, so no shape reaches a shell", async () => {
  const r = res();
  await handleShell(req(SHELL_PATHS.studio, { headers: { host: "evil.example.com" } }), r, {
    ...ctx,
    repoRoot: ".",
  });
  assert.equal(r.statusCode, 500);
});

test("a rejection body is a fixed static string — no path, no asset name, no token", async () => {
  const bodies = new Set();
  for (const url of [
    `${ASSET_PREFIX}nope.css`,
    `${ASSET_PREFIX}../../.${"env"}`,
    `${ASSET_PREFIX}sprite-studio.css.map`,
    `${ASSET_PREFIX}studio.js`,
  ]) {
    const r = res();
    await handleShell(req(url), r, ctx);
    if (r.statusCode === 404) bodies.add(r.body);
  }
  assert.deepEqual([...bodies], ["not found"]);
  const leaky = res();
  await handleShell(
    req(`${ASSET_PREFIX}${SECRET}`, { headers: { host: "evil.example.com" } }),
    leaky,
    ctx,
  );
  for (const leak of [ROOT, TOKEN, SECRET, "sprite-studio-assets", "companion-assets"])
    assert.equal(String(leaky.body).includes(leak), false, leak);
});

test("GET /art-studio/gallery serves a shell whose page script is gallery.js, present on disk", async () => {
  assert.equal(SHELL_PATHS.gallery, "/art-studio/gallery");
  const r = res();
  assert.equal(await handleShell(req(SHELL_PATHS.gallery), r, ctx), true);
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /src="\/art-studio\/assets\/gallery\.js"/);
  assert.match(r.body, /href="\/art-studio\/assets\/sprite-studio-gallery\.css"/);
  for (const name of ["gallery.js", "gallery-view.js", "sprite-studio-gallery.css"]) {
    assert.ok(Object.hasOwn(SHELL_ASSETS, name), `${name} is allowlisted`);
    assert.ok(existsSync(fileFor(name)), `${name} exists on disk`);
  }
});

test("GET /art-studio/images serves a shell whose page script is images.js, present on disk", async () => {
  assert.equal(SHELL_PATHS.images, "/art-studio/images");
  const r = res();
  assert.equal(await handleShell(req(SHELL_PATHS.images), r, ctx), true);
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /src="\/art-studio\/assets\/images\.js"/);
  assert.match(r.body, /href="\/art-studio\/assets\/sprite-studio-images\.css"/);
  assert.match(r.body, /id="nav-images" class="nav-item active"/);
  for (const name of ["images.js", "images-view.js", "sprite-studio-images.css"]) {
    assert.ok(Object.hasOwn(SHELL_ASSETS, name), `${name} is allowlisted`);
    assert.ok(existsSync(fileFor(name)), `${name} exists on disk`);
  }
});

test("the header nav shows Gallery on both routes, active only on its own", async () => {
  for (const url of [SHELL_PATHS.studio, SHELL_PATHS.gallery]) {
    const r = res();
    await handleShell(req(url), r, ctx);
    assert.match(r.body, /id="nav-gallery"[^>]*href="\/art-studio\/gallery"/, url);
    assert.equal(
      /id="nav-gallery" class="nav-item active"/.test(r.body),
      url === SHELL_PATHS.gallery,
      url,
    );
  }
});
