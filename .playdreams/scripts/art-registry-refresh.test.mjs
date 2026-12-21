// The read-time refresh (Option 1 of the art-scan plan): budgeted, resumable, never lost, scoped.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { queryGallery } from "./art-gallery-query.mjs";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { isMediaPath, locationContext } from "./art-registry-media.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { CACHE_VERSION } from "./art-registry-scan-cache.mjs";
import { main as artStudio } from "./art-studio.mjs";
import { call, makeRepo } from "./lib/art-gallery-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ART_RECORD_ACTIONS } from "./playdreams-mcp/actions-art-records.mjs";
import { encodePng } from "./png-codec.mjs";
import { renderFilters } from "./sprite-studio-assets/gallery-view.js";

const png = (n) => encodePng({ width: 1, height: 1, data: Buffer.from([n & 255, n >> 8, 7, 255]) });
function put(root, rel, buf) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
}
function repo(files = {}) {
  const root = makeTempDir("art-refresh-");
  put(root, ".playdreams/config.json", Buffer.from('{"gameDir":"Game","gameDirMode":"subdir"}'));
  for (const [rel, buf] of Object.entries(files)) put(root, rel, buf);
  return root;
}
const live = (root) =>
  [...loadIndex(root).records.values()]
    .filter((r) => !r.supersededBy)
    .map((r) => r.file.path)
    .sort();
const tick = () => {
  let t = 0;
  return () => t++;
};
/** Refresh until complete with a clock that runs out after a few steps. → number of calls. */
function untilComplete(root, opts = {}, cap = 2000) {
  for (let n = 1; n <= cap; n++)
    if (refreshArt(root, { budgetMs: 60, now: tick(), ...opts }).complete) return n;
  throw new Error("never completed");
}

test("1,000+ files in nested dirs register across many small calls; no directory is lost", () => {
  const files = {};
  for (let d = 0; d < 21; d++)
    for (let f = 0; f < 50; f++) files[`Game/art/d${d}/sub${d % 3}/f${f}.png`] = png(d * 50 + f);
  const root = repo(files);
  const calls = untilComplete(root);
  assert.ok(calls > 5, `resumed across calls (${calls})`);
  assert.deepEqual(live(root), Object.keys(files).sort());
  // A later file deep in an unchanged tree is found the same way.
  put(root, "Game/art/d7/sub1/late.png", png(9999));
  untilComplete(root);
  assert.ok(live(root).includes("Game/art/d7/sub1/late.png"));
});

test("harness runtime dirs are never registered; the studio store is", () => {
  const root = repo({
    "art/keep.png": png(1),
    ".playdreams/var/figma-review/a.png": png(2),
    ".playdreams/var/tmp/studio-chrome/icon.png": png(3),
    ".playdreams/var/companion/b.png": png(4),
    ".playdreams/var/cache/c.png": png(5),
    ".playdreams/var/brand-new-dir/d.png": png(6),
    ".playdreams/var/jen/inspiration/e.png": png(7),
    ".playdreams/var/jen/sprite-studio/images/s.png": png(8),
  });
  assert.equal(refreshArt(root, { budgetMs: Infinity }).complete, true);
  assert.deepEqual(live(root), [".playdreams/var/jen/sprite-studio/images/s.png", "art/keep.png"]);
});

test("a pre-v2 (poisoned) cache forces ONE full traversal, then unchanged dirs are not listed", () => {
  const root = repo({ "art/old.png": png(1), "art/lost/x.png": png(2) });
  const st = (rel) => nodeFs.statSync(join(root, rel)).mtimeMs;
  // The old shape: every dir "seen" at its current mtime, the lost child never registered.
  put(
    root,
    ".playdreams/var/art/registry/scan-cache.json",
    Buffer.from(
      JSON.stringify({
        dirs: { ".": st("."), art: st("art"), "art/lost": st("art/lost") },
        checkouts: [],
        files: {},
        verifyCursor: 0,
      }),
    ),
  );
  assert.equal(refreshArt(root, { budgetMs: Infinity }).complete, true);
  assert.deepEqual(live(root), ["art/lost/x.png", "art/old.png"]);
  const raw = JSON.parse(readFileSync(registryPaths(root).scanCache, "utf8"));
  assert.equal(raw.version, CACHE_VERSION);
  let readdir = 0;
  const fsLike = {
    ...nodeFs,
    readdirSync: (...a) => {
      readdir++;
      return nodeFs.readdirSync(...a);
    },
  };
  assert.equal(refreshArt(root, { budgetMs: Infinity, fsLike }).complete, true);
  assert.equal(readdir, 0, "the rescan ran once");
});

