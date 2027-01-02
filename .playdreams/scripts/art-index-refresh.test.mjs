// The index read path (plan 2026-11-18 §6): census + fold + publication under locks/index.lock,
// git questions handed to the job queue. A fake repository (lib/art-index-testkit.mjs) answers git.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clearGitMemo } from "./art-checkout-git.mjs";
import { indexLockPath } from "./art-checkout-git-io.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { loadIndex, refreshIndex } from "./art-index-refresh.mjs";
import { pathKey } from "./art-registry.mjs";
import { CTX, drop, makeRepo, put, shaOf } from "./lib/art-index-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

const quiet = { log: () => {} };
const dirOf = (home) => join(home, ".playdreams", "var", "art", "registry", "checkouts");
const indexBytes = (home) => readFileSync(join(dirOf(home), "index.json"), "utf8");

/** Refresh until complete (or `max` rounds), letting the git queue drain between rounds. */
async function settle(root, jobs, max = 12) {
  let r;
  for (let i = 0; i < max; i++) {
    r = refreshIndex(root, { jobs, ctx: CTX, budgetMs: 5000 });
    await jobs.idle();
    if (r.complete) break;
  }
  return refreshIndex(root, { jobs, ctx: CTX, budgetMs: 5000 });
}

/** canonical c1 { a, b }; worktree w1 off c1 with a modified, n untracked, b deleted. */
function scene() {
  clearGitMemo();
  const repo = makeRepo();
  const c1 = repo.commit("c1", [], { "art/a.png": "a1", "art/b.png": "b1" });
  repo.setHome(c1);
  put(repo.home, "art/a.png", "a1");
  put(repo.home, "art/b.png", "b1");
  const w1 = repo.worktree("w1", c1);
  put(w1, "art/a.png", "a2");
  put(w1, "art/n.png", "n1");
  put(w1, "art/b.png", "b1");
  const jobs = createGitJobs({ runGit: repo.runGit, timeoutMs: 1000 });
  return { repo, c1, w1, jobs };
}

test("end to end: work versions, a deletion, an untracked file; complete once git answered", async () => {
  const { repo, w1, jobs } = scene();
  const r = await settle(repo.home, jobs);
  assert.equal(r.available, true);
  assert.equal(r.complete, true);
  const idx = loadIndex(w1);
  const a = idx.assets[pathKey("art/a.png")];
  assert.equal(a.current.sha256, shaOf("a1"));
  assert.deepEqual(
    a.versions.map((v) => [v.sha256, v.kind, v.committed]),
    [[shaOf("a2"), "modified", false]],
  );
  assert.match(a.versions[0].rev, /^[0-9a-f]{64}$/);
  assert.equal(idx.assets[pathKey("art/n.png")].versions[0].kind, "added");
  assert.equal(idx.assets[pathKey("art/b.png")], undefined, "b is still on disk in w1");
  drop(w1, "art/b.png");
  await settle(repo.home, jobs);
  assert.equal(loadIndex(repo.home).assets[pathKey("art/b.png")].deletedIn.length, 1);
  assert.deepEqual(r.counts, { inProgress: 2, multiVersion: 1 });
});

test("launch independence: folding from any checkout gives byte-identical index.json", async () => {
  const { repo, w1, jobs } = scene();
  await settle(repo.home, jobs);
  const fromHome = indexBytes(repo.home);
  rmSync(dirOf(repo.home), { recursive: true, force: true });
  clearGitMemo();
  await settle(w1, createGitJobs({ runGit: repo.runGit, timeoutMs: 1000 }));
  assert.equal(indexBytes(repo.home), fromHome);
});

test("rev moves only on change; zero processes when nothing changed", async () => {
  const { repo, w1, jobs } = scene();
  const r1 = await settle(repo.home, jobs);
  const n = repo.calls.length;
  const r2 = refreshIndex(repo.home, { jobs, ctx: CTX });
  await jobs.idle();
  assert.equal(r2.rev, r1.rev);
  assert.equal(repo.calls.length, n, "no git process in steady state");
  put(w1, "art/a.png", "a3");
  const r3 = await settle(repo.home, jobs);
  assert.ok(r3.rev > r1.rev);
  const r4 = refreshIndex(repo.home, { jobs, ctx: CTX });
  assert.equal(r4.rev, r3.rev);
});

