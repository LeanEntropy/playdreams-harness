// Gallery API, versions (plan 2026-11-18 Task 8): `versions=1` list decoration, worktree-only items,
// the In progress filter, one item per path, the asset and targets routes, and launch independence.
// A fake repository with real worktree metadata (lib/art-index-testkit.mjs) answers git.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { assertNoAbsPath, call, gitScene, png } from "./lib/art-gallery-testkit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const pid = (rel) => pathIdOf(pathKey(rel));
const OLD_KEYS = [
  "artId",
  "path",
  "kind",
  "mediaType",
  "w",
  "h",
  "location",
  "inBuild",
  "origin",
  "actor",
  "model",
  "createdAt",
  "label",
  "costUsd",
  "missing",
  "changed",
  "supersededBy",
];

/** Primary: hero + tree. w1 modifies hero and adds a worktree-only file; w2 holds hero as primary. */
function twoVersions() {
  const hero = png(1, 4, 4);
  const hero2 = png(9, 4, 4);
  const extra = png(5, 3, 3);
  return gitScene(
    "gal-ver-",
    { "art/hero.png": hero, "Game/tree.png": png(2, 4, 4) },
    { w1: { "art/hero.png": hero2, "art/new.png": extra }, w2: {} },
  ).then((s) => ({ ...s, hero, hero2, extra }));
}

test("without versions=1 the list is today's: old keys only, no worktree-only items", async () => {
  const s = await twoVersions();
  const ctx = s.ctxFor(s.home);
  const plain = await call(ctx, "GET", "gallery");
  assert.equal(plain.json.total, 2);
  // starred / noSource are overlay flags, present only when they apply (art-stars, art-source)
  const overlay = new Set(["starred", "noSource"]);
  for (const it of plain.json.items)
    assert.deepEqual(
      Object.keys(it).filter((k) => !overlay.has(k)),
      OLD_KEYS,
    );
  const ignored = await call(ctx, "GET", "gallery?inProgress=1");
  assert.equal(ignored.body, plain.body, "inProgress needs versions=1");
});

test("one asset with two versions is one item (versionCount 2); worktree-only is an item", async () => {
  const s = await twoVersions();
  const ctx = s.ctxFor(s.home);
  const r = await call(ctx, "GET", "gallery?versions=1&sort=path");
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.json.items.map((i) => i.path),
    ["Game/tree.png", "art/hero.png", "art/new.png"],
  );
  const [tree, hero, extra] = r.json.items;
  assert.equal(hero.pathId, pid("art/hero.png"));
  assert.equal(hero.sha256, sha(s.hero), "the default is the primary tree's bytes");
  assert.match(hero.rev, /^[0-9a-f]{64}$/);
  assert.equal(hero.versionCount, 2);
  assert.deepEqual(hero.pending, { versions: 1, kinds: ["modified"] });
  assert.equal(tree.versionCount, 1);
  assert.equal("pending" in tree, false);
  assert.equal(extra.artId, null);
  assert.equal(extra.origin, "unknown");
  assert.equal(extra.sha256, sha(s.extra));
  assert.equal(extra.versionCount, 1);
  assert.equal(extra.missing, false);
  assert.match(extra.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  const wip = await call(ctx, "GET", "gallery?versions=1&inProgress=1&sort=path");
  assert.deepEqual(
    wip.json.items.map((i) => i.path),
    ["art/hero.png", "art/new.png"],
  );
  assertNoAbsPath(r, s.repo.base);
});

test("a worktree-only item obeys filters and paging", async () => {
  const s = await twoVersions();
  const ctx = s.ctxFor(s.home);
  const q = async (p) => (await call(ctx, "GET", `gallery?versions=1&${p}`)).json;
  // Legacy location=wip opens All (plan 2026-11-20 §11); location=build is In Game.
  assert.deepEqual(
    (await q("location=wip&sort=path")).items.map((i) => i.path),
    ["Game/tree.png", "art/hero.png", "art/new.png"],
  );
  assert.equal((await q("location=build")).items.length, 1);
  assert.equal((await q("origin=unknown&text=new")).items[0].path, "art/new.png");
  assert.equal((await q("origin=generated")).items.length, 0);
  const page = await q("sort=path&limit=1&offset=2");
  assert.equal(page.total, 3);
  assert.deepEqual(
    page.items.map((i) => i.path),
    ["art/new.png"],
  );
});

test("5 checkouts x 100 identical assets -> 100 items, one version each", async () => {
  const files = {};
  for (let i = 0; i < 100; i++) files[`art/a${String(i).padStart(3, "0")}.png`] = png(i, 2, 2);
  const s = await gitScene("gal-100-", files, { w1: {}, w2: {}, w3: {}, w4: {} });
  const r = await call(s.ctxFor(s.roots.w3), "GET", "gallery?versions=1&limit=200");
  assert.equal(r.json.total, 100);
  assert.equal(new Set(r.json.items.map((i) => i.pathId)).size, 100);
  assert.ok(r.json.items.every((i) => i.versionCount === 1 && !i.pending));
});

