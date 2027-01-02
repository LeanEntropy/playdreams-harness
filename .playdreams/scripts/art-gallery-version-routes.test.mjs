// Gallery API, version media (plan 2026-11-18 Task 8): version and preview routes — containment
// (link, junction, traversal, wrong sha, unknown ids, vanished checkout), ETag/304, the preview's
// binding to the presentation revision, file/<artId> ETags, and a non-git project.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { assertNoAbsPath, call, gitScene, makeRepo, png, put } from "./lib/art-gallery-testkit.mjs";
import { decodePng } from "./png-codec.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const pid = (rel) => pathIdOf(pathKey(rel));
const HERO = pid("art/hero.png");

async function scene() {
  const hero = png(1, 64, 64);
  const hero2 = png(9, 64, 64);
  const s = await gitScene(
    "gal-media-",
    { "art/hero.png": hero },
    { w1: { "art/hero.png": hero2 } },
  );
  return { ...s, hero, hero2, ctx: s.ctxFor(s.home) };
}

test("version route: verified bytes from the holding checkout, immutable, ETag and 304", async () => {
  const s = await scene();
  for (const [bytes, label] of [
    [s.hero, "primary"],
    [s.hero2, "worktree"],
  ]) {
    const r = await call(s.ctx, "GET", `gallery/version/${HERO}/${sha(bytes)}`);
    assert.equal(r.status, 200, label);
    assert.ok(Buffer.from(r.body).equals(bytes), label);
    assert.equal(r.headers["Content-Type"], "image/png");
    assert.equal(r.headers.ETag, `"${sha(bytes)}"`);
    assert.equal(r.headers["Cache-Control"], "private, max-age=31536000, immutable");
    assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  }
  const url = `gallery/version/${HERO}/${sha(s.hero)}`;
  const nm = await call(s.ctx, "GET", url, { "if-none-match": `"${sha(s.hero)}"` });
  assert.equal(nm.status, 304);
  assert.equal(nm.body, undefined);
  const head = await call(s.ctx, "HEAD", url);
  assert.equal(head.status, 200);
  assert.equal(head.body, undefined);
});

test("version route refuses wrong sha, unknown and malformed ids, and traversal", async () => {
  const s = await scene();
  for (const rest of [
    `gallery/version/${HERO}/${"a".repeat(64)}`,
    `gallery/version/${pid("art/none.png")}/${sha(s.hero)}`,
    `gallery/version/p-zz/${sha(s.hero)}`,
    `gallery/version/${HERO}/${sha(s.hero).toUpperCase()}`,
    `gallery/version/..%2f..%2fart/${sha(s.hero)}`,
    `gallery/version/${HERO}/../../../art/hero.png`,
    `gallery/preview/${HERO}/${"b".repeat(64)}?s=16&r=${"c".repeat(64)}`,
  ]) {
    const r = await call(s.ctx, "GET", rest);
    assert.equal(r.status, 404, rest);
    assert.equal(r.headers["Content-Type"].startsWith("application/json"), true, rest);
  }
});

test("a changed copy is 409, a vanished checkout is 404", async () => {
  const s = await scene();
  const url = `gallery/version/${HERO}/${sha(s.hero2)}`;
  put(s.roots.w1, "art/hero.png", png(4, 64, 64));
  const changed = await call(s.ctx, "GET", url);
  assert.equal(changed.status, 409);
  assert.equal(changed.json.code, "CHANGED");
  rmSync(s.roots.w1, { recursive: true, force: true });
  assert.equal((await call(s.ctx, "GET", url)).status, 404);
  assertNoAbsPath(changed, s.repo.base);
});

test("a copy reached through a junction or symlink is never served", async (t) => {
  const s = await scene();
  const out = join(s.repo.base, "outside");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "hero.png"), s.hero2);
  rmSync(join(s.roots.w1, "art"), { recursive: true, force: true });
  try {
    symlinkSync(out, join(s.roots.w1, "art"), "junction");
  } catch {
    t.skip("symlink/junction creation not permitted here");
    return;
  }
  for (const rest of [
    `gallery/version/${HERO}/${sha(s.hero2)}`,
    `gallery/preview/${HERO}/${sha(s.hero2)}?s=16&r=${"0".repeat(64)}`,
  ]) {
    const r = await call(s.ctx, "GET", rest);
    assert.equal(r.status, 404, rest);
    assert.equal(String(r.body).includes("PNG"), false);
  }
});

test("preview: a thumbnail bound to rev; a dependency-only edit moves rev and stales the URL", async () => {
  const s = await scene();
  const item = async () =>
    (await call(s.ctx, "GET", "gallery?versions=1")).json.items.find(
      (i) => i.path === "art/hero.png",
    );
  const before = await item();
  const url = (rev, size = 16) => `gallery/preview/${HERO}/${before.sha256}?s=${size}&r=${rev}`;
  const r = await call(s.ctx, "GET", url(before.rev));
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "image/png");
  assert.match(r.headers.ETag, /^"[0-9a-f]{64}"$/);
  assert.equal(r.headers["Cache-Control"], "private, max-age=31536000, immutable");
  const thumb = decodePng(Buffer.from(r.body));
  assert.deepEqual([thumb.width, thumb.height], [16, 16]);
  const nm = await call(s.ctx, "GET", url(before.rev), { "if-none-match": r.headers.ETag });
  assert.equal(nm.status, 304);
  const raw = await call(s.ctx, "GET", url(before.rev, 128));
  assert.ok(Buffer.from(raw.body).equals(s.hero), "within size: the version bytes");

  put(s.home, "art/hero.png.import", "[remap]\nimporter=texture\n");
  // Immediately, with no cache intervention: the route validates the LIVE rev, so the old URL is
  // refused at once even though the list's display memo (art-gallery-list-facts) still holds it.
  const stale = await call(s.ctx, "GET", url(before.rev));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "CHANGED");
  assert.notEqual(stale.json.rev, before.rev);
  const after = await item();
  assert.equal(after.sha256, before.sha256);
  assert.equal(after.rev, stale.json.rev, "the route's live answer is what the list now shows");
  assert.equal((await call(s.ctx, "GET", url(after.rev))).status, 200);
  const asset = await call(s.ctx, "GET", `gallery/asset/${HERO}`);
  assert.equal(asset.json.current.rev, after.rev);
  for (const q of ["s=0", "s=abc", "s=16", `s=99999&r=${after.rev}`, "r=xyz&s=16"]) {
    const bad = await call(s.ctx, "GET", `gallery/preview/${HERO}/${before.sha256}?${q}`);
    assert.equal(bad.status, 400, q);
  }
});