test("a file whose first read fails is retried; the refresh is incomplete until it lands", () => {
  const root = repo({ "art/a.png": png(1), "art/b.png": png(2) });
  let fail = true;
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      if (fail && String(p).replaceAll("\\", "/").endsWith("art/b.png"))
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return nodeFs.readFileSync(p, ...a);
    },
  };
  assert.equal(refreshArt(root, { budgetMs: Infinity, fsLike }).complete, false);
  assert.deepEqual(live(root), ["art/a.png"]);
  fail = false;
  assert.equal(refreshArt(root, { budgetMs: Infinity, fsLike }).complete, true);
  assert.deepEqual(live(root), ["art/a.png", "art/b.png"]);
});

test("new files are registered with ONE append; a busy cache rename retries, then keeps the old one", () => {
  const files = {};
  for (let i = 0; i < 30; i++) files[`art/f${i}.png`] = png(i);
  const root = repo(files);
  let appends = 0;
  let renames = 0;
  const fsLike = {
    ...nodeFs,
    appendFileSync: (...a) => {
      appends++;
      return nodeFs.appendFileSync(...a);
    },
    renameSync: (...a) => {
      if (++renames <= 2) throw Object.assign(new Error("locked"), { code: "EPERM" });
      return nodeFs.renameSync(...a);
    },
  };
  assert.equal(refreshArt(root, { budgetMs: Infinity, fsLike }).added.length, 30);
  assert.equal(appends, 1);
  assert.equal(
    JSON.parse(readFileSync(registryPaths(root).scanCache, "utf8")).version,
    CACHE_VERSION,
  );
  put(root, "art/new.png", png(99));
  const stuck = {
    ...nodeFs,
    renameSync: () => {
      throw Object.assign(new Error("locked"), { code: "EPERM" });
    },
  };
  const r = refreshArt(root, { budgetMs: Infinity, fsLike: stuck });
  assert.equal(r.error, undefined, "a busy cache is never an error");
  assert.deepEqual(
    r.added.map((a) => a.file.path),
    ["art/new.png"],
  );
  assert.deepEqual(refreshArt(root, { budgetMs: Infinity }).added, [], "nothing registered twice");
});

test("refresh never throws: an unwritable registry is incomplete with an error code", () => {
  const root = repo({ "art/a.png": png(1), ".playdreams/var/art/registry": Buffer.from("x") });
  const r = refreshArt(root);
  assert.equal(r.complete, false);
  assert.match(r.error, /^E[A-Z]+$/);
});

test("readers surface the flag: MCP art_list carries scan, the CLI says incomplete on stderr", async () => {
  const files = {};
  for (let i = 0; i < 400; i++) files[`art/d${i % 20}/f${i}.png`] = png(i);
  const root = repo(files);
  const artList = ART_RECORD_ACTIONS.find((a) => a.name === "art_list");
  const out = await artList.handler({}, { studio: { repoRoot: root } });
  assert.equal(typeof out.scan.complete, "boolean");
  let err = "";
  for (let n = 0; n < 200; n++) {
    err = "";
    artStudio(["list"], { cwd: root, stdout: () => {}, stderr: (s) => (err += s) });
    if (!err) break;
  }
  assert.equal(err, "", "repeated reads finish the refresh");
  assert.equal(live(root).length, 400);
  const again = await artList.handler({}, { studio: { repoRoot: root } });
  assert.equal(again.total, 400);
});

test("Gallery: facets run the refresh and say whether it finished; unknown origin is a filter", async () => {
  const { repoRoot, ctx } = makeRepo("art-refresh-gal-", { "art/found.png": png(3) });
  const f = await call(ctx, "GET", "gallery/facets");
  assert.equal(f.status, 200);
  assert.equal(f.json.scan.complete, true);
  assert.equal(f.json.facets.origin.unknown, 1, "found by the refresh, origin unknown");
  const recs = loadIndex(repoRoot).records;
  const hit = queryGallery(recs, locationContext(repoRoot), { origin: "unknown" });
  assert.deepEqual(
    hit.items.map((i) => i.path),
    ["art/found.png"],
  );
  assert.match(
    renderFilters(f.json.facets, {}),
    /<option value="unknown">unknown \(observed\) \(1\)/,
  );
  assert.ok(isMediaPath("art/found.png"));
});
