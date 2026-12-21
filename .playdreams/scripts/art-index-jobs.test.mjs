// Injected-runner tests for art-index-jobs.mjs and the failure/caching rules of art-checkout-git.mjs.
// No real git here (that is art-checkout-git.test.mjs).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  canonicalChanges,
  clearGitMemo,
  commitGraph,
  commitTree,
  gitFailed,
} from "./art-checkout-git.mjs";
import { checkoutsDir } from "./art-checkout-git-io.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const C = (n) => String(n).repeat(40).slice(0, 40); // fake commit ids: "1111…", "2222…"
const CTX = { gameDir: ".", gameDirMode: "unset", devRepo: false };
const TREE = `100644 blob ${C("a")}\tart/x.png\u0000100644 blob ${C("b")}\tsrc/main.gd\u0000`;

function recorder(answer) {
  const calls = [];
  let live = 0;
  let maxLive = 0;
  const runGit = async (args, o) => {
    calls.push({ args, signal: o.signal });
    live++;
    maxLive = Math.max(maxLive, live);
    try {
      await new Promise((r) => setTimeout(r, 5));
      return typeof answer === "function" ? answer(args, o) : answer;
    } finally {
      live--;
    }
  };
  return { runGit, calls, max: () => maxLive };
}

test("enqueue never runs work in the caller's turn; single-flight; one process at a time", async () => {
  clearGitMemo();
  const home = makeTempDir("art-jobs-");
  const rec = recorder(TREE);
  const jobs = createGitJobs({ runGit: rec.runGit });
  const p1 = jobs.enqueue({ op: "commitTree", args: [home, C(1), CTX] });
  const p2 = jobs.enqueue({ op: "commitTree", args: [home, C(1), CTX] });
  jobs.enqueue({ op: "commitTree", args: [home, C(2), CTX] });
  assert.equal(rec.calls.length, 0, "nothing ran synchronously");
  assert.equal(p1, p2, "the same question is one flight");
  await jobs.idle();
  assert.equal(rec.calls.length, 2, "two distinct commits → two ls-tree calls");
  assert.equal(rec.max(), 1, "never two git processes at once");
  assert.deepEqual([...(await p1)], [["art/x.png", C("a")]], "filtered to in-scope media");
  assert.throws(() => jobs.enqueue({ op: "nope" }), /unknown git question/);
});

test("a timed-out call aborts its runner and yields the empty, uncached answer", async () => {
  clearGitMemo();
  const home = makeTempDir("art-jobs-");
  let signal;
  const stall = (_args, o) =>
    new Promise((_, reject) => {
      signal = o.signal;
      o.signal.addEventListener("abort", () => reject(new Error("killed")));
    });
  const t0 = Date.now();
  const out = await commitTree(home, C(3), CTX, { runGit: stall, timeoutMs: 40 });
  assert.ok(Date.now() - t0 < 1000, "bounded by the timeout");
  assert.equal(signal.aborted, true, "the runner was told to kill");
  assert.equal(out.size, 0);
  assert.equal(gitFailed(out), true, "a failure is distinguishable from a real empty tree");
  assert.equal(existsSync(join(checkoutsDir(home), `tree-${C(3)}.json`)), false, "not cached");
  // A runner that ignores the signal entirely still cannot hold the caller.
  const deaf = () => new Promise(() => {});
  const t1 = Date.now();
  const g = await commitGraph(home, C(1), [C(2)], { runGit: deaf, timeoutMs: 40 });
  assert.ok(Date.now() - t1 < 1000);
  assert.equal(gitFailed(g), true);
});

test("a stalled runner never delays a caller; runSync returns at its budget", async () => {
  clearGitMemo();
  const home = makeTempDir("art-jobs-");
  const deaf = () => new Promise(() => {});
  const jobs = createGitJobs({ runGit: deaf, timeoutMs: 120 });
  const t0 = Date.now();
  const p = jobs.enqueue({ op: "commitTree", args: [home, C(4), CTX] });
  assert.ok(Date.now() - t0 < 50, "enqueue returns at once");
  const r = await jobs.runSync(30);
  assert.ok(Date.now() - t0 < 110, "runSync honours its budget");
  assert.equal(r.drained, false);
  const out = await p;
  assert.equal(gitFailed(out), true, "the stalled question resolves (empty) after its timeout");
  assert.deepEqual(await jobs.runSync(10), { drained: true, pending: 0 });
});

test("commit-range cap: canonicalChanges skips an over-cap range (null = judge by trees)", async () => {
  clearGitMemo();
  const home = makeTempDir("art-jobs-");
  const none = recorder("");
  const skipped = await canonicalChanges(home, C(1), C(2), ["art"], {
    runGit: none.runGit,
    rangeSize: 5001,
  });
  assert.equal(skipped, null);
  assert.equal(none.calls.length, 0, "the hinted range size costs no process");
  const raw = (id, rel) => `\n:100644 100644 ${C(0)} ${id} M\u0000${rel}\u0000`;
  const log = [C(5), C(6), C(7)].map((c) => `${c}\u0000${raw(C("e"), "art/x.png")}`).join("");
  const big = recorder(log);
  const capped = await canonicalChanges(home, C(1), C(2), ["art"], {
    runGit: big.runGit,
    maxCommits: 2,
  });
  assert.equal(capped, null, "more commits than the cap → skipped");
  assert.ok(big.calls[0].args.includes("--max-count=3"), "the log itself is bounded");
});

test("commitGraph caches by canonical head + sorted heads, on disk and in memory", async () => {
  clearGitMemo();
  const home = makeTempDir("art-jobs-");
  // root ← b ← c (canonical); b ← w (worktree). octopus base of {c, w} is b.
  const [root, b, c, w] = [C(1), C(2), C(3), C(4)];
  const rec = recorder((args) => (args[0] === "merge-base" ? `${b}\n` : `${c} ${b}\n${w} ${b}\n`));
  const g = await commitGraph(home, c, [w, c], { runGit: rec.runGit });
  assert.deepEqual(g.get(w).bases, [b]);
  assert.deepEqual([...g.get(w).after], [c]);
  assert.deepEqual(g.get(c).bases, [c]);
  assert.equal(g.get(c).after.size, 0);
  assert.equal(rec.calls.length, 2);
  assert.ok(!rec.calls[1].args.includes(root));
  clearGitMemo();
  const again = await commitGraph(home, c, [c, w], { runGit: rec.runGit });
  assert.equal(rec.calls.length, 2, "graph.json answers a known key with no process");
  assert.deepEqual([...again.get(w).after], [c]);
});
