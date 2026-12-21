// Gallery API: listing, facets, item detail, media by id with byte verification, ref blobs, rescan.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendEvent, registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { assertNoAbsPath, call, makeRepo, png, put } from "./lib/art-gallery-testkit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const record = (repoRoot, rels, extra = {}) =>
  recordArt(repoRoot, {
    files: rels.map((r) => join(repoRoot, r)),
    origin: "generated",
    actor: { type: "agent", name: "jen" },
    generator: { tool: "jen-generate", provider: "openai", model: "gpt-image-2" },
    prompt: { user: "a tiny dragon", sent: "a tiny dragon, pixel art" },
    ...extra,
  }).artId;

test("list, facets and item routes answer with GalleryItems and no absolute path", async () => {
  const { repoRoot, ctx } = makeRepo("gal-list-", {
    "Game/art/a.png": png(1),
    "concepts/b.png": png(2),
  });
  const a = record(repoRoot, ["Game/art/a.png"]);
  record(repoRoot, ["concepts/b.png"]);
  const list = await call(ctx, "GET", "gallery?limit=10&inBuild=true");
  assert.equal(list.status, 200);
  assert.equal(list.json.ok, true);
  assert.equal(list.json.total, 1);
  assert.equal(list.json.items[0].artId, a);
  assert.equal(list.json.items[0].location, "build");
  assert.equal(JSON.stringify(list.json).includes("tiny dragon"), false);
  const all = await call(ctx, "GET", "gallery");
  assert.equal(all.json.total, 2);
  const facets = await call(ctx, "GET", "gallery/facets");
  assert.equal(facets.status, 200);
  assert.deepEqual(facets.json.facets.location, { build: 1, wip: 1 });
  const item = await call(ctx, "GET", `gallery/item/${a}`);
  assert.equal(item.status, 200);
  assert.equal(item.json.record.artId, a);
  assert.equal(item.json.location, "build");
  assert.equal(item.json.inBuild, true);
  assert.equal(item.json.missing, false);
  assert.equal(item.json.changed, false);
  for (const r of [list, all, facets, item]) assertNoAbsPath(r, repoRoot);
  assert.equal((await call(ctx, "GET", "gallery/item/a-nope-000000")).status, 404);
});

test("item/<artId> lists its children: the records whose parents include it", async () => {
  const { repoRoot, ctx } = makeRepo("gal-kids-", {
    "Game/art/clip.png": png(1),
    "Game/art/sheet-a.png": png(2),
    "Game/art/sheet-b.png": png(3),
  });
  const parent = record(repoRoot, ["Game/art/clip.png"]);
  const a = record(repoRoot, ["Game/art/sheet-a.png"], { origin: "derived", parents: [parent] });
  const b = record(repoRoot, ["Game/art/sheet-b.png"], { origin: "derived", parents: [parent] });
  const item = await call(ctx, "GET", `gallery/item/${parent}`);
  assert.deepEqual(
    item.json.children.sort((x, y) => x.path.localeCompare(y.path)),
    [
      { artId: a, path: "Game/art/sheet-a.png" },
      { artId: b, path: "Game/art/sheet-b.png" },
    ],
  );
  assert.deepEqual((await call(ctx, "GET", `gallery/item/${a}`)).json.children, []);
  assertNoAbsPath(item, repoRoot);
});

