import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadScan, publishScan, scanCachePath, scanCheckout } from "./art-checkout-scan.mjs";
import { isMediaPath } from "./art-registry-media.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const SUBDIR = { gameDir: "Game", gameDirMode: "subdir", devRepo: false };
const sha = (b) => createHash("sha256").update(b).digest("hex");

function put(root, rel, data = `x-${rel}`) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), data);
}
function tree(files = {}) {
  const root = makeTempDir("art-co-scan-");
  for (const [rel, data] of Object.entries(files)) put(root, rel, data);
  return root;
}
const rels = (r) => [...r.files.values()].map((f) => f.rel).sort();
const co = (root, id = "w-main") => ({ id, root });

function countingFs() {
  const counts = { hash: 0, readdir: 0 };
  const fsLike = {
    ...nodeFs,
    readdirSync: (...a) => {
      counts.readdir++;
      return nodeFs.readdirSync(...a);
    },
    readFileSync: (p, ...a) => {
      if (isMediaPath(String(p))) counts.hash++;
      return nodeFs.readFileSync(p, ...a);
    },
  };
  return { counts, fsLike };
}

test("canonical ctx: gameDir modes census every non-excluded location", () => {
  const files = {
    "Game/hero.png": "a",
    "prototypes/p1/a.png": "b",
    "art/marketing/icon.png": "c",
    "art/wip.webp": "d",
    "docs/d.svg": "e",
  };
  for (const gameDirMode of ["subdir", "repo-root", "prototypes-workspace", "unset"]) {
    const root = tree(files);
    const r = scanCheckout(root, co(root), { ctx: { gameDir: "Game", gameDirMode } });
    assert.equal(r.complete, true, gameDirMode);
    assert.deepEqual(rels(r), Object.keys(files).sort(), gameDirMode);
  }
});

test("canonical ctx: dev-repo scope keeps only docs/ (the caller's ctx, not the checkout's)", () => {
  const root = tree({ "docs/a.png": "a", "art/b.png": "b", "templates/c.png": "c" });
  const r = scanCheckout(root, co(root), { ctx: { ...SUBDIR, devRepo: true } });
  assert.deepEqual(rels(r), ["docs/a.png"]);
});

test("studio store, harness tree, excluded dirs and non-media are skipped", () => {
  const root = tree({
    ".playdreams/var/jen/sprite-studio/c/take.png": "s",
    ".playdreams/var/art/x.png": "h",
    "node_modules/m/a.png": "n",
    ".claude/worktrees/w/art/a.png": "c",
    "art/tests/t.png": "t",
    "art/notes.txt": "n",
    "art/keep.png": "k",
  });
  const r = scanCheckout(root, co(root), { ctx: SUBDIR });
  assert.deepEqual(rels(r), ["art/keep.png"]);
});

test("nested checkouts and links are skipped", (t) => {
  const root = tree({ "art/a.png": "a", "sub/.git": "gitdir: x", "sub/b.png": "b" });
  let linked = false;
  try {
    nodeFs.symlinkSync(join(root, "art"), join(root, "junc"), "junction");
    linked = true;
  } catch {}
  try {
    nodeFs.symlinkSync(join(root, "art", "a.png"), join(root, "art", "link.png"), "file");
  } catch {}
  const r = scanCheckout(root, co(root), { ctx: SUBDIR });
  assert.deepEqual(rels(r), ["art/a.png"]);
  if (!linked) t.diagnostic("junction not creatable here: dir link case not exercised");
  // A dir that becomes a checkout later drops what was censused under it.
  put(root, "art/deep/c.png", "c");
  assert.deepEqual(rels(scanCheckout(root, co(root), { ctx: SUBDIR })), [
    "art/a.png",
    "art/deep/c.png",
  ]);
  put(root, "art/deep/.git", "gitdir: y");
  assert.deepEqual(rels(scanCheckout(root, co(root), { ctx: SUBDIR })), ["art/a.png"]);
});

test("a file entry carries rel, size, mtimeMs and the sha256 of its bytes", () => {
  const root = tree({ "art/Hero.png": "hello" });
  const r = scanCheckout(root, co(root), { ctx: SUBDIR });
  const [f] = [...r.files.values()];
  const st = statSync(join(root, "art/Hero.png"));
  assert.deepEqual(f, { rel: "art/Hero.png", size: 5, mtimeMs: st.mtimeMs, sha256: sha("hello") });
  const key = process.platform === "win32" ? "art/hero.png" : "art/Hero.png";
  assert.ok(r.files.has(key));
});

test("an unchanged file is not re-read; an in-place overwrite is", () => {
  const root = tree({ "art/a.png": "a", "art/b/c.png": "c" });
  const { counts, fsLike } = countingFs();
  scanCheckout(root, co(root), { ctx: SUBDIR, fsLike });
  assert.equal(counts.hash, 2);
  counts.hash = 0;
  const warm = scanCheckout(root, co(root), { ctx: SUBDIR, fsLike });
  assert.equal(counts.hash, 0);
  assert.equal(warm.changed, false);
  assert.equal(warm.complete, true);
  writeFileSync(join(root, "art/a.png"), "a-longer");
  const hot = scanCheckout(root, co(root), { ctx: SUBDIR, fsLike });
  assert.equal(counts.hash, 1);
  assert.equal(hot.changed, true);
  assert.equal(hot.files.get("art/a.png").sha256, sha("a-longer"));
});

