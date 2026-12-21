// Starred art (art-stars.mjs, art-gallery-star-route.mjs): persistence in the home's stars file, the
// Starred category and its count, the overlay rule, the supersede chain and the route.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { galleryFacets, queryGallery } from "./art-gallery-query.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { readStars, STARS_REL, setStar, starContext } from "./art-stars.mjs";
import { call, makeRepo, png } from "./lib/art-gallery-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const rec = (artId, path, extra = {}) => ({
  artId,
  file: { path, sha256: "0".repeat(64), kind: "image" },
  origin: "generated",
  createdAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});
const recordsOf = (...list) => new Map(list.map((r) => [r.artId, r]));
const ctxFor = (home, records) => ({
  gameDir: ".",
  gameDirMode: "root",
  stars: starContext(home, records),
  categories: { of: () => ({ inGame: true, marketing: false, inProgress: false }) },
});

test("a star persists in .playdreams/var/art/stars.json and survives a fresh read", () => {
  const home = makeTempDir("stars-persist-");
  const records = recordsOf(rec("a-1", "art/a.png"), rec("a-2", "art/b.png"));
  const out = setStar(home, "a-1", true, { records, now: () => new Date("2026-12-09T10:00:00Z") });
  assert.deepEqual(out, { artId: "a-1", starred: true, rev: 1, count: 1 });
  const file = JSON.parse(readFileSync(join(home, STARS_REL), "utf8"));
  assert.deepEqual(file, { v: 1, rev: 1, stars: { "a-1": "2026-12-09T10:00:00.000Z" } });
  assert.equal(readStars(home).stars.has("a-1"), true);
  assert.equal(setStar(home, "a-2", true, { records }).count, 2);
  const off = setStar(home, "a-1", false, { records });
  assert.deepEqual({ rev: off.rev, count: off.count }, { rev: 3, count: 1 });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, STARS_REL), "utf8")).stars), [
    "a-2",
  ]);
});

test("bad ids are refused and an unknown record is NOT_FOUND; nothing is written", () => {
  const home = makeTempDir("stars-bad-");
  const records = recordsOf(rec("a-1", "art/a.png"));
  assert.throws(() => setStar(home, "../x", true, { records }), { code: "BAD_ARGS" });
  assert.throws(() => setStar(home, "a-1", "yes", { records }), { code: "BAD_ARGS" });
  assert.throws(() => setStar(home, "a-9", true, { records }), { code: "NOT_FOUND" });
  assert.equal(existsSync(join(home, STARS_REL)), false);
});

test("a star follows the image through a rescan; unstarring clears the chain", () => {
  const home = makeTempDir("stars-chain-");
  const old = rec("a-old", "art/a.png", { supersededBy: "a-new" });
  const now = rec("a-new", "art/a.png", { supersedes: "a-old" });
  const records = recordsOf(old, now);
  setStar(home, "a-old", true, { records });
  assert.equal(starContext(home, records).has(now), true, "the newer record inherits the star");
  setStar(home, "a-new", true, { records }); // already starred through the chain: no second entry
  assert.equal(readStars(home).stars.size, 1);
  setStar(home, "a-new", false, { records });
  assert.equal(starContext(home, records).has(now), false);
  assert.equal(readStars(home).stars.size, 0);
});

test("Starred lists only starred art, keeps its other categories, counts, and drops the trash", () => {
  const home = makeTempDir("stars-query-");
  const a = rec("a-1", "art/a.png");
  const b = rec("a-2", "art/b.png");
  const c = rec("a-3", "art/c.png");
  let records = recordsOf(a, b, c);
  setStar(home, "a-1", true, { records });
  setStar(home, "a-3", true, { records });
  const starred = queryGallery(records, ctxFor(home, records), { category: "starred" });
  assert.deepEqual(starred.items.map((i) => i.artId).sort(), ["a-1", "a-3"]);
  assert.ok(starred.items.every((i) => i.starred === true));
  const game = queryGallery(records, ctxFor(home, records), { category: "game" });
  assert.equal(game.total, 3, "starred art stays in its other groups");
  assert.equal(game.items.find((i) => i.artId === "a-2").starred, undefined);
  assert.equal(galleryFacets(records, ctxFor(home, records), {}).category.starred, 2);
  // Trashed: out of the list and the count; restored (same artId): back, still starred.
  records = recordsOf(a, b, { ...c, deleted: true });
  assert.equal(queryGallery(records, ctxFor(home, records), { category: "starred" }).total, 1);
  assert.equal(galleryFacets(records, ctxFor(home, records), {}).category.starred, 1);
  records = recordsOf(a, b, c);
  assert.equal(queryGallery(records, ctxFor(home, records), { category: "starred" }).total, 2);
});

test("POST gallery/star needs no page key; the list, facets and item follow it", async () => {
  const { repoRoot, ctx } = makeRepo("stars-route-", { "art/a.png": png(3), "art/b.png": png(4) });
  for (let i = 0; i < 50 && !scanArt(repoRoot, {}).complete; i++);
  const all = (await call(ctx, "GET", "gallery?limit=200")).json.items;
  const id = all.find((x) => x.path === "art/a.png").artId;
  const json = { "content-type": "application/json" };
  const r = await call(ctx, "POST", "gallery/star", json, { artId: id, starred: true });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(
    { ok: r.json.ok, starred: r.json.starred, count: r.json.count },
    { ok: true, starred: true, count: 1 },
  );
  const list = (await call(ctx, "GET", "gallery?category=starred&versions=1")).json.items;
  assert.deepEqual(
    list.map((x) => x.path),
    ["art/a.png"],
  );
  const facets = (await call(ctx, "GET", "gallery/facets?versions=1")).json;
  assert.equal(facets.facets.category.starred, 1);
  assert.equal(facets.starsRev, r.json.rev);
  assert.equal((await call(ctx, "GET", `gallery/item/${id}`)).json.starred, true);
  const missing = await call(ctx, "POST", "gallery/star", json, { artId: "a-nope", starred: true });
  assert.equal(missing.status, 404);
  const bad = await call(ctx, "POST", "gallery/star", json, { artId: id });
  assert.equal(bad.status, 400);
  assert.ok(existsSync(join(repoRoot, STARS_REL)), "inside the project, never home or temp");
});