test("file/<artId> serves the registered bytes with the right Content-Type; unknown id is 404", async () => {
  const bytes = png(3, 4, 4);
  const { repoRoot, ctx } = makeRepo("gal-file-", { "Game/art/hero.png": bytes });
  const id = record(repoRoot, ["Game/art/hero.png"]);
  const r = await call(ctx, "GET", `gallery/file/${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "image/png");
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  assert.ok(Buffer.from(r.body).equals(bytes));
  const head = await call(ctx, "HEAD", `gallery/file/${id}`);
  assert.equal(head.status, 200);
  assert.equal(head.body, undefined);
  const unknown = await call(ctx, "GET", "gallery/file/a-zzz-000000");
  assert.equal(unknown.status, 404);
  assertNoAbsPath(unknown, repoRoot);
});

test("an in-place overwrite: 409 before the rescan, 409 with supersededBy after, new id serves", async () => {
  const { repoRoot, ctx } = makeRepo("gal-overwrite-", { "Game/art/hero.png": png(3) });
  const oldId = record(repoRoot, ["Game/art/hero.png"]);
  scanArt(repoRoot, { full: true }); // the cache now holds the original size/mtime/sha
  const next = png(9, 6, 6);
  writeFileSync(join(repoRoot, "Game/art/hero.png"), next);

  const before = await call(ctx, "GET", `gallery/file/${oldId}`);
  assert.equal(before.status, 409);
  assert.deepEqual(
    { ok: before.json.ok, changed: before.json.changed, supersededBy: before.json.supersededBy },
    { ok: false, changed: true, supersededBy: null },
  );

  const rescan = await call(ctx, "POST", "gallery/rescan", {}, {});
  assert.equal(rescan.status, 200);
  assert.equal(rescan.json.ok, true);
  assert.equal(rescan.json.superseded.length, 1);
  const newId = rescan.json.superseded[0].newArtId;
  assert.ok(rescan.json.added.includes(newId));
  assertNoAbsPath(rescan, repoRoot);

  const after = await call(ctx, "GET", `gallery/file/${oldId}`);
  assert.equal(after.status, 409);
  assert.equal(after.json.changed, true);
  assert.equal(after.json.supersededBy, newId);
  assert.equal(after.headers["Content-Type"].startsWith("application/json"), true);
  assert.equal(after.body.includes("PNG"), false);

  const fresh = await call(ctx, "GET", `gallery/file/${newId}`);
  assert.equal(fresh.status, 200);
  assert.ok(Buffer.from(fresh.body).equals(next));
  const list = await call(ctx, "GET", "gallery?versions=all");
  assert.equal(list.json.items.find((i) => i.artId === oldId).supersededBy, newId);
});

test("a set verifies every member: first member served, any changed member is 409", async () => {
  const one = png(1);
  const { repoRoot, ctx } = makeRepo("gal-set-", {
    "Game/frames/f1.png": one,
    "Game/frames/f2.png": png(2),
  });
  const id = record(repoRoot, ["Game/frames/f1.png", "Game/frames/f2.png"], { kind: "set" });
  const ok = await call(ctx, "GET", `gallery/file/${id}`);
  assert.equal(ok.status, 200);
  assert.ok(Buffer.from(ok.body).equals(one));
  writeFileSync(join(repoRoot, "Game/frames/f2.png"), png(5, 3, 3));
  const bad = await call(ctx, "GET", `gallery/file/${id}`);
  assert.equal(bad.status, 409);
  assert.equal(bad.json.changed, true);
});

test("svg is served with the CSP sandbox and nosniff", async () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  const { repoRoot, ctx } = makeRepo("gal-svg-", { "Game/ui/icon.svg": svg });
  const id = record(repoRoot, ["Game/ui/icon.svg"]);
  const r = await call(ctx, "GET", `gallery/file/${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "image/svg+xml");
  assert.equal(
    r.headers["Content-Security-Policy"],
    "default-src 'none'; style-src 'unsafe-inline'",
  );
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
});

test("ref/<sha256> serves only a registered ref, from refs/ or blobs/", async () => {
  const refBytes = png(4, 3, 3);
  const { repoRoot, ctx } = makeRepo("gal-ref-", { "Game/art/a.png": png(1) });
  const id = record(repoRoot, ["Game/art/a.png"], {
    refs: [{ role: "style", bytes: refBytes, mimeType: "image/png" }],
  });
  assert.ok(id);
  const got = await call(ctx, "GET", `gallery/ref/${sha(refBytes)}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers["Content-Type"], "image/png");
  assert.ok(Buffer.from(got.body).equals(refBytes));
  // The record's own file sha is not a blob: refused.
  assert.equal((await call(ctx, "GET", `gallery/ref/${sha(png(1))}`)).status, 404);
  assert.equal((await call(ctx, "GET", "gallery/ref/not-a-sha")).status, 404);
  // A tampered blob no longer matches its name: the committed refs/ copy is served instead.
  put(join(registryPaths(repoRoot).dir), `blobs/${sha(refBytes)}.png`, png(8));
  assert.equal((await call(ctx, "GET", `gallery/ref/${sha(refBytes)}`)).status, 200);
  // Both copies tampered: refused.
  put(repoRoot, `.playdreams/var/art/refs/${sha(refBytes)}.png`, png(8));
  assert.notEqual((await call(ctx, "GET", `gallery/ref/${sha(refBytes)}`)).status, 200);
});

test("a non-media extension forced into an index record is 404", async () => {
  const txt = Buffer.from("not media");
  const { repoRoot, ctx } = makeRepo("gal-ext-", { "Game/notes.txt": txt });
  const ev = appendEvent(repoRoot, {
    type: "observed",
    file: { path: "Game/notes.txt", sha256: sha(txt), kind: "image", mediaType: "image/png" },
  });
  const r = await call(ctx, "GET", `gallery/file/${ev.artId}`);
  assert.equal(r.status, 404);
  assert.equal(String(r.body).includes("not media"), false);
});

test("facets: registryRev moves when a canonical file is replaced in place; index block", async () => {
  const { repoRoot, ctx } = makeRepo("gal-rev-", { "Game/art/a.png": png(1) });
  record(repoRoot, ["Game/art/a.png"]);
  const f1 = await call(ctx, "GET", "gallery/facets");
  assert.deepEqual(f1.json.index, { available: false, complete: true, rev: 0, unclassified: 0 });
  assert.equal(f1.json.facets.inProgress, 0);
  put(repoRoot, "Game/art/a.png", png(3));
  utimesSync(join(repoRoot, "Game/art/a.png"), 4000, 4000);
  const f2 = await call(ctx, "GET", "gallery/facets");
  assert.deepEqual(f2.json.facets.location, f1.json.facets.location, "the counts are unchanged");
  assert.ok(f2.json.registryRev > f1.json.registryRev);
});

test("category=agent lists only untracked unsourced art; facets count it apart from All", async () => {
  const { repoRoot, ctx } = makeRepo("gal-agent-", {
    "Game/art/a.png": png(1),
    "Game/art/shot.png": png(2),
  });
  const g = (...args) => execFileSync("git", ["-C", repoRoot, ...args], { windowsHide: true });
  g("init", "-q");
  g("-c", "user.email=t@t", "-c", "user.name=t", "add", "Game/art/a.png");
  g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  scanArt(repoRoot, { full: true }); // both observed: origin unknown, no source
  const agent = await call(ctx, "GET", "gallery?category=agent");
  assert.equal(agent.status, 200);
  assert.deepEqual(
    agent.json.items.map((i) => i.path),
    ["Game/art/shot.png"],
  );
  const all = await call(ctx, "GET", "gallery");
  assert.deepEqual(
    all.json.items.map((i) => i.path),
    ["Game/art/a.png"],
  );
  const f = await call(ctx, "GET", "gallery/facets");
  assert.equal(f.json.facets.category.agent, 1);
  assert.equal(f.json.facets.category.all, 1);
});
