// Files that a low-integrity program may not read (windows-private-file.mjs). That the protected Godot
// is really refused is shown by characters-godot-preview-live.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { hideFromLow, secretFolder } from "./windows-private-file.mjs";
import { systemTool } from "./windows-tools.mjs";

const windows = { skip: process.platform !== "win32" && "Windows integrity levels" };
const label = (path) => {
  const { file, options } = systemTool("icacls");
  const { stdout } = spawnSync(file, [path], { ...options, encoding: "utf8" });
  return /Mandatory Level:(.*)/.exec(stdout)?.[1].trim() ?? "none";
};

test("what is made in a closed folder is closed at once, and after it moved", windows, () => {
  const root = makeTempDir("hide-");
  const folder = join(root, "keys");
  mkdirSync(folder);
  assert.equal(label(folder), "none");
  assert.equal(hideFromLow(folder), true);
  const file = join(folder, "a");
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  assert.match(label(file), /NR/, "before anything is written to it");
  writeFileSync(file, "secret");
  renameSync(file, join(root, "b"));
  assert.match(label(join(root, "b")), /NR/);
  assert.equal(readFileSync(join(root, "b"), "utf8"), "secret", "the studio still reads it");
});

test(
  "a single file can be closed later, but not a missing one or one behind a link",
  windows,
  () => {
    const root = makeTempDir("hide-");
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "link"), "junction");
    writeFileSync(join(root, "token"), "old");
    assert.equal(hideFromLow(join(root, "token")), true);
    assert.match(label(join(root, "token")), /NR/);
    assert.equal(hideFromLow(join(root, "none")), false);
    assert.equal(hideFromLow(join(root, "link")), false);
    assert.equal(label(join(root, "real")), "none");
  },
);

test("it also works where the user has only Modify, as on a second drive", windows, () => {
  const root = makeTempDir("hide-");
  const folder = join(root, "store");
  mkdirSync(folder);
  const { file, options } = systemTool("icacls");
  const rights = ["/inheritance:r", "/grant:r", "*S-1-5-11:(OI)(CI)M", "*S-1-5-32-544:(OI)(CI)F"];
  assert.equal(spawnSync(file, [folder, ...rights], options).status, 0);
  writeFileSync(join(folder, "token"), "old");
  assert.equal(hideFromLow(join(folder, "token")), true);
  assert.equal(readFileSync(join(folder, "token"), "utf8"), "old");
  mkdirSync(join(folder, "private"));
  assert.equal(hideFromLow(join(folder, "private")), true);
  writeFileSync(join(folder, "private/new"), "");
  assert.match(label(join(folder, "private/new")), /NR/);
  assert.equal(label(folder), "none", "only what was asked");
});

test("a path that contains (NR) proves nothing", windows, () => {
  const file = join(makeTempDir("hide-"), "game (NR)");
  writeFileSync(file, "x");
  assert.equal(hideFromLow(file, { close: () => {} }), false);
  assert.equal(hideFromLow(file), true);
});

test("Mac and Linux have no such folder, and nothing is made or started", () => {
  for (const platform of ["darwin", "linux"]) {
    const home = () => assert.fail("not asked");
    assert.equal(secretFolder("/store/tmp", { platform, home, hide: home }), null);
  }
});

test("the folder is prepared once per process, and not used when it could not be closed", () => {
  const asked = [];
  const make = (works) => {
    const root = makeTempDir("keys-");
    const hide = (path) => asked.push(path) && works;
    return () => secretFolder(root, { platform: "win32", home: () => root, hide });
  };
  const good = make(true);
  assert.match(good(), /studio-keys$/);
  assert.equal(good(), good());
  assert.equal(asked.length, 1);
  assert.equal(make(false)(), null);
});
