import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  cleanStrayDevDir,
  INSTALL_COPIED,
  inspectStrayDevDir,
  STRAY_DEV_DIR,
  strayDevDirLine,
} from "./stray-dev-dir.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const seed = (root, files) => {
  for (const f of files) {
    mkdirSync(join(root, STRAY_DEV_DIR, f, ".."), { recursive: true });
    writeFileSync(join(root, STRAY_DEV_DIR, f), "x");
  }
};

test("no directory: nothing to do", () => {
  const root = makeTempDir("stray-none-");
  assert.equal(cleanStrayDevDir(root).action, "none");
  assert.equal(strayDevDirLine(cleanStrayDevDir(root)), null);
});

test("exactly the install-copied set is removed (dry run only reports)", () => {
  const root = makeTempDir("stray-known-");
  seed(root, INSTALL_COPIED);
  assert.equal(inspectStrayDevDir(root).state, "known");
  assert.equal(cleanStrayDevDir(root, { dryRun: true }).action, "would-remove");
  assert.ok(existsSync(join(root, STRAY_DEV_DIR)), "dry run removes nothing");
  const res = cleanStrayDevDir(root);
  assert.equal(res.action, "removed");
  assert.ok(!existsSync(join(root, STRAY_DEV_DIR)));
  assert.match(strayDevDirLine(res), /removed a stray/);
});

test("a subset of the known set is removed too", () => {
  const root = makeTempDir("stray-subset-");
  seed(root, ["README.md"]);
  assert.equal(cleanStrayDevDir(root).action, "removed");
});

test("anything else in it is only warned about, and left in place", () => {
  const root = makeTempDir("stray-foreign-");
  seed(root, [...INSTALL_COPIED, "notes/mine.md"]);
  const res = cleanStrayDevDir(root);
  assert.equal(res.action, "warn");
  assert.deepEqual(res.foreign, ["notes/mine.md"]);
  assert.ok(existsSync(join(root, STRAY_DEV_DIR, "README.md")));
  assert.match(strayDevDirLine(res), /WARNING.*notes\/mine\.md/);
});

test("the harness source repo's own directory is never touched", () => {
  const root = makeTempDir("stray-source-");
  seed(root, INSTALL_COPIED);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "playdreams-harness" }));
  mkdirSync(join(root, ".playdreams", "personas"), { recursive: true });
  assert.equal(inspectStrayDevDir(root).state, "source");
  assert.equal(cleanStrayDevDir(root).action, "none");
  assert.ok(existsSync(join(root, STRAY_DEV_DIR, "README.md")));
});
