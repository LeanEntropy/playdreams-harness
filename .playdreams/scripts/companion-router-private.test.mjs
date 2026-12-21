// .playdreams/scripts/companion-router-private.test.mjs
//
// The router deny list. Split out of companion-router.test.mjs because the boundary owns
// more cases than the proxy it guards, and because these tests import the Sprite Studio
// modules that the router itself deliberately does not.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { register } from "./companion-registry.mjs";
import { createRouter, isPrivatePath, PRIVATE_PREFIXES } from "./companion-router.mjs";
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { MEDIA_PREFIX } from "./sprite-studio-media.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { ASSET_PREFIX, SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { LEGACY_PREFIXES } from "./studio-route-alias.mjs";

// Bounded whatever runner starts this file (node --test has no default timeout); every fetch has a
// deadline, and t.after closes both servers even when an assertion throws mid-test.
const T = { timeout: 30_000 };
const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(10_000), ...opts });
const closeAfter = (t, ...servers) =>
  t.after(() =>
    Promise.all(
      servers.map(
        (s) =>
          new Promise((r) => {
            s.closeAllConnections?.();
            s.close(() => r());
          }),
      ),
    ),
  );

test("every Art Studio route lives under one of the excluded prefixes, old and new", () => {
  assert.deepEqual(PRIVATE_PREFIXES, [
    "/art-studio",
    "/api/art-studio/",
    "/media/art-studio/",
    "/api/sprite-studio/",
    "/media/sprite-studio/",
    "/sprite-studio",
  ]);
  for (const url of [
    "/art-studio",
    "/art-studio/",
    "/art-studio/images",
    "/art-studio/assets/sprite-studio.css",
    "/api/art-studio/library",
    "/media/art-studio/goblin/reference/1.png",
    "/art-studio?x=1",
    "/ART-STUDIO/images",
    "/api/%2e%2e/api/art-studio/library",
    "/sprite-studio",
    "/sprite-studio/",
    "/sprite-studio/images",
    "/sprite-studio/library",
    "/sprite-studio/assets/sprite-studio.css",
    "/api/sprite-studio/library",
    "/media/sprite-studio/goblin/reference/1.png",
    "/sprite-studio?x=1",
    "/sprite-studio#frag",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

// The shapes handleShell deliberately declines (Task 25) are NOT somebody else's business
// over the tunnel: the shell returning false hands them to the Companion static handler,
// and the system property "everything under /sprite-studio is gated" is this router's to
// keep, not the shell's.
test("the near-misses handleShell declines are still denied by the router", () => {
  for (const url of [
    "/sprite-studio/",
    "/sprite-studio/images/",
    "/sprite-studio/nope",
    "/sprite-studio/assets",
    "/sprite-studio/assetsX/",
    "/sprite-studio/assets/deeper/thing.css",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

test("encoded and traversal variants cannot slip past the exclusion", () => {
  for (const url of [
    "/%73prite-studio",
    "/sprite%2Dstudio/images",
    "/api%2fsprite-studio/library",
    "/api/%2e%2e/api/sprite-studio/library",
    "/docs/../sprite-studio",
    "//sprite-studio",
    "/./sprite-studio/images",
    "/%2573prite-studio", // double-encoded
    "/api/%252e%252e/api/sprite-studio/library",
    "/sprite-studio\\images", // backslash separator (Windows)
  ])
    assert.equal(isPrivatePath(url), true, url);
});

test("case variants are denied — Windows resolves them to the same file", () => {
  for (const url of [
    "/Sprite-Studio",
    "/SPRITE-STUDIO/images",
    "/API/Sprite-Studio/library",
    "/.PlayDreams/var/jen/Sprite-Studio/session-token",
  ])
    assert.equal(isPrivatePath(url), true, url);
});

test("an unparseable path is DENIED — the exclusion fails closed", () => {
  assert.equal(isPrivatePath("/%E0%A4%A"), true);
  assert.equal(isPrivatePath("/%25E0%25A4%25A"), true); // fails on the second round
  assert.equal(isPrivatePath(null), true);
  assert.equal(isPrivatePath(undefined), true);
});

test("a target that is not an origin-form path is DENIED", () => {
  // Absolute-form (`GET http://host/path`) reaches req.url verbatim. Prefix-matching it
  // finds nothing, while anything downstream that parses it as a URL sees the path — the
  // exact shape of a router/handler disagreement. Refuse it instead of guessing.
  for (const url of [
    "http://evil.example/api/sprite-studio/library",
    "https://evil.example/docs/companion/index.html",
    "*",
    "sprite-studio",
    "",
  ])
    assert.equal(isPrivatePath(url), true, JSON.stringify(url));
});

test("a NUL byte anywhere in the decoded path is DENIED", () => {
  assert.equal(isPrivatePath("/sprite-studio%00.txt"), true);
  assert.equal(isPrivatePath("/docs/companion/index.html%00.png"), true);
});

test("ordinary Companion paths are still proxied", () => {
  for (const url of [
    "/docs/companion/index.html",
    "/art/hero.png",
    "/api/reply",
    "/sprites-elsewhere",
    "/sprite-studios",
    "/api/sprite-studio-elsewhere/x",
    "/",
    "/index.html?sprite-studio=1",
  ])
    assert.equal(isPrivatePath(url), false, url);
});

// Derivation, pinned. The router cannot IMPORT these three: sprite-studio-api.mjs and
// sprite-studio-media.mjs pull the whole auth/store/upload graph, and sprite-studio-shell.mjs
// builds its asset table at module load — none of which belongs inside an always-on machine
// service whose job is to keep running when Sprite Studio is broken. So the literal list
// stays and this test is what makes it a derivation: move a prefix at its source and it dies.
test("PRIVATE_PREFIXES has not drifted from the modules that own each prefix", () => {
  assert.deepEqual(
    [...PRIVATE_PREFIXES].sort(),
    [SHELL_PATHS.studio, API_PREFIX, MEDIA_PREFIX, ...LEGACY_PREFIXES].sort(),
  );
  // Every shell route and the asset prefix must fall under the ONE studio prefix, which is
  // the property Task 25 chose its URL shapes to give us.
  for (const p of [...Object.values(SHELL_PATHS), ASSET_PREFIX])
    assert.equal(isPrivatePath(p), true, p);
});

test(
  "the router answers 404 for an excluded path and never opens an upstream request",
  T,
  async (t) => {
    const reg = join(tmpdir(), `creg-router-private-${process.pid}.json`);
    rmSync(reg, { force: true });

    let upstreamHits = 0;
    const upstream = createServer((_req, res) => {
      upstreamHits += 1;
      res.writeHead(200);
      res.end("LEAKED");
    });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    register("t3", upstream.address().port, { pid: process.pid }, reg);

    const router = createRouter({ base: "games.example", registryFile: reg });
    closeAfter(t, router, upstream);
    await new Promise((r) => router.listen(0, "127.0.0.1", r));
    const port = router.address().port;

    try {
      for (const path of [
        "/api/sprite-studio/library",
        "/sprite-studio",
        "/media/sprite-studio/goblin/reference/1.png",
        "/api/art-studio/library",
        "/art-studio/gallery",
        "/media/art-studio/goblin/reference/1.png",
        `/${STORE_REL}/session-token`,
        "/api/%2e%2e/api/sprite-studio/library",
      ]) {
        const res = await fetchT(`http://127.0.0.1:${port}${path}`, {
          headers: { "X-Companion-Subdomain": "t3" },
        });
        assert.equal(res.status, 404, path);
        const body = await res.text();
        assert.match(body, /not available/i, path);
        assert.doesNotMatch(body, /LEAKED/, path);
      }
      assert.equal(upstreamHits, 0, "the deny list must run before any upstream request");

      // ...and the same registered upstream is still reachable for everything else.
      const ok = await fetchT(`http://127.0.0.1:${port}/docs/companion/index.html`, {
        headers: { "X-Companion-Subdomain": "t3" },
      });
      assert.equal(ok.status, 200);
      assert.equal(upstreamHits, 1);
    } finally {
      router.close();
      upstream.close();
      rmSync(reg, { force: true });
    }
  },
);

test("a POST to an excluded path is denied without its body reaching upstream", T, async (t) => {
  const reg = join(tmpdir(), `creg-router-private-post-${process.pid}.json`);
  rmSync(reg, { force: true });

  let upstreamHits = 0;
  const upstream = createServer((_req, res) => {
    upstreamHits += 1;
    res.writeHead(200);
    res.end("{}");
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  register("t4", upstream.address().port, { pid: process.pid }, reg);

  const router = createRouter({ registryFile: reg });
  closeAfter(t, router, upstream);
  await new Promise((r) => router.listen(0, "127.0.0.1", r));
  const port = router.address().port;

  try {
    const res = await fetchT(`http://127.0.0.1:${port}/api/sprite-studio/images`, {
      method: "POST",
      headers: { "x-companion-subdomain": "t4", "content-type": "application/json" },
      body: JSON.stringify({ spend: "real money" }),
    });
    assert.equal(res.status, 404);
    assert.equal(upstreamHits, 0);
  } finally {
    router.close();
    upstream.close();
    rmSync(reg, { force: true });
  }
});

test("privatePrefixes is an option, and the store rule is not configurable away", () => {
  assert.equal(isPrivatePath("/sprite-studio", []), false);
  assert.equal(isPrivatePath("/art-studio", []), false);
  assert.equal(isPrivatePath("/only-this", ["/only-this"]), true);
  assert.equal(isPrivatePath(`/${STORE_REL}/session-token`, []), true);
});

// Minor 1: the deep-equal above pins the three prefixes that EXIST against a hand-listed
// triple, so it cannot fire when a future task ADDS a fourth top-level surface. This reads
// the surfaces out of the sources instead, so a new one has to be covered to land.
test("every sprite-studio route literal in the sources is denied", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const found = new Set();
  for (const f of readdirSync(dir).filter(
    (f) => f.startsWith("sprite-studio-") && f.endsWith(".mjs") && !f.includes(".test."),
  ))
    for (const m of readFileSync(join(dir, f), "utf8").matchAll(
      /["'`](\/[a-z0-9\-/]*(?:sprite|art)-studio[a-z0-9\-/]*)["'`]/g,
    ))
      found.add(m[1]);
  assert.ok(found.size >= 3, `expected route literals, found ${found.size}`);
  for (const p of found) assert.equal(isPrivatePath(p), true, `${p} is an uncovered surface`);
});
