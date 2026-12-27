import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "./lib/env-child.mjs";
import { serveFolder } from "./lib/js-release-serve.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { browserSkip, findWebModules, NO_WEB_MODULES, until } from "./lib/web-lab-testkit.mjs";
import { applyPwa } from "./web-pwa.mjs";
import { loadPlaywright } from "./web-run-util.mjs";

const PAGE = `<!doctype html><html><head><meta name="theme-color" content="#0b0e14"><title>G</title></head>
<body><script src="./game.js"></script></body></html>`;

function site(text = "v1", files = {}) {
  const dir = makeTempDir("webpwa-");
  mkdirSync(join(dir, "assets"));
  const all = {
    "index.html": PAGE,
    "game.js": `window.build = "${text}";`,
    "assets/a #1.bin": "0123456789",
    ...files,
  };
  for (const [f, body] of Object.entries(all)) writeFileSync(join(dir, f), body);
  return dir;
}
const pwa = (dir, enabled, id = "my-game") => applyPwa({ site: dir, id, name: "My Game", enabled });
const read = (dir, f) => readFileSync(join(dir, f), "utf8");

test("off: a worker is always shipped and the page is left exactly as it was", () => {
  const dir = site();
  pwa(dir, false);
  assert.equal(read(dir, "index.html"), PAGE);
  assert.match(read(dir, "sw.js"), /unregister/);
});

