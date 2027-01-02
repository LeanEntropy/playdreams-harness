import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkoutIdFor,
  checkoutSignature,
  listCheckouts,
  matchCheckout,
  projectIdentity,
  studioHome,
} from "./art-project.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const rp = (p) => realpathSync.native(p);

// git's own on-disk layout, built by hand: main/.git/worktrees/<name>/{commondir,gitdir,HEAD}
// plus <wt>/.git ("gitdir: …").
function layout() {
  const base = makeTempDir("art-project-");
  const main = join(base, "main");
  mkdirSync(join(main, ".git", "logs"), { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(main, ".git", "logs", "HEAD"), "x\n");
  const add = (name, wt) => {
    const admin = join(main, ".git", "worktrees", name);
    mkdirSync(join(admin, "logs"), { recursive: true });
    writeFileSync(join(admin, "commondir"), "../..\n");
    writeFileSync(join(admin, "HEAD"), "ref: refs/heads/x\n");
    writeFileSync(join(admin, "logs", "HEAD"), "y\n");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
    writeFileSync(join(wt, ".git"), `gitdir: ${admin}\n`);
    return wt;
  };
  return { base, main, add };
}

test("no .git entry → git off, home = launch root", () => {
  const d = makeTempDir("art-project-none-");
  assert.deepEqual(projectIdentity(d), { git: false, home: d });
  assert.equal(studioHome(d), d);
});

test("never walks up: a subfolder of a repository is not a checkout", () => {
  const { main } = layout();
  const sub = join(main, "art", "deep");
  mkdirSync(sub, { recursive: true });
  assert.deepEqual(projectIdentity(sub), { git: false, home: sub });
  assert.equal(studioHome(sub), sub);
});

test(".git dir and .git file give the same commonDir and home", () => {
  const { main, base, add } = layout();
  const inside = add("inside", join(main, ".claude", "worktrees", "a"));
  const outside = add("outside", join(base, "elsewhere", "b"));
  const a = projectIdentity(main);
  assert.equal(a.git, true);
  assert.equal(a.launchCheckoutId, "w-main");
  assert.equal(a.commonDir, rp(join(main, ".git")));
  assert.equal(a.home, rp(main));
  for (const [wt, name] of [
    [inside, "inside"],
    [outside, "outside"],
  ]) {
    const b = projectIdentity(wt);
    assert.equal(b.commonDir, a.commonDir);
    assert.equal(b.home, a.home);
    assert.equal(b.launchCheckoutId, checkoutIdFor(name));
    assert.equal(studioHome(wt), a.home);
    assert.equal(studioHome(wt, { shared: false }), wt);
  }
});

test("stale .git file → git off", () => {
  const d = makeTempDir("art-project-stale-");
  writeFileSync(join(d, ".git"), "gitdir: ./nowhere\n");
  assert.equal(projectIdentity(d).git, false);
});

test("checkoutIdFor: stable, url-safe, reveals no name", () => {
  assert.equal(checkoutIdFor(null), "w-main");
  assert.equal(checkoutIdFor(undefined), "w-main");
  const id = checkoutIdFor("agent-abc");
  assert.match(id, /^w-[0-9a-f]{12}$/);
  assert.equal(checkoutIdFor("agent-abc"), id);
  assert.notEqual(checkoutIdFor("agent-abd"), id);
  assert.ok(!id.includes("agent"));
});

test("signature moves on add, remove, HEAD move and lock; stable otherwise", async () => {
  const { main, base, add } = layout();
  const s0 = checkoutSignature(main);
  assert.equal(checkoutSignature(main), s0);
  add("wt1", join(base, "wt1"));
  const s1 = checkoutSignature(main);
  assert.notEqual(s1, s0);
  writeFileSync(join(main, ".git", "worktrees", "wt1", "logs", "HEAD"), "y\nz\n");
  const s2 = checkoutSignature(main);
  assert.notEqual(s2, s1);
  writeFileSync(join(main, ".git", "logs", "HEAD"), "x\nmore\n");
  const s3 = checkoutSignature(main);
  assert.notEqual(s3, s2);
  writeFileSync(join(main, ".git", "worktrees", "wt1", "locked"), "reason");
  const s4 = checkoutSignature(main);
  assert.notEqual(s4, s3);
  const { rmSync } = await import("node:fs");
  rmSync(join(base, "wt1"), { recursive: true, force: true });
  assert.notEqual(checkoutSignature(main), s4);
});

function porcelain(blocks) {
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}

test("porcelain: detached, locked, prunable, missing dir, bare, foreign — injected git", () => {
  const { main, base, add } = layout();
  const wtA = add("a", join(base, "a"));
  const wtB = add("b", join(base, "b"));
  const wtLocked = add("l", join(base, "l"));
  const gone = join(base, "gone");
  const foreign = join(base, "foreign");
  mkdirSync(foreign);
  const out = porcelain([
    [`worktree ${main}`, "HEAD 1111", "branch refs/heads/main"],
    [`worktree ${wtA}`, "HEAD 2222", "detached"],
    [`worktree ${wtB}`, "HEAD 3333", "branch refs/heads/feat/x"],
    [`worktree ${wtLocked}`, "HEAD 4444", "branch refs/heads/l", "locked claude agent agent-1"],
    [`worktree ${join(base, "p")}`, "HEAD 5555", "branch refs/heads/p", "prunable gitdir gone"],
    [`worktree ${gone}`, "HEAD 6666", "branch refs/heads/g"],
    [`worktree ${foreign}`, "HEAD 7777", "branch refs/heads/f"],
    [`worktree ${join(base, "bare.git")}`, "bare"],
  ]).replaceAll("\n", "\r\n");
  const calls = [];
  const r = listCheckouts(main, {
    runGit: (args, opts) => {
      calls.push({ args, cwd: opts.cwd });
      return out;
    },
  });
  assert.deepEqual(calls, [{ args: ["worktree", "list", "--porcelain"], cwd: rp(main) }]);
  assert.equal(r.available, true);
  assert.equal(r.signature, checkoutSignature(main));
  assert.deepEqual(
    r.checkouts.map((c) => [c.id, c.adminName, c.head, c.branch, c.detached, c.locked, c.primary]),
    [
      ["w-main", null, "1111", "main", false, false, true],
      [checkoutIdFor("a"), "a", "2222", null, true, false, false],
      [checkoutIdFor("b"), "b", "3333", "feat/x", false, false, false],
      [checkoutIdFor("l"), "l", "4444", "l", false, true, false],
    ],
  );
  assert.equal(r.checkouts[1].root, rp(wtA));
});

test("git failure → available: false with the error, never a throw", () => {
  const { main } = layout();
  const r = listCheckouts(main, {
    runGit: () => {
      throw Object.assign(new Error("boom"), { stderr: "fatal: not a git repository" });
    },
  });
  assert.equal(r.available, false);
  assert.equal(r.error, "fatal: not a git repository");
  assert.deepEqual(r.checkouts, []);
  assert.equal(typeof r.signature, "string");
  assert.equal(listCheckouts(makeTempDir("art-project-ng-")).available, false);
});

test("matchCheckout: realpath prefix, longest root wins, boundaries, missing files", () => {
  const { main, base, add } = layout();
  const nested = add("n", join(main, ".claude", "worktrees", "n"));
  const sibling = add("s", join(base, "main-sib"));
  const cs = [
    { id: "w-main", root: rp(main) },
    { id: "w-n", root: rp(nested) },
    { id: "w-s", root: rp(sibling) },
  ];
  assert.equal(matchCheckout(cs, join(main, "art", "x.png")), "w-main");
  assert.equal(matchCheckout(cs, join(nested, "art", "new", "x.png")), "w-n");
  assert.equal(matchCheckout(cs, nested), "w-n");
  assert.equal(matchCheckout(cs, join(sibling, "a.png")), "w-s");
  assert.equal(matchCheckout(cs, join(base, "other", "a.png")), null);
  assert.equal(matchCheckout([], join(main, "a.png")), null);
  if (process.platform === "win32")
    assert.equal(matchCheckout(cs, join(main, "ART", "x.png").toUpperCase()), "w-main");
});
