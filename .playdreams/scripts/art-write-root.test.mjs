// art-write-root: the one resolver every writer goes through (plan 2026-11-18 §9.1). A workdir,
// cwd or edit target selects one discovered checkout or is refused with a named code; an output
// path is checked against the TARGET checkout, never the primary tree or the server's cwd.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import {
  cliWritePath,
  resolveWritePath,
  resolveWriteTarget,
  targetForRoot,
  withAssetLock,
} from "./art-write-root.mjs";
import { checkoutIdFor } from "./lib/art-project.mjs";
import { worktreeLayout } from "./lib/art-write-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

const code = (c) => (e) => e?.name === "WriteTargetError" && e.code === c;
const A_ID = checkoutIdFor("agent-a1");
const B_ID = checkoutIdFor("agent-b2");

test("workdir, cwd and edit target each select exactly one discovered checkout", () => {
  const L = worktreeLayout();
  const o = { runGit: L.runGit };
  assert.equal(resolveWriteTarget(L.main, { workdir: L.main }, o).checkoutId, "w-main");
  assert.equal(resolveWriteTarget(L.main, { workdir: L.a }, o).checkoutId, A_ID);
  // B is nested inside the primary tree: the longest root wins.
  assert.equal(resolveWriteTarget(L.main, { workdir: L.b }, o).checkoutId, B_ID);
  mkdirSync(join(L.a, "art", "deep"), { recursive: true });
  const t = resolveWriteTarget(L.a, { cwd: join(L.a, "art", "deep") }, o);
  assert.equal(t.checkoutId, A_ID, "a home given as a linked worktree is normalised");
  assert.equal(t.root, L.a);
  assert.equal(resolveWriteTarget(L.main, { editTarget: B_ID }, o).root, L.b);
  const m = resolveWriteTarget(L.main, { editTarget: "w-main" }, o);
  assert.equal(m.label, "Main project");
  assert.deepEqual(Object.keys(m).sort(), ["checkoutId", "label", "root"]);
});

test("missing, unknown, relative, foreign, nested-foreign and pruned targets are refused", () => {
  const L = worktreeLayout();
  const o = { runGit: L.runGit };
  assert.throws(() => resolveWriteTarget(L.main, {}, o), code("WORKDIR_REQUIRED"));
  assert.throws(() => resolveWriteTarget(L.main, { workdir: "" }, o), code("WORKDIR_REQUIRED"));
  assert.throws(
    () => resolveWriteTarget(L.main, { editTarget: undefined }, o),
    code("EDIT_TARGET_REQUIRED"),
  );
  assert.throws(() => resolveWriteTarget(L.main, { workdir: "wt-a" }, o), code("WORKDIR_UNKNOWN"));
  assert.throws(() => resolveWriteTarget(L.main, { workdir: L.base }, o), code("WORKDIR_UNKNOWN"));
  assert.throws(
    () => resolveWriteTarget(L.main, { workdir: L.pruned }, o),
    code("WORKDIR_UNKNOWN"),
    "a pruned checkout whose folder is gone",
  );
  assert.throws(
    () => resolveWriteTarget(L.main, { workdir: L.foreign }, o),
    code("WORKDIR_FOREIGN"),
  );
  assert.throws(
    () => resolveWriteTarget(L.main, { workdir: L.nestedRepo }, o),
    code("WORKDIR_FOREIGN"),
    "a repository nested inside a checkout is not that checkout",
  );
  for (const bad of ["w-ffffffffffff", "../x", "main", 7])
    assert.throws(
      () => resolveWriteTarget(L.main, { editTarget: bad }, o),
      code("WORKDIR_UNKNOWN"),
    );
  // The refusal lists labels, never folder names.
  assert.throws(
    () => resolveWriteTarget(L.main, { workdir: L.base }, o),
    (e) => /Main project/.test(e.message) && !e.message.includes("wt-a"),
  );
});

test("a pruned checkout whose folder still exists (admin gone) is unknown, not foreign", () => {
  const L = worktreeLayout();
  rmSync(join(L.main, ".git", "worktrees", "agent-a1"), { recursive: true, force: true });
  const runGit = () =>
    `worktree ${L.main}\nHEAD ${"1".repeat(40)}\nbranch refs/heads/main\n\nworktree ${L.b}\nHEAD ${"3".repeat(40)}\nbranch refs/heads/agent-b2\n`;
  assert.throws(
    () => resolveWriteTarget(L.main, { workdir: L.a }, { runGit }),
    code("WORKDIR_UNKNOWN"),
  );
});

test("single-directory mode: a missing target is the root, a present one must be inside it", () => {
  const root = makeTempDir("aw-single-");
  const other = makeTempDir("aw-other-");
  assert.equal(resolveWriteTarget(root, {}).checkoutId, "w-main");
  assert.equal(resolveWriteTarget(root, { editTarget: undefined }).root, root);
  assert.equal(resolveWriteTarget(root, { cwd: root }).checkoutId, "w-main");
  assert.throws(() => resolveWriteTarget(root, { workdir: other }), code("WORKDIR_UNKNOWN"));
  assert.throws(
    () => resolveWriteTarget(root, { editTarget: "w-abcdefabcdef" }),
    code("WORKDIR_UNKNOWN"),
  );
});

test("the checkout list is re-read only when the spawn-free signature moves", () => {
  const L = worktreeLayout();
  const cache = new Map();
  resolveWriteTarget(L.main, { workdir: L.a }, { runGit: L.runGit, cache });
  resolveWriteTarget(L.main, { workdir: L.b }, { runGit: L.runGit, cache });
  assert.equal(L.calls.n, 1);
  writeFileSync(join(L.main, ".git", "worktrees", "agent-a1", "HEAD"), `${"9".repeat(40)}\n`);
  resolveWriteTarget(L.main, { workdir: L.a }, { runGit: L.runGit, cache });
  assert.equal(L.calls.n, 2);
});