test("file/<artId>: ETag of the registered sha, no-cache, 304 on match", async () => {
  const bytes = png(3, 4, 4);
  const { repoRoot, ctx } = makeRepo("gal-etag-", { "Game/art/hero.png": bytes });
  const { artId } = recordArt(repoRoot, {
    files: [join(repoRoot, "Game/art/hero.png")],
    origin: "generated",
  });
  const r = await call(ctx, "GET", `gallery/file/${artId}`);
  assert.equal(r.headers.ETag, `"${sha(bytes)}"`);
  assert.equal(r.headers["Cache-Control"], "private, no-cache");
  const nm = await call(ctx, "GET", `gallery/file/${artId}`, { "if-none-match": r.headers.ETag });
  assert.equal(nm.status, 304);
  const other = await call(ctx, "GET", `gallery/file/${artId}`, { "if-none-match": '"x"' });
  assert.equal(other.status, 200);
  const item = await call(ctx, "GET", `gallery/item/${artId}`);
  assert.equal(item.json.pathId, pid("Game/art/hero.png"));
  assert.equal(item.json.pending, null);
});

test("a non-git project answers as today plus the new fields", async () => {
  const bytes = png(6, 32, 32);
  const { repoRoot, ctx } = makeRepo("gal-nogit-", { "Game/art/hero.png": bytes });
  recordArt(repoRoot, { files: [join(repoRoot, "Game/art/hero.png")], origin: "generated" });
  const P = pid("Game/art/hero.png");
  const list = await call(ctx, "GET", "gallery?versions=1");
  const [it] = list.json.items;
  assert.deepEqual(
    [it.pathId, it.sha256, it.versionCount, "pending" in it],
    [P, sha(bytes), 1, false],
  );
  assert.match(it.rev, /^[0-9a-f]{64}$/);
  const facets = await call(ctx, "GET", "gallery/facets");
  assert.deepEqual([facets.json.index.available, facets.json.facets.inProgress], [false, 0]);
  const asset = await call(ctx, "GET", `gallery/asset/${P}`);
  assert.equal(asset.status, 200);
  assert.deepEqual(
    asset.json.versions.map((v) => [v.kind, v.label, v.copies, v.rev]),
    [["current", "Main project", 1, it.rev]],
  );
  const ver = await call(ctx, "GET", `gallery/version/${P}/${sha(bytes)}`);
  assert.ok(Buffer.from(ver.body).equals(bytes));
  const prev = await call(ctx, "GET", `gallery/preview/${P}/${sha(bytes)}?s=8&r=${it.rev}`);
  assert.equal(prev.status, 200);
  const targets = await call(ctx, "GET", "gallery/targets");
  assert.deepEqual(
    targets.json.targets.map((t) => [t.checkoutId, t.label, t.primary]),
    [["w-main", "Main project", true]],
  );
  for (const r of [list, asset, targets]) assertNoAbsPath(r, repoRoot);
});

// G7: a branch-only version (no file on disk) previews from `git cat-file`, once per git object;
// the bytes are cached by their content sha256, so a second request runs no git at all.
test("branch-only preview: git cat-file once, then the content-keyed cache", async () => {
  const { routeBranchPreview } = await import("./art-gallery-version-routes.mjs");
  const { res } = await import("./lib/sprite-studio-api-testkit.mjs");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const home = makeTempDir("w5g-branch-");
  const bytes = png(3, 300, 200);
  const gitId = "d".repeat(40);
  const rel = "art/branch.png";
  const key = pathKey(rel);
  const pathId = pathIdOf(key);
  const v = {
    home,
    index: {
      assets: { [key]: { path: rel, versions: [{ branchOnly: true, gitId, sha256: null }] } },
    },
    byPathId: new Map([[pathId, { key, rel }]]),
  };
  const calls = [];
  const runGit = (args, opts) => {
    calls.push({ args, cwd: opts?.cwd });
    return bytes;
  };
  const get = (id, s = 64) => {
    const r = res();
    const url = new URL(`http://x/?s=${s}`);
    routeBranchPreview({ headers: {} }, r, "GET", v, null, pathId, id, url, { runGit });
    return r;
  };
  const first = get(gitId);
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers["Content-Type"], "image/png");
  const img = decodePng(first.body);
  assert.equal(Math.max(img.width, img.height), 64);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["cat-file", "blob", gitId]);
  assert.equal(calls[0].cwd, home);
  const again = get(gitId, 32);
  assert.equal(again.statusCode, 200);
  assert.equal(calls.length, 1, "the second request reads the content-keyed cache, never git");
  assert.equal(get("c".repeat(40)).statusCode, 404, "a git id the asset does not list");
  assert.equal(get("not-a-sha").statusCode, 404);
  assert.equal(calls.length, 1);
  assert.equal(String(again.body).includes(home), false);
});