test("staggered discovery and cache loss keep the default; older content arriving moves it", async () => {
  clearGitMemo();
  const repo = makeRepo();
  const c1 = repo.commit("c1", [], {});
  repo.setHome(c1);
  const roots = ["w1", "w2", "w3"].map((n) => repo.worktree(n, c1));
  put(roots[0], "art/x.png", "X", 2000);
  put(roots[1], "art/x.png", "X", 1000);
  put(roots[2], "art/x.png", "Y", 1500);
  const jobs = () => createGitJobs({ runGit: repo.runGit, timeoutMs: 1000 });
  const j = jobs();
  await settle(repo.home, j);
  const def = () => loadIndex(repo.home).assets[pathKey("art/x.png")].default;
  assert.equal(def(), shaOf("X"));
  const before = indexBytes(repo.home);
  rmSync(dirOf(repo.home), { recursive: true, force: true });
  clearGitMemo();
  await settle(repo.home, jobs());
  assert.equal(indexBytes(repo.home), before, "every cache file deleted and refolded");
  const w4 = repo.worktree("w4", c1);
  put(w4, "art/x.png", "Z", 3000);
  await settle(repo.home, j);
  assert.equal(def(), shaOf("X"), "a later version with a newer mtime does not displace it");
  const w5 = repo.worktree("w5", c1);
  put(w5, "art/x.png", "W", 500);
  await settle(repo.home, j);
  assert.equal(def(), shaOf("W"));
  // Removing w2 drops its copy; X survives in w1, w2's cache files go.
  const w2id = loadIndex(repo.home).assets[pathKey("art/x.png")].versions.find(
    (v) => v.sha256 === shaOf("X"),
  ).checkouts[1];
  repo.removeWorktree("w2");
  await settle(repo.home, j);
  const x = loadIndex(repo.home).assets[pathKey("art/x.png")].versions.find(
    (v) => v.sha256 === shaOf("X"),
  );
  assert.equal(x.checkouts.length, 1);
  assert.equal(
    readdirSync(dirOf(repo.home)).some((f) => f.startsWith(w2id)),
    false,
  );
});

test("multi-publisher: the older refresh finishing last publishes nothing stale", async () => {
  const { repo, w1, jobs } = scene();
  const r0 = await settle(repo.home, jobs);
  put(w1, "art/n.png", "n2"); // the outer refresh censuses this edit...
  let inner;
  const outer = refreshIndex(repo.home, {
    jobs,
    ctx: CTX,
    _beforePublish: () => {
      drop(w1, "art/n.png"); // ...then n is removed and a newer refresh publishes first
      inner = refreshIndex(repo.home, { jobs, ctx: CTX });
    },
  });
  assert.ok(inner.rev > r0.rev);
  assert.equal(outer.rev, inner.rev, "the older refresh's census was discarded");
  assert.equal(
    loadIndex(repo.home).assets[pathKey("art/n.png")],
    undefined,
    "removed stays removed",
  );
  // A held lock: answer from the stored index, publish nothing.
  const held = acquireLock(indexLockPath(repo.home), { waitMs: 0, ...quiet });
  put(w1, "art/a.png", "a9");
  const busy = refreshIndex(repo.home, { jobs, ctx: CTX });
  assert.equal(busy.rev, inner.rev);
  releaseLock(held, quiet);
  assert.ok(refreshIndex(repo.home, { jobs, ctx: CTX }).rev > inner.rev);
});

test("stalled git leaves the read inside its budget; uncommitted, staged and ignored files", async () => {
  const { repo, w1 } = scene();
  repo.stall = true;
  const jobs = createGitJobs({ runGit: repo.runGit, timeoutMs: 200 });
  const t0 = Date.now();
  const r = refreshIndex(repo.home, { jobs, ctx: CTX });
  assert.ok(Date.now() - t0 < 1500, "never awaits git");
  assert.equal(r.complete, false);
  repo.stall = false;
  await jobs.idle();
  repo.ignore.add("art/tmp.png");
  put(w1, "art/tmp.png", "t");
  const done = await settle(repo.home, createGitJobs({ runGit: repo.runGit, timeoutMs: 1000 }));
  assert.equal(done.complete, true);
  assert.equal(loadIndex(repo.home).assets[pathKey("art/tmp.png")], undefined);
});

test("a non-git root does nothing", () => {
  const root = makeTempDir("art-index-nogit-");
  writeFileSync(join(root, "a.png"), "x");
  const r = refreshIndex(root, { ctx: CTX });
  assert.deepEqual([r.available, r.rev], [false, 0]);
  assert.equal(existsSync(join(root, ".playdreams")), false);
  assert.equal(loadIndex(root), null);
});
