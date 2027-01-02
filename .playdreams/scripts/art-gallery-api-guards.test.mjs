// Gallery API guards: the token/Host gate on every route, containment (outside repo, symlink),
// the dispatcher reaching the gallery router, and no absolute path in any JSON reply.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendEvent } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { assertNoAbsPath, call, makeRepo, png } from "./lib/art-gallery-testkit.mjs";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { handleApi } from "./sprite-studio-api.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { handlePrivateRequest } from "./sprite-studio-mount.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const ROUTES = [
  ["GET", "gallery"],
  ["GET", "gallery/facets"],
  ["GET", "gallery/item/a-x-000000"],
  ["GET", "gallery/file/a-x-000000"],
  ["GET", `gallery/ref/${"a".repeat(64)}`],
  ["GET", `gallery/asset/p-${"0".repeat(24)}`],
  ["GET", `gallery/version/p-${"0".repeat(24)}/${"a".repeat(64)}`],
  ["GET", `gallery/preview/p-${"0".repeat(24)}/${"a".repeat(64)}?s=64&r=${"b".repeat(64)}`],
  ["GET", "gallery/targets"],
  ["POST", "gallery/rescan"],
];

test("every route without the token or with a wrong Host is refused by checkRequest", async () => {
  const { repoRoot, ctx } = makeRepo("gal-gate-", { "Game/a.png": png(1) });
  for (const [method, rest] of ROUTES) {
    const body = method === "POST" ? {} : undefined;
    const noToken = await call(ctx, method, rest, { [TOKEN_HEADER]: undefined }, body);
    assert.equal(noToken.handled, true, rest);
    assert.ok([401, 403].includes(noToken.status), `${rest} no token -> ${noToken.status}`);
    assert.equal(noToken.json.code, "BAD_TOKEN");
    const badHost = await call(ctx, method, rest, { host: "evil.example:4178" }, body);
    assert.equal(badHost.status, 403, `${rest} bad host`);
    assert.equal(badHost.json.code, "BAD_HOST");
    for (const r of [noToken, badHost]) assertNoAbsPath(r, repoRoot);
  }
});

test("the versions read routes are GET/HEAD only", async () => {
  const { ctx } = makeRepo("gal-readonly-", { "Game/a.png": png(1) });
  for (const [, rest] of ROUTES.filter(
    ([m, r]) => m === "GET" && /asset|version|preview|targets/.test(r),
  ))
    for (const method of ["POST", "PUT", "DELETE"]) {
      const r = await call(ctx, method, rest, {}, {});
      assert.equal(r.status, 404, `${method} ${rest}`);
    }
});

test("POST rescan: refused without the token, answers ok with the token", async () => {
  const { repoRoot, ctx } = makeRepo("gal-rescan-", { "Game/a.png": png(1) });
  const denied = await call(ctx, "POST", "gallery/rescan", { [TOKEN_HEADER]: "nope" }, {});
  assert.equal(denied.status, 403);
  const ok = await call(ctx, "POST", "gallery/rescan", {}, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.added.length, 1);
  assert.deepEqual(ok.json.superseded, []);
  assert.equal(typeof ok.json.complete, "boolean");
  assertNoAbsPath(ok, repoRoot);
  const listed = await call(ctx, "GET", "gallery");
  assert.equal(listed.json.total, 1);
  assertNoAbsPath(listed, repoRoot);
});

test("a record whose path resolves outside the repo is 404 with no bytes", async () => {
  const { base, repoRoot, ctx } = makeRepo("gal-outside-");
  const outside = Buffer.from("OUTSIDE-SECRET-BYTES");
  writeFileSync(join(base, "outside.png"), outside);
  const ev = appendEvent(repoRoot, {
    type: "observed",
    file: { path: "../outside.png", sha256: sha(outside), kind: "image", mediaType: "image/png" },
  });
  const r = await call(ctx, "GET", `gallery/file/${ev.artId}`);
  assert.equal(r.status, 404);
  assert.equal(String(r.body).includes("OUTSIDE-SECRET"), false);
  assertNoAbsPath(r, base);
  const item = await call(ctx, "GET", `gallery/item/${ev.artId}`);
  assertNoAbsPath(item, base);
});

test("a record reached through a symlink out of the repo is 404", async (t) => {
  const { base, repoRoot, ctx } = makeRepo("gal-symlink-");
  const outDir = join(base, "elsewhere");
  mkdirSync(outDir, { recursive: true });
  const bytes = png(6);
  writeFileSync(join(outDir, "x.png"), bytes);
  try {
    symlinkSync(outDir, join(repoRoot, "Game"), "junction");
  } catch {
    t.skip("symlink/junction creation not permitted here");
    return;
  }
  const ev = appendEvent(repoRoot, {
    type: "observed",
    file: { path: "Game/x.png", sha256: sha(bytes), kind: "image", mediaType: "image/png" },
  });
  const r = await call(ctx, "GET", `gallery/file/${ev.artId}`);
  assert.equal(r.status, 404);
  assert.equal(r.headers["Content-Type"].startsWith("application/json"), true);
});

test("sprite-studio-api declines gallery paths and the dispatcher reaches the gallery router", async () => {
  const { repoRoot, ctx } = makeRepo("gal-route-", { "Game/a.png": png(1) });
  recordArt(repoRoot, { files: [join(repoRoot, "Game/a.png")], origin: "generated" });
  for (const p of ["gallery", "gallery/facets", "gallery/file/a-x-0", "gallery/targets"]) {
    const r = res();
    assert.equal(await handleApi(request("GET", `/api/art-studio/${p}`), r, ctx), false, p);
    assert.equal(r.statusCode, null, p);
  }
  const r = res();
  const handled = await handlePrivateRequest(request("GET", "/api/art-studio/gallery"), r, {
    ...ctx,
    root: join(repoRoot, ".playdreams/var/jen/sprite-studio"),
  });
  assert.equal(handled, true);
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().total, 1);
  assert.equal(JSON.stringify(r.json()).includes(repoRoot.replaceAll("\\", "/")), false);
});