test("resolveWritePath: target-relative, contained, never into another checkout", (t) => {
  const L = worktreeLayout();
  const o = { runGit: L.runGit };
  const main = resolveWriteTarget(L.main, { workdir: L.main }, o);
  const a = resolveWriteTarget(L.main, { workdir: L.a }, o);
  assert.equal(resolveWritePath(a, "art/hero.png"), join(L.a, "art", "hero.png"));
  for (const p of [
    "../x.png",
    "art/../../x.png",
    "/etc/x.png",
    "C:/x.png",
    ".playdreams/var/x.png",
    ".git/x",
  ])
    assert.throws(() => resolveWritePath(a, p), code("PATH_ESCAPE"), p);
  // A Main target writing into the nested worktree B.
  assert.throws(
    () => resolveWritePath(main, ".claude/worktrees/b/art/hero.png"),
    code("PATH_OTHER_CHECKOUT"),
  );
  // A parent checkout writing into a child repository folder, registered or not.
  assert.throws(() => resolveWritePath(a, "vendor/lib/art/x.png"), code("PATH_OTHER_CHECKOUT"));
  const child = join(L.main, ".worktrees", "kid");
  mkdirSync(child, { recursive: true });
  writeFileSync(join(child, ".git"), "gitdir: /nowhere\n");
  assert.throws(() => resolveWritePath(main, ".worktrees/kid/x.png"), code("PATH_OTHER_CHECKOUT"));
  // A junction / symlinked ancestor leading out of the checkout.
  try {
    symlinkSync(L.b, join(L.a, "link"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    return t.skip("links unavailable on this box");
  }
  assert.throws(() => resolveWritePath(a, "link/art/x.png"), code("PATH_ESCAPE"));
});

test("targetForRoot keeps the path rules for a bare root", () => {
  const root = makeTempDir("aw-bare-");
  const t = targetForRoot(root);
  assert.equal(resolveWritePath(t, "art/x.png"), join(root, "art", "x.png"));
  assert.throws(() => resolveWritePath(t, "../x.png"), code("PATH_ESCAPE"));
});

test("withAssetLock: one lock per checkout and asset, shared across writers of that pair", () => {
  const L = worktreeLayout();
  const o = { runGit: L.runGit };
  const a = resolveWriteTarget(L.main, { workdir: L.a }, o);
  const b = resolveWriteTarget(L.main, { workdir: L.b }, o);
  const lockDir = join(L.main, ".playdreams", "var", "art", "locks");
  const inner = withAssetLock(L.a, a, "art/hero.png", () => {
    // The same asset in the same checkout is held: a second writer waits (here: gives up at once).
    assert.throws(
      () =>
        withAssetLock(L.main, a, "art/hero.png", () => 0, {
          lock: { waitMs: 0, log: () => {} },
        }),
      (e) => /LOCK/.test(e.code ?? ""),
    );
    // Another checkout never shares the lock.
    return withAssetLock(L.main, b, "art/hero.png", () => "free", { lock: { waitMs: 0 } });
  });
  assert.equal(inner, "free");
  // Released: the next writer of that asset gets it at once.
  assert.equal(
    withAssetLock(L.main, a, "art/hero.png", () => 1, { lock: { waitMs: 0 } }),
    1,
  );
  const held = acquireLock(join(lockDir, `${a.checkoutId}-x.lock`), { waitMs: 0 });
  releaseLock(held);
});

test("cliWritePath: the cwd's checkout, the studio store, or a refusal", () => {
  const L = worktreeLayout();
  const o = { runGit: L.runGit, home: L.main };
  assert.equal(cliWritePath("art/x.png", { cwd: L.a, ...o }), join(L.a, "art", "x.png"));
  assert.throws(() => cliWritePath("art/x.png", { cwd: L.base, ...o }), code("WORKDIR_UNKNOWN"));
  assert.throws(() => cliWritePath("art/x.png", { cwd: L.foreign, ...o }), code("WORKDIR_FOREIGN"));
  assert.throws(() => cliWritePath("../wt-a/x.png", { cwd: L.main, ...o }), code("PATH_ESCAPE"));
  assert.throws(
    () => cliWritePath(".claude/worktrees/b/x.png", { cwd: L.main, ...o }),
    code("PATH_OTHER_CHECKOUT"),
  );
  const store = join(L.main, ".playdreams", "var", "jen", "sprite-studio");
  mkdirSync(join(store, "tmp"), { recursive: true });
  const abs = join(store, "tmp", "o.png");
  assert.equal(cliWritePath(abs, { cwd: L.main, stores: [store], ...o }), abs);
  assert.throws(
    () => cliWritePath(join(store, "..", "x.png"), { cwd: L.main, stores: [store], ...o }),
    code("PATH_ESCAPE"),
  );
});

test("recordArt never records a file of a nested checkout into the parent's registry", () => {
  const L = worktreeLayout();
  mkdirSync(join(L.b, "art"), { recursive: true });
  writeFileSync(join(L.b, "art", "x.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const r = recordArt(L.main, { files: [join(L.b, "art", "x.png")], stderr: () => {} });
  assert.equal(r.artId, null);
  assert.equal(r.error, "PATH_OTHER_CHECKOUT");
  assert.equal(loadIndex(L.main).records.size, 0);
});