test("asset route: default first, labels from real sources, raw names only in detail", async () => {
  const s = await twoVersions();
  const r = await call(s.ctxFor(s.home), "GET", `gallery/asset/${pid("art/hero.png")}`);
  assert.equal(r.status, 200);
  const a = r.json;
  assert.equal(a.path, "art/hero.png");
  assert.equal(a.location, "wip");
  assert.equal(a.default, sha(s.hero));
  assert.equal(a.current.sha256, sha(s.hero));
  assert.match(a.current.artId, /^a-/);
  assert.deepEqual(
    a.versions.map((v) => [v.sha256, v.kind, v.pending, v.copies, v.label, v.labelSource]),
    [
      [sha(s.hero), "current", false, 2, "Main project", null],
      [sha(s.hero2), "modified", true, 1, "Hero run animation", "commit"],
    ],
  );
  const [cur, work] = a.versions;
  assert.equal(cur.rev, a.current.rev);
  assert.deepEqual([cur.w, cur.h, cur.bytes], [4, 4, s.hero.length]);
  assert.equal(cur.record.artId, a.current.artId);
  assert.equal(work.committed, false);
  assert.equal(work.record, null);
  assert.deepEqual(work.detail, [{ branch: "w1", folder: "w1", head: s.c1 }]);
  assert.deepEqual(a.deletedIn, []);
  assert.equal(a.moved, null);
  for (const v of a.versions) delete v.detail;
  const text = JSON.stringify(a);
  assert.equal(text.includes('"w1"') || text.includes('"w2"'), false, "names only in detail");
  assertNoAbsPath(r, s.repo.base);
  for (const bad of ["p-nope", `p-${"0".repeat(24)}`])
    assert.equal((await call(s.ctxFor(s.home), "GET", `gallery/asset/${bad}`)).status, 404);
});

test("targets route: one entry per checkout, primary labelled Main project", async () => {
  const s = await twoVersions();
  const r = await call(s.ctxFor(s.roots.w2), "GET", "gallery/targets");
  assert.equal(r.status, 200);
  const t = r.json.targets;
  assert.equal(t.length, 3);
  assert.deepEqual([t[0].checkoutId, t[0].label, t[0].primary], ["w-main", "Main project", true]);
  for (const x of t.slice(1)) {
    assert.match(x.checkoutId, /^w-[0-9a-f]{12}$/);
    assert.equal(x.label, "Hero run animation");
    assert.equal(typeof x.changedAgo, "number");
    assert.deepEqual(Object.keys(x.detail), ["branch", "folder", "head"]);
  }
  assertNoAbsPath(r, s.repo.base);
});

test("targets route: defaultEdit is studio.defaultEditDestination when it is main, else null", async () => {
  const s = await twoVersions();
  const ask = async () =>
    (await call(s.ctxFor(s.roots.w2), "GET", "gallery/targets")).json.defaultEdit;
  assert.equal(await ask(), null, "absent: the tab asks");
  const cfg = (studio) => JSON.stringify({ gameDir: "Game", gameDirMode: "subdir", studio });
  writeFileSync(join(s.home, ".playdreams/config.json"), cfg({ defaultEditDestination: "main" }));
  assert.equal(await ask(), "main", "read from the primary tree's config, whichever checkout asks");
  writeFileSync(
    join(s.home, ".playdreams/config.json"),
    cfg({ defaultEditDestination: s.roots.w1 }),
  );
  assert.equal(await ask(), null, "a worktree path is not accepted");
});

test("launch independence: gallery, facets and asset are byte-identical from any checkout", async () => {
  const s = await twoVersions();
  const routes = [
    "gallery?versions=1&sort=path",
    "gallery?versions=1&inProgress=1",
    "gallery",
    "gallery/facets",
    `gallery/asset/${pid("art/hero.png")}`,
    `gallery/asset/${pid("art/new.png")}`,
  ];
  // facets carries the read's own budgeted scan progress: a call that opens a new scan generation
  // can run out of its 300 ms on a loaded box. Take each checkout's answer once its scan is done.
  const settled = async (ctx, rest) => {
    let r;
    for (let i = 0; i < 20; i++) {
      r = await call(ctx, "GET", rest);
      if (rest !== "gallery/facets" || (r.json.scan.complete && r.json.index.complete)) break;
    }
    return r;
  };
  await settled(s.ctxFor(s.home), "gallery/facets");
  for (const rest of routes) {
    const bodies = [];
    for (const root of [s.home, s.roots.w1, s.roots.w2]) {
      const r = await settled(s.ctxFor(root), rest);
      assert.equal(r.status, 200, rest);
      bodies.push(r.body);
    }
    assert.equal(bodies[1], bodies[0], `${rest} from w1`);
    assert.equal(bodies[2], bodies[0], `${rest} from w2`);
  }
});