test("on: relative links, and a cache name that changes with any file", () => {
  const [a, b, c] = [site(), site(), site("v2")];
  for (const d of [a, b, c]) pwa(d, true);
  assert.equal(read(a, "sw.js"), read(b, "sw.js"), "same files, same worker");
  assert.notEqual(read(a, "sw.js"), read(c, "sw.js"));
  const html = read(a, "index.html");
  assert.match(html, /<link rel="manifest" href="\.\/manifest\.webmanifest"[\s\S]*<\/head>/);
  assert.match(html, /register\("\.\/sw\.js"/);
  const m = JSON.parse(read(a, "manifest.webmanifest"));
  assert.deepEqual([m.name, m.start_url, m.scope], ["My Game", "./", "./"]);
});

test("a game with its own sw.js is never overwritten in silence", () => {
  assert.throws(() => pwa(site("v1", { "sw.js": "mine" }), true), /sw\.js/);
  const dir = site("v1", { "sw.js": "mine" });
  assert.match(pwa(dir, false).notes.join(), /own sw\.js/);
  assert.equal(read(dir, "sw.js"), "mine");
});

test("on: files a host reads or hides are not promised offline", () => {
  const dir = site("v1", {
    _headers: "/*",
    _redirects: "/a /b",
    ".nojekyll": "",
    "assets/.DS_Store": "x",
  });
  const { notes } = pwa(dir, true);
  const files = JSON.parse(/^const FILES = (.*);$/m.exec(read(dir, "sw.js"))[1]);
  assert.deepEqual(files, ["./assets/a%20%231.bin", "./game.js", "./", "./manifest.webmanifest"]);
  assert.match(notes.join(), /_headers/, "and it says so");
});

const modules = findWebModules();
const opts = { skip: await browserSkip(modules), timeout: 120_000 };

// Not page.waitForFunction: it takes an async predicate's promise for a truthy answer.
const settled = async (page, check) =>
  assert.ok(
    await until(() => page.evaluate(check).catch(() => false)),
    `never became true: ${check}`,
  );

/** One origin with two mounted games; `mounts` can be changed between visits. */
async function browserLab(mounts, run) {
  const server = await serveFolder({ mounts });
  let browser;
  try {
    browser = await loadPlaywright(join(modules, "..")).chromium.launch();
    const context = await browser.newContext();
    const visit = async (path, { controlled }) => {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(new URL(path, server.url).href, { waitUntil: "load" });
      await page.waitForFunction((c) => !!navigator.serviceWorker.controller === c, controlled);
      assert.deepEqual(errors, []);
      return page;
    };
    const state = (page) =>
      page.evaluate(async () => ({
        scopes: (await navigator.serviceWorker.getRegistrations())
          .map((r) => new URL(r.scope).pathname)
          .sort(),
        caches: (await caches.keys()).sort(),
        build: window.build,
      }));
    await run({ server, context, visit, state });
  } finally {
    await browser?.close();
    await server.close();
  }
}

test(
  "BROWSER: on, then off, in a subfolder: the next visit ends with no worker and no cache",
  opts,
  async () => {
    const [on, off, other] = [site("v1"), site("v2"), site("other")];
    pwa(on, true);
    pwa(off, false);
    pwa(other, true);
    const mounts = { "/games/one/": on, "/games/two/": other };
    await browserLab(mounts, async ({ server, visit, state }) => {
      let page = await visit("/games/one/", { controlled: true });
      const first = await state(page);
      assert.deepEqual(first.scopes, ["/games/one/"]);
      assert.equal(first.caches.length, 1);
      await page.close();
      // The second game has the SAME id in another folder: neither may touch the other's cache.
      page = await visit("/games/two/", { controlled: true });
      assert.equal((await state(page)).caches.length, 2);
      await page.close();

      // Offline: the whole build answers from the cache, by query string and by byte range too.
      const hits = server.requests.length;
      page = await visit("/games/one/?testMode=1", { controlled: true });
      const got = await page.evaluate(async () => {
        const r = await fetch("./assets/a%20%231.bin", { headers: { Range: "bytes=2-4" } });
        return [r.status, r.headers.get("content-range"), await r.text()];
      });
      assert.deepEqual(got, [206, "bytes 2-4/10", "234"]);
      assert.deepEqual(
        server.requests.slice(hits).filter((p) => !p.endsWith("/sw.js")),
        [],
        "only the worker's own update check reaches the server",
      );
      await page.close();

      mounts["/games/one/"] = off;
      page = await visit("/games/one/", { controlled: false });
      await settled(page, async () => !(await navigator.serviceWorker.getRegistration()));
      const last = await state(page);
      assert.equal(last.build, "v2", "the page now comes from the host");
      assert.deepEqual(last.scopes, ["/games/two/"]);
      assert.equal(last.caches.length, 1, "only the other game's cache is left");
      assert.ok(last.caches[0].includes("/games/two/"));
    });
  },
);

test(
  "BROWSER: an ordinary update waits for the next visit and then replaces the old cache",
  opts,
  async () => {
    const [one, two] = [site("v1"), site("v2")];
    pwa(one, true);
    pwa(two, true);
    const mounts = { "/g/": one };
    await browserLab(mounts, async ({ server, context, visit, state }) => {
      // A page of the same site outside the game: it can watch the worker without holding it open.
      const outside = await context.newPage();
      await outside.goto(new URL("/", server.url).href);
      let page = await visit("/g/", { controlled: true });
      mounts["/g/"] = two;
      await page.reload();
      await settled(page, async () => !!(await navigator.serviceWorker.getRegistration())?.waiting);
      assert.equal((await state(page)).build, "v1", "a running game is never swapped underneath");
      await page.close();
      await settled(
        outside,
        async () => !(await navigator.serviceWorker.getRegistrations())[0].waiting,
      );
      page = await visit("/g/", { controlled: true });
      const s = await state(page);
      assert.deepEqual([s.build, s.caches.length], ["v2", 1]);
    });
  },
);

test("BROWSER: offline play works on a host that keeps its own files back", opts, async () => {
  const dir = site("v1", { _headers: "/*", ".nojekyll": "" });
  pwa(dir, true);
  for (const f of ["_headers", ".nojekyll"]) rmSync(join(dir, f)); // the host answers 404 for these
  await browserLab({ "/g/": dir }, async ({ visit }) => {
    await visit("/g/", { controlled: true });
  });
});

test("BROWSER: when offline play cannot be set up, the console says so", opts, async () => {
  for (const [gone, want] of [
    ["game.js", /offline play could not be set up/i],
    ["sw.js", /offline play could not be set up/i],
  ]) {
    const dir = site();
    pwa(dir, true);
    rmSync(join(dir, gone));
    await browserLab({ "/g/": dir }, async ({ context, server }) => {
      const page = await context.newPage();
      const said = [];
      page.on("console", (m) => m.type() === "error" && said.push(m.text()));
      await page.goto(server.url);
      assert.ok(await until(() => said.some((s) => want.test(s))), `${gone}: ${said.join("; ")}`);
    });
  }
});

// Runs this file's browser tests in a child that has no browser. It must end by itself, soon.
test("a missing browser skips the browser tests and leaves no server running", {
  skip: !modules && NO_WEB_MODULES,
}, () => {
  const none = {
    PLAYWRIGHT_BROWSERS_PATH: makeTempDir("no-browsers-"),
    PD_TEST_WEB_MODULES: modules,
  };
  const args = ["--test", "--test-reporter=tap", "--test-name-pattern=^BROWSER"];
  for (const file of ["web-pwa.test.mjs", "lib/js-release-smoke.test.mjs"]) {
    const r = spawnSync(process.execPath, [...args, join(import.meta.dirname, file)], {
      encoding: "utf8",
      env: { ...spawnEnvForTests(), ...none },
      keepEnv: Object.keys(none),
      timeout: 90_000,
    });
    assert.equal(r.status, 0, `${file}: ${r.signal ?? ""}${r.stdout}`);
    const lines = r.stdout.match(/^ok .*BROWSER.*$/gm);
    assert.ok(lines.length >= 4, file);
    for (const l of lines) assert.match(l, /# SKIP .*npx playwright install chromium/);
  }
});
