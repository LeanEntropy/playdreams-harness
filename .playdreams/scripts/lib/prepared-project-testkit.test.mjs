// A prepared project must never be stale or shared by accident. The source here is a stand-in with a
// tiny installer, so these cases take no real install.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { preparedProject, treeRecord } from "./prepared-project-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const INSTALLER = ".playdreams/scripts/install-into.mjs";
// Installs shipped.txt and an empty folder, and prints where: only this test learns the original.
const code = (line) => `import fs from "node:fs";
const to = process.argv[2];
fs.copyFileSync(new URL("../../shipped.txt", import.meta.url), to + "/shipped.txt");
fs.writeFileSync(to + "/installer.txt", ${JSON.stringify(line)});
fs.mkdirSync(to + "/empty");
console.log(to);
`;
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
function standIn() {
  const root = makeTempDir("stand-in-");
  put(root, INSTALLER, code("one"));
  put(root, "shipped.txt", "one");
  return root;
}
const read = (dir, rel) => readFileSync(join(dir, rel), "utf8");

test("the same content and arguments use one install; every copy is complete", () => {
  const source = standIn();
  const first = preparedProject(source, "--a");
  assert.equal(preparedProject(source, "--a"), first);
  assert.notEqual(preparedProject(source, "--b"), first, "other arguments, other project");
  const copy = first.copy("copy-");
  assert.deepEqual(treeRecord(copy), treeRecord(first.stdout.trim()));
  assert.ok(existsSync(join(copy, "empty")), "an empty folder is copied too");
});

test("a changed installer, shipped file, new file or removed file gives a new project", () => {
  const source = standIn();
  const keys = [preparedProject(source).key];
  put(source, INSTALLER, code("two"));
  assert.equal(read(preparedProject(source).copy("copy-"), "installer.txt"), "two");
  keys.push(preparedProject(source).key);
  put(source, "shipped.txt", "two");
  assert.equal(read(preparedProject(source).copy("copy-"), "shipped.txt"), "two");
  keys.push(preparedProject(source).key);
  put(source, "new.txt", "");
  keys.push(preparedProject(source).key);
  rmSync(join(source, "new.txt"));
  assert.equal(preparedProject(source).key, keys[2], "the earlier content again");
  assert.equal(new Set(keys).size, 4);
});

test("a changed copy reaches no other copy; a changed original stops the test", () => {
  const project = preparedProject(standIn());
  writeFileSync(join(project.copy("copy-"), "shipped.txt"), "edited");
  assert.equal(read(project.copy("copy-"), "shipped.txt"), "one");
  writeFileSync(join(project.stdout.trim(), "shipped.txt"), "edited");
  assert.throws(() => project.copy("copy-"), /the prepared project was changed: shipped\.txt/);
});

test("a link in the source is refused, not followed", () => {
  const source = standIn();
  symlinkSync(makeTempDir("elsewhere-"), join(source, "node_modules"), "junction");
  assert.throws(() => preparedProject(source), /node_modules is a link/);
});
