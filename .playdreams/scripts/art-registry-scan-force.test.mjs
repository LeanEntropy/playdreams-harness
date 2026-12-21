// The forced Rescan generation (spec 2026-11-21 §1): no cached hash, listing or derived fact is
// trusted until the generation ends; the mode survives budgeted and preempted continuations; a
// second Rescan mid-generation does not reset the cursor; the host loop carries it to the worker.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { startBackgroundScan } from "./art-registry-background.mjs";
import { isMediaPath } from "./art-registry-media.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Every fixture has the same length, so a replacement can keep the size exactly.
const svg = (i) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" data-n="${String(i).padStart(4, "0")}"/>`);
const sameSize = (i) => svg(i + 5000); // other bytes, same size
const T = new Date("2026-01-01T00:00:00Z"); // a whole-second mtime the filesystem keeps exactly

function repo(n) {
  const root = makeTempDir("art-scan-force-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ gameDir: "Game" }));
  for (let i = 0; i < n; i++) {
    const p = join(root, "art", `d${i % 3}`, `f${i}.svg`);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, svg(i));
    utimesSync(p, T, T);
  }
  return root;
}

function spyFs() {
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
  return { fsLike, counts };
}

const settle = (root, opts = {}) => {
  let r;
  for (let i = 0; i < 500; i++) {
    r = scanArt(root, opts);
    if (r.complete || r.error) return r;
    opts = { ...opts, force: false }; // continuations never ask again
  }
  return r;
};
const liveSha = (root, rel) =>
  [...loadIndex(root).records.values()].find((r) => !r.supersededBy && r.file.path === rel)?.file
    .sha256;

test("forced Rescan re-reads a same-size file whose mtime was preserved", () => {
  const root = repo(3);
  settle(root);
  const rel = "art/d0/f0.svg";
  const before = liveSha(root, rel);
  writeFileSync(join(root, rel), sameSize(0)); // same size, other bytes
  utimesSync(join(root, rel), T, T);
  settle(root);
  assert.equal(liveSha(root, rel), before, "a delta scan trusts matching size + mtime");
  const r = settle(root, { force: true });
  assert.equal(r.complete, true);
  assert.notEqual(liveSha(root, rel), before, "the forced generation hashed it again");
});

test("a forced generation survives budgeted continuations; a second Rescan does not reset it", () => {
  const root = repo(9);
  settle(root);
  const { fsLike, counts } = spyFs();
  let r = scanArt(root, { fsLike, budgetMs: 0, force: true });
  assert.equal(r.complete, false);
  assert.equal(r.forced, true);
  const early = counts.hash;
  r = scanArt(root, { fsLike, budgetMs: 0, force: true }); // a second click mid-generation
  for (let i = 0; i < 200 && !r.complete; i++) r = scanArt(root, { fsLike, budgetMs: 0 });
  assert.equal(r.complete, true);
  assert.ok(early >= 1);
  assert.equal(counts.hash, 9, "every file hashed exactly once: no reset, no skipped file");
  assert.ok(counts.readdir >= 4, "every directory listed again (root, art, d0-d2)");
  const after = spyFs();
  settle(root, { fsLike: after.fsLike });
  assert.deepEqual(after.counts, { hash: 0, readdir: 0 }, "the next generation is a delta again");
});

test("a forced Rescan halts mid-file on a user request and carries on as forced", () => {
  const root = repo(0);
  const rel = "art/big.svg";
  const big = (c) =>
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!--${c.repeat(3 << 20)}--></svg>`);
  mkdirSync(join(root, "art"), { recursive: true });
  writeFileSync(join(root, rel), big("a"));
  utimesSync(join(root, rel), T, T);
  settle(root);
  const before = liveSha(root, rel);
  writeFileSync(join(root, rel), big("b")); // same size
  utimesSync(join(root, rel), T, T);
  let chunks = 0; // a user request arrives once the first 1 MB chunk of the clip is read
  const readSync = (...a) => {
    chunks++;
    return nodeFs.readSync(...a);
  };
  const fsLike = { ...nodeFs, readSync };
  const halted = scanArt(root, { fsLike, force: true, preempt: () => chunks >= 1 });
  assert.equal(halted.preempted, true);
  assert.equal(halted.forced, true);
  assert.equal(chunks, 1, "halted after one chunk of a 3 MB file");
  assert.equal(liveSha(root, rel), before, "the partial read registered nothing");
  const r = settle(root, { preempt: () => false });
  assert.equal(r.complete, true);
  assert.notEqual(liveSha(root, rel), before, "the continuation is still forced");
});

test("the host loop hands force to the next pass, and only until one ran", async () => {
  const seen = [];
  const timers = [];
  const bg = startBackgroundScan(makeTempDir("art-scan-force-bg-"), {
    runPass: (_home, o) => {
      seen.push(o.force === true);
      return { complete: true };
    },
    keepAliveMs: 10,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  timers.shift()();
  bg.resumeScan({ force: true });
  timers.shift()();
  timers.shift()();
  bg.stop();
  assert.deepEqual(seen.slice(0, 3), [false, true, false]);
});

test("a delta scan of an unchanged 2000-file tree hashes nothing; one touched file costs one", () => {
  const root = repo(0);
  for (let d = 0; d < 40; d++) {
    mkdirSync(join(root, "art", `d${d}`), { recursive: true });
    for (let i = 0; i < 50; i++)
      writeFileSync(join(root, "art", `d${d}`, `f${i}.svg`), svg(d * 50 + i));
  }
  settle(root);
  const unchanged = spyFs();
  settle(root, { fsLike: unchanged.fsLike });
  assert.deepEqual(unchanged.counts, { hash: 0, readdir: 0 });
  writeFileSync(join(root, "art/d7/f3.svg"), svg(9999));
  const touched = spyFs();
  const r = settle(root, { fsLike: touched.fsLike });
  assert.equal(touched.counts.hash, 1);
  assert.equal(r.complete, true);
});
