import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { budgetProblems, compareSite, listSite, measureSite } from "./js-release-manifest.mjs";
import { serveFolder } from "./js-release-serve.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// Not compressible, so the gzip size is close to the size asked for.
const noise = (bytes, seed = 7) => {
  const out = Buffer.alloc(bytes);
  let x = seed;
  for (let i = 0; i < bytes; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x >>> 16;
  }
  return out;
};

function site(files) {
  const dir = makeTempDir("jssite-");
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return dir;
}

const HTML = `<html><head>
<script type="module" crossorigin src="./assets/index-a1.js"></script>
<link rel="modulepreload" href="./assets/vendor.js?v=1"></head></html>`;

test("budgets: the first load counts the page's scripts and preloads, not lazy chunks", () => {
  const dir = site({
    "index.html": HTML,
    "assets/index-a1.js": noise(20 * 1024),
    "assets/vendor.js": noise(30 * 1024, 9),
    "assets/lazy.js": noise(90 * 1024, 11),
  });
  const m = measureSite(dir, listSite(dir));
  assert.ok(m.initialJsGzipKB > 49 && m.initialJsGzipKB < 52, String(m.initialJsGzipKB));
  assert.deepEqual(budgetProblems(m, { initialJsGzipKB: 60, totalMB: 1 }), []);
});

test("budgets: over budget fails and names the largest files, largest first", () => {
  const dir = site({
    "index.html": HTML,
    "assets/index-a1.js": noise(20 * 1024),
    "assets/vendor.js": noise(30 * 1024, 9),
    "music/theme.ogg": noise(400 * 1024, 3),
  });
  const [js, total] = budgetProblems(measureSite(dir, listSite(dir)), {
    initialJsGzipKB: 10,
    totalMB: 0.2,
  });
  assert.match(js, /initialJsGzipKB.*10.*assets\/vendor\.js.*assets\/index-a1\.js/s);
  assert.match(total, /totalMB.*0\.2.*music\/theme\.ogg.*assets\/vendor\.js/s);
});

test("budgets: a base path in the page still finds the scripts; a missing script is an error", () => {
  const dir = site({
    "index.html": HTML.replaceAll('"./', '"/games/x/'),
    "assets/index-a1.js": noise(20 * 1024),
    "assets/vendor.js": noise(30 * 1024, 9),
  });
  assert.ok(measureSite(dir, listSite(dir), "/games/x/").initialJsGzipKB > 49);
  rmSync(join(dir, "assets/vendor.js"));
  assert.match(measureSite(dir, listSite(dir), "/games/x/").missing[0], /vendor\.js/);
});

const first = (head) => {
  const dir = site({ "index.html": `<html><head>${head}</head></html>`, "a.js": noise(20 * 1024) });
  return measureSite(dir, listSite(dir));
};

test("budgets: comments and addresses that are not files are left out", () => {
  const m = first(`<!-- <script src="./old.js"></script> -->
<script src="data:text/javascript,1"></script><script src="blob:x"></script>
<script src="https://cdn.example/x.js"></script><script src="//cdn.example/y.js"></script>
<script>const s = "<!-- "; const t = '<script src="./text.js">';</script>
<script src=./a.js></script><!-- end -->`);
  assert.deepEqual(
    m.initial.map((f) => f.path),
    ["a.js"],
    "the real script counts, although text before it looks like a comment",
  );
});

test("budgets: a script the host adds is reported; any other missing file is named in one line", () => {
  assert.deepEqual(first('<script src="/_vercel/insights/script.js"></script>').fromHost, [
    "/_vercel/insights/script.js",
  ]);
  for (const src of ["/lib/gone.js", "./gone.js", "../gone.js", "./%zz.js"]) {
    const { missing } = first(`<script src="${src}"></script>`);
    assert.equal(missing.length, 1, src);
    assert.ok(missing[0].includes(src) && !/\n/.test(missing[0]), src);
  }
});

test("compare: a changed, missing or extra file is named", () => {
  const dir = site({ "index.html": "a", "a.js": "b", "c.bin": "c" });
  const files = listSite(dir);
  assert.deepEqual(compareSite(dir, files), []);
  writeFileSync(join(dir, "a.js"), "B");
  rmSync(join(dir, "c.bin"));
  writeFileSync(join(dir, "new.txt"), "n");
  const problems = compareSite(dir, files).join("\n");
  assert.match(problems, /changed.*a\.js/);
  assert.match(problems, /missing.*c\.bin/);
  assert.match(problems, /extra.*new\.txt/);
});

test("serve: only the folder, only under its path, and never above it", async () => {
  const dir = site({ "index.html": "home", "a b/x.js": "1" });
  const s = await serveFolder({ dir, base: "/play/x/" });
  try {
    const at = (p) => fetch(new URL(p, s.url));
    assert.equal(await (await at("")).text(), "home");
    const js = await at("a%20b/x.js");
    assert.match(js.headers.get("content-type"), /javascript/);
    for (const p of ["nope.js", "/index.html", "/", "%2e%2e%2f%2e%2e%2fpackage.json"])
      assert.equal((await at(p)).status, 404, p);
  } finally {
    await s.close();
  }
});
