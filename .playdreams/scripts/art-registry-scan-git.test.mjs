// Fix 1 of plan 2026-12-13 (gallery flood) over a REAL git repo: the registry scan and the checkout
// census never register gitignored output, ask git once per TTL, and relist when a dir is un-ignored.
// The fixture's output folder is `renders/`: `captures/` and `screenshots/` are screenshot trees,
// listed under the Gallery's Screenshots chip whatever git says (art-screenshots.test.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { scanCheckout } from "./art-checkout-scan.mjs";
import { clearGitPathsMemo, GIT_PATHS_TTL_MS } from "./art-git-paths.mjs";
import { loadIndex } from "./art-registry.mjs";
import { locationContext } from "./art-registry-media.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const env = spawnEnvForTests();
let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}
const skip = !hasGit;
const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8", env });
const realRun = (args, { cwd }) =>
  execFileSync("git", args, { cwd, windowsHide: true, encoding: "utf8", env });
const png = (n) => encodePng({ width: 1, height: 1, data: Buffer.from([n & 255, n >> 8, 1, 255]) });
const put = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const WS = JSON.stringify({ gameDir: ".", gameDirMode: "prototypes-workspace" });

function gitRepo(renders = 200) {
  const root = makeTempDir("art-scan-git-");
  g(root, "init", "-q");
  g(root, "config", "user.email", "t@t");
  g(root, "config", "user.name", "t");
  put(root, ".gitignore", "renders/\n");
  put(root, ".playdreams/config.json", WS);
  put(root, "prototypes/x/public/a.png", png(1));
  g(root, "add", ".gitignore", "prototypes/x/public/a.png");
  g(root, "commit", "-q", "-m", "init");
  for (let i = 0; i < renders; i++) put(root, `prototypes/x/renders/c${i}.png`, png(i + 10));
  return root;
}
const paths = (root) => [...loadIndex(root).records.values()].map((r) => r.file.path);
const listedFs = () => {
  const listed = [];
  const fsLike = {
    ...nodeFs,
    readdirSync: (p, ...a) => {
      listed.push(String(p).replace(/\\/g, "/"));
      return nodeFs.readdirSync(p, ...a);
    },
  };
  return { fsLike, listed };
};

test("a full scan registers no gitignored capture and never lists the dir", { skip }, () => {
  clearGitPathsMemo();
  const root = gitRepo();
  const { fsLike, listed } = listedFs();
  const r = scanArt(root, { full: true, fsLike });
  assert.equal(r.complete, true);
  assert.deepEqual(paths(root), ["prototypes/x/public/a.png"]);
  assert.ok(listed.length > 0);
  assert.ok(!listed.some((p) => p.includes("/renders")), "renders/ was listed");
});

test("five budgeted scan calls run git status exactly once", { skip }, () => {
  clearGitPathsMemo();
  const root = gitRepo(20);
  let status = 0;
  const runSync = (args, o) => {
    if (args.includes("status")) status++;
    return realRun(args, o);
  };
  for (let i = 0; i < 5; i++) scanArt(root, { budgetMs: 1, git: { runSync } });
  assert.equal(status, 1);
});

test("un-ignoring renders/ relists after the TTL; a new ignored dir is never registered", {
  skip,
}, () => {
  clearGitPathsMemo();
  const root = gitRepo(30);
  let t = 1_000_000;
  const git = { now: () => t };
  assert.equal(scanArt(root, { git }).complete, true);
  assert.equal(paths(root).length, 1);
  // a NEW gitignored dir after the first generation
  put(root, ".gitignore", "renders/\nshots/\n");
  for (let i = 0; i < 5; i++) put(root, `prototypes/x/shots/s${i}.png`, png(500 + i));
  t += GIT_PATHS_TTL_MS + 1;
  scanArt(root, { git });
  assert.ok(!paths(root).some((p) => p.includes("/shots/")), "a newly ignored dir registered");
  // renders/ is no longer ignored: the next scan after the TTL relists and registers them
  put(root, ".gitignore", "shots/\n");
  t += GIT_PATHS_TTL_MS + 1;
  for (let i = 0; i < 3 && paths(root).length < 31; i++) scanArt(root, { git });
  const now = paths(root);
  assert.equal(now.filter((p) => p.includes("/renders/")).length, 30);
  assert.ok(!now.some((p) => p.includes("/shots/")));
});

test("census: a linked worktree's own gitignored renders/ gives 0 files", { skip }, () => {
  clearGitPathsMemo();
  const home = gitRepo(0);
  const wt = join(makeTempDir("art-scan-git-wt-"), "wt");
  g(home, "worktree", "add", "-q", "-b", "side", wt);
  for (let i = 0; i < 4; i++) put(wt, `prototypes/x/renders/w${i}.png`, png(900 + i));
  put(wt, "prototypes/x/public/b.png", png(950));
  const r = scanCheckout(home, { id: "w-0123456789ab", root: wt }, { ctx: locationContext(home) });
  const rels = [...r.files.values()].map((f) => f.rel).sort();
  assert.ok(rels.length > 0);
  assert.deepEqual(rels, ["prototypes/x/public/a.png", "prototypes/x/public/b.png"]);
});

// The full suite caught this: under load one `git status` spawn outlasted the Gallery read's whole
// 300 ms scan budget, so a one-file project read back `complete: false`. The git query is one call
// per TTL, not scan work: the budget's discovery/verify shares start after it.
test("a slow git query does not eat the scan's time budget", () => {
  const root = makeTempDir("art-scan-git-slow-");
  put(root, "art/a.png", png(1));
  let t = 0;
  const slowGit = () => {
    t += 5000; // the spawn took 5 s of the scan's clock
    const e = new Error("fatal: not a git repository");
    e.stderr = "fatal: not a git repository";
    throw e;
  };
  const r = scanArt(root, { budgetMs: 300, now: () => t, git: { runSync: slowGit, now: () => t } });
  assert.equal(r.complete, true, "the scan still had its whole budget after the git query");
  assert.deepEqual(paths(root), ["art/a.png"]);
});
