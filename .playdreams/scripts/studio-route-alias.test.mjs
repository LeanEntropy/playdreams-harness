// The Art Studio URL rename: every old /sprite-studio URL keeps working. Old shell pages redirect
// to their /art-studio URL with the sub-path and query kept; the old API, media and asset
// prefixes are aliased in place, behind the same token gate as the new ones.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createCompanionServer, spriteStudioContext } from "./companion-serve.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { legacyTarget, RENAMES } from "./studio-route-alias.mjs";

test("legacyTarget swaps the old prefix for the new one and keeps the rest verbatim", () => {
  assert.deepEqual(legacyTarget("/sprite-studio/gallery?code=abc&x=1"), {
    url: "/art-studio/gallery?code=abc&x=1",
    path: "/art-studio/gallery",
  });
  assert.equal(legacyTarget("/sprite-studio").url, "/art-studio");
  assert.equal(legacyTarget("/sprite-studio?take=a/b/t-001").url, "/art-studio?take=a/b/t-001");
  assert.equal(legacyTarget("/api/sprite-studio/library").url, "/api/art-studio/library");
  assert.equal(
    legacyTarget("/media/sprite-studio/g/reference/1.png").url,
    "/media/art-studio/g/reference/1.png",
  );
  assert.equal(legacyTarget("/sprite-studio/assets/../x").url, "/art-studio/assets/../x");
  for (const notOld of [
    "/sprite-studios",
    "/sprite-studio-x",
    "/SPRITE-STUDIO",
    "/art-studio",
    "/x/sprite-studio",
    null,
  ])
    assert.equal(legacyTarget(notOld), null, String(notOld));
  // Every new prefix is a shell, API or media prefix the studio serves.
  assert.deepEqual(
    RENAMES.map((r) => r.to),
    ["/api/art-studio/", "/media/art-studio/", SHELL_PATHS.studio],
  );
});

function raw(port, path, { method = "GET", headers = {} } = {}) {
  return new Promise((res, rej) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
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

async function withServer() {
  const repo = makeTempDir("art-studio-alias-");
  mkdirSync(join(repo, ".playdreams/var/jen/sprite-studio"), { recursive: true });
  const ss = spriteStudioContext({
    root: repo,
    port: 0,
    env: {},
    storeDeps: { exec: () => ({ status: 0 }) },
  });
  const server = createCompanionServer({ root: repo, spriteStudio: ss });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ss.port = server.address().port;
  const auth = { "x-sprite-studio-token": ss.token };
  return {
    anon: (p, o) => raw(ss.port, p, o),
    authed: (p, o) => raw(ss.port, p, { ...o, headers: { ...auth, ...(o?.headers ?? {}) } }),
    close: () => server.close(),
  };
}

test("the new /art-studio URLs serve; every old shell page redirects there, path and query kept", async () => {
  const s = await withServer();
  try {
    for (const p of Object.values(SHELL_PATHS)) {
      const page = await s.anon(p);
      assert.equal(page.status, 200, p);
      assert.match(page.text, /<title>[^<]+ &middot; Art Studio<\/title>/, p);
      const old = p.replace("/art-studio", "/sprite-studio");
      for (const method of ["GET", "HEAD"]) {
        const hop = await s.anon(`${old}?code=abc&take=hero/walk/t-001`, { method });
        assert.equal(hop.status, 301, `${method} ${old}`);
        assert.equal(hop.headers.location, `${p}?code=abc&take=hero/walk/t-001`, old);
        assert.equal(hop.headers["cache-control"], "no-store", "a redirect browsers will not pin");
      }
    }
  } finally {
    s.close();
  }
});

test("the old API, media and asset prefixes are aliased behind the same gate", async () => {
  const s = await withServer();
  try {
    for (const p of ["/api/sprite-studio/library", "/api/art-studio/library"]) {
      assert.equal((await s.authed(p)).status, 200, p);
      assert.equal((await s.anon(p)).status, 403, `${p} without a token`);
    }
    // Same answer on either spelling, authed or not, and a wrong token is refused on both.
    for (const route of ["library", "takes", "gallery/facets", "project-assets", "no-such-route"]) {
      const [oldA, newA] = [
        await s.authed(`/api/sprite-studio/${route}`),
        await s.authed(`/api/art-studio/${route}`),
      ];
      assert.equal(oldA.status, newA.status, route);
      assert.equal(oldA.text, newA.text, route);
      const [oldN, newN] = [
        await s.anon(`/api/sprite-studio/${route}`),
        await s.anon(`/api/art-studio/${route}`),
      ];
      assert.equal(oldN.status, 403, route);
      assert.deepEqual([oldN.status, oldN.text], [newN.status, newN.text], route);
      const bad = { headers: { "x-sprite-studio-token": "0".repeat(64) } };
      assert.equal((await s.anon(`/api/sprite-studio/${route}`, bad)).status, 403, route);
    }
    // A write to an old API path is aliased, not redirected: in-flight POSTs keep working.
    const post = await s.anon("/api/sprite-studio/library", { method: "POST" });
    assert.notEqual(post.status, 301);
    for (const p of [
      "/media/sprite-studio/goblin/reference/1.png",
      "/media/art-studio/goblin/reference/1.png",
    ]) {
      assert.equal((await s.authed(p)).status, 404, p);
      assert.equal((await s.anon(p)).status, 403, p);
    }
    for (const p of [
      "/sprite-studio/assets/sprite-studio.css",
      "/art-studio/assets/sprite-studio.css",
    ]) {
      const css = await s.anon(p);
      assert.equal(css.status, 200, p);
      assert.match(css.headers["content-type"], /text\/css/, p);
    }
    // An old near-miss is not a page: no redirect, the gate's 403 / the studio's 404.
    assert.equal((await s.anon("/sprite-studio/nope")).status, 403);
    assert.equal((await s.authed("/sprite-studio/nope")).status, 404);
    // An old target that walks out of the private space and back into the store is still refused.
    const store = await s.authed(
      "/sprite-studio/assets/..%2f..%2f.playdreams/var/jen/sprite-studio/x",
    );
    assert.notEqual(store.status, 200);
  } finally {
    s.close();
  }
});
