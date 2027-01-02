import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { listFiles, untrackedVerdict } from "./tracked-check.mjs";

test("untrackedVerdict flags files that survived a move only as working-copy residue", () => {
  const v = untrackedVerdict(
    ["art/icons/master.png", "art/icons/small.png"],
    ["art/icons/small.png"],
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.untracked, ["art/icons/master.png"]);
  assert.equal(v.checked, 2);
  assert.match(v.reason, /git mv/);
});

test("untrackedVerdict passes when every relocated file kept its index entry", () => {
  const files = ["art/a.png", "art/b.png"];
  const v = untrackedVerdict(files, [...files, "docs/GDD.md"]);
  assert.equal(v.ok, true);
  assert.equal(v.untracked.length, 0);
});

test("untrackedVerdict normalizes windows separators on both sides", () => {
  const v = untrackedVerdict(["art\\icons\\master.png"], ["art/icons/master.png"]);
  assert.equal(v.ok, true);
});

test("listFiles walks a directory recursively and returns root-relative posix paths", () => {
  const root = makeTempDir("tracked-check-");
  try {
    mkdirSync(path.join(root, "art", "icons"), { recursive: true });
    mkdirSync(path.join(root, "art", "node_modules"), { recursive: true });
    writeFileSync(path.join(root, "art", "icons", "master.png"), "x");
    writeFileSync(path.join(root, "art", "top.png"), "x");
    writeFileSync(path.join(root, "art", "node_modules", "junk.png"), "x");
    const files = listFiles("art", root).sort();
    assert.deepEqual(files, ["art/icons/master.png", "art/top.png"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listFiles on a single file returns just that file", () => {
  const root = makeTempDir("tracked-check-");
  try {
    writeFileSync(path.join(root, "one.png"), "x");
    assert.deepEqual(listFiles("one.png", root), ["one.png"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