test("budget stop and resume: every call progresses, the census completes", () => {
  const files = {};
  for (let i = 0; i < 12; i++) files[`art/d${i % 3}/f${i}.png`] = `v${i}`;
  const root = tree(files);
  let t = 0;
  const now = () => t++;
  const calls = [];
  for (let n = 0; n < 100; n++) {
    const r = scanCheckout(root, co(root), { ctx: SUBDIR, now, deadline: t + 2 });
    calls.push(r);
    if (r.complete) break;
  }
  assert.ok(calls.length > 2, `expected several calls, got ${calls.length}`);
  assert.ok(calls.slice(0, -1).every((r) => !r.complete));
  assert.deepEqual(rels(calls.at(-1)), Object.keys(files).sort());
  assert.equal(loadScan(root, "w-main").complete, true);
});

test("a removed file or directory leaves the cache", () => {
  const root = tree({ "art/a.png": "a", "art/b.png": "b", "art/sub/c.png": "c" });
  scanCheckout(root, co(root), { ctx: SUBDIR });
  rmSync(join(root, "art/a.png"));
  rmSync(join(root, "art/sub"), { recursive: true });
  const r = scanCheckout(root, co(root), { ctx: SUBDIR });
  assert.equal(r.changed, true);
  assert.deepEqual(rels(r), ["art/b.png"]);
  const stored = JSON.parse(readFileSync(scanCachePath(root, "w-main"), "utf8"));
  assert.deepEqual(Object.keys(stored.files), ["art/b.png"]);
  assert.equal(stored.dirs["art/sub"], undefined);
});

test("untracked and staged-on-disk files are censused; .git internals are not", () => {
  const home = tree({ "art/main.png": "m" });
  const wt = tree({
    ".git": "gitdir: elsewhere",
    "art/untracked.png": "u",
    "art/staged.png": "s",
  });
  put(home, ".git/index", "idx");
  put(home, ".git/objects/x.png", "o");
  put(home, "art/new-untracked.png", "n");
  const id = "w-0123456789ab";
  assert.deepEqual(rels(scanCheckout(home, co(wt, id), { ctx: SUBDIR })), [
    "art/staged.png",
    "art/untracked.png",
  ]);
  assert.deepEqual(rels(scanCheckout(home, co(home), { ctx: SUBDIR })), [
    "art/main.png",
    "art/new-untracked.png",
  ]);
  assert.ok(nodeFs.existsSync(scanCachePath(home, id)));
});

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else out[rel] = sha(readFileSync(join(root, rel)));
    }
  };
  walk("");
  return out;
}

test("nothing is written outside the checkout's own cache file", () => {
  const home = tree({ "art/a.png": "a", ".playdreams/config.json": "{}" });
  const wt = tree({ ".git": "gitdir: x", "art/b.png": "b" });
  const id = "w-aaaaaaaaaaaa";
  const before = { home: snapshot(home), wt: snapshot(wt) };
  scanCheckout(home, co(wt, id), { ctx: SUBDIR });
  const cacheRel = ".playdreams/var/art/registry/checkouts/w-aaaaaaaaaaaa.scan.json";
  const after = snapshot(home);
  assert.ok(after[cacheRel]);
  delete after[cacheRel];
  assert.deepEqual(after, before.home);
  assert.deepEqual(snapshot(wt), before.wt);
});

test("gen: each write increments it; a moved stored gen discards this census", () => {
  const root = tree({ "art/a.png": "a" });
  scanCheckout(root, co(root), { ctx: SUBDIR });
  assert.equal(loadScan(root, "w-main").gen, 1);
  put(root, "art/b.png", "b");
  const deferred = scanCheckout(root, co(root), { ctx: SUBDIR, write: false });
  assert.equal(deferred.pending.startGen, 1);
  assert.equal(loadScan(root, "w-main").gen, 1, "write:false writes nothing");
  // Another refresh published meanwhile: this one is discarded.
  const path = scanCachePath(root, "w-main");
  const stored = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...stored, gen: 2 }));
  assert.equal(publishScan(deferred.pending), false);
  assert.equal(loadScan(root, "w-main").files.size, 1);
  const r = scanCheckout(root, co(root), { ctx: SUBDIR });
  assert.equal(r.complete, true);
  assert.equal(loadScan(root, "w-main").gen, 3);
  assert.deepEqual(rels(r), ["art/a.png", "art/b.png"]);
});

test("a checkout id that is not w-main or w-<12 hex> is refused", () => {
  const root = tree();
  for (const id of ["../x", "w-ABC", "w-0123", "main", ""])
    assert.throws(() => scanCheckout(root, co(root, id), { ctx: SUBDIR }), /checkout id/);
});
