// unlink-links: every link under a tree comes out WITHOUT following it, and anything that would not
// come out is reported, because a forced recursive remove after a surviving junction erases its
// target (Git for Windows 2.45.2 `worktree remove --force`). Real junctions on Windows; on posix the
// "junction" type is ignored and a directory symlink is made, which is the same hazard there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { unlinkLinks } from "./unlink-links.mjs";

function setup() {
  const base = makeTempDir("unlink-links-");
  const target = join(base, "target");
  mkdirSync(target);
  writeFileSync(join(target, "keep.txt"), "real data\n");
  const tree = join(base, "tree");
  mkdirSync(join(tree, "a", "b"), { recursive: true });
  writeFileSync(join(tree, "a", "own.txt"), "tree's own file\n");
  symlinkSync(target, join(tree, "top-link"), "junction");
  symlinkSync(target, join(tree, "a", "b", "deep-link"), "junction");
  return { target, tree };
}

test("every link is unlinked, none is followed, the tree's own files stay", () => {
  const { target, tree } = setup();
  assert.ok(existsSync(join(tree, "a", "b", "deep-link", "keep.txt")), "junction usable");
  assert.deepEqual(unlinkLinks(tree), []);
  assert.ok(!existsSync(join(tree, "top-link")));
  assert.ok(!existsSync(join(tree, "a", "b", "deep-link")));
  assert.equal(readFileSync(join(target, "keep.txt"), "utf8"), "real data\n");
  assert.ok(existsSync(join(tree, "a", "own.txt")));
});

test("a link that will not unlink is reported as a survivor, and its target is untouched", () => {
  const { target, tree } = setup();
  const left = unlinkLinks(tree, { rm: () => {} });
  assert.deepEqual(left.sort(), [join(tree, "a", "b", "deep-link"), join(tree, "top-link")].sort());
  assert.ok(existsSync(join(target, "keep.txt")));
});

test("a missing directory has no survivors", () => {
  assert.deepEqual(unlinkLinks(join(makeTempDir("unlink-links-"), "gone")), []);
});
