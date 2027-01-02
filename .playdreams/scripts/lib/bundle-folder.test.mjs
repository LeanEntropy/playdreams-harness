import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sha256File } from "../release-verify-core.mjs";
import {
  BundleFolderError,
  copyChecked,
  emptyBundleFolder,
  listFiles,
  readBundleFolder,
  withoutPaths,
} from "./bundle-folder.mjs";
import { put } from "./mobile-build-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

/** A folder as an earlier bundle left it. */
function earlier(outDir = join(makeTempDir("bundle-"), "store-bundle/play-new")) {
  const files = ["binary/old.aab", "listing/en-US/title.txt", "images/icon/icon.png"];
  for (const f of files) put(join(outDir, f), f);
  const report = { store: "play", readyToUpload: true, files: listFiles(outDir, files) };
  put(join(outDir, "bundle-report.json"), JSON.stringify(report));
  put(join(outDir, "CHECKLIST.md"), "ready");
  return outDir;
}
const tree = (dir) => readdirSync(dir, { recursive: true }).map((f) => f.replaceAll("\\", "/"));
const refused = (o, says) =>
  assert.throws(
    () => emptyBundleFolder(o),
    (e) => e instanceof BundleFolderError && says.test(e.message),
  );

test("what the last bundle made is cleared, in its own folder and in a chosen one", () => {
  for (const chosen of [false, true]) {
    const outDir = earlier();
    assert.deepEqual(emptyBundleFolder({ outDir, chosen }), { removed: 3, kept: null });
    assert.deepEqual(tree(outDir), []);
  }
  const none = join(makeTempDir("bundle-"), "new");
  assert.deepEqual(emptyBundleFolder({ outDir: none, chosen: true }), { removed: 0, kept: null });
});

test("files that bundle did not make are moved aside, never deleted", () => {
  const outDir = earlier();
  put(join(outDir, "images/icon/mine.png"), "the user's own picture");
  put(join(outDir, "binary/debug.apk"), "a debug app");
  writeFileSync(join(outDir, "listing/en-US/title.txt"), "corrected by hand");
  put(join(outDir, "notes.txt"), "my notes");
  const { removed, kept } = emptyBundleFolder({ outDir, chosen: false });
  assert.equal(removed, 2);
  assert.deepEqual(tree(outDir), ["notes.txt"], "beside the three folders nothing is touched");
  assert.equal(readFileSync(join(kept, "images/icon/mine.png"), "utf8"), "the user's own picture");
  assert.equal(readFileSync(join(kept, "listing/en-US/title.txt"), "utf8"), "corrected by hand");
  assert.ok(existsSync(join(kept, "binary/debug.apk")));
});

test("a folder from before the list existed is moved aside as a whole", () => {
  const outDir = earlier();
  writeFileSync(join(outDir, "bundle-report.json"), JSON.stringify({ store: "play" }));
  const { removed, kept } = emptyBundleFolder({ outDir, chosen: false });
  assert.equal(removed, 0);
  assert.ok(existsSync(join(kept, "binary/old.aab")));
  assert.deepEqual(tree(outDir), []);
});

test("a chosen folder with anything else in it stops the command, and nothing changes", () => {
  const with_ = (file) => {
    const outDir = earlier();
    put(join(outDir, file), "x");
    return outDir;
  };
  for (const file of ["images/icon/mine.png", "src/game.js", "other.aab"]) {
    const outDir = with_(file);
    const before = tree(outDir);
    refused({ outDir, chosen: true }, /did not make: .*Nothing was changed/);
    assert.deepEqual(tree(outDir), before);
  }
  const project = makeTempDir("bundle-");
  put(join(project, "images/photo.png"), "x");
  put(join(project, "CHECKLIST.md"), "mine");
  refused({ outDir: project, chosen: true }, /CHECKLIST\.md/);
  assert.equal(readFileSync(join(project, "CHECKLIST.md"), "utf8"), "mine");
});

test("a link or junction is never followed", () => {
  const outside = makeTempDir("bundle-");
  put(join(outside, "precious.txt"), "x");
  for (const at of ["binary", "images/slot", "."]) {
    const outDir = at === "." ? join(makeTempDir("bundle-"), "play-new") : earlier();
    if (at === "binary") emptyBundleFolder({ outDir, chosen: false });
    symlinkSync(outside, at === "." ? outDir : join(outDir, at), "junction");
    for (const chosen of [false, true]) refused({ outDir, chosen }, /is a link/);
    assert.ok(existsSync(join(outside, "precious.txt")));
  }
  const root = makeTempDir("bundle-");
  symlinkSync(outside, join(root, "store-bundle"), "junction");
  refused({ outDir: join(root, "store-bundle/play-new"), chosen: false }, /is a link/);
});

test("a report cannot name files outside the three folders", () => {
  const outDir = earlier();
  const victim = join(outDir, "../victim.txt");
  put(victim, "x");
  const files = [{ path: "../victim.txt", sha256: sha256File(victim) }];
  writeFileSync(join(outDir, "bundle-report.json"), JSON.stringify({ store: "play", files }));
  emptyBundleFolder({ outDir, chosen: false });
  assert.ok(existsSync(victim));
});

test("the source of the new bundle is not cleared away with the old one", () => {
  const outDir = earlier();
  const source = join(outDir, "binary/old.aab");
  refused({ outDir, chosen: false, sources: [null, source] }, /Give the original file/);
  assert.ok(existsSync(source));
  assert.equal(readBundleFolder({ outDir, sources: [join(outDir, "../a.aab")] }).mine.length, 3);
});

test("only the very file that was checked stays in the folder", () => {
  const dir = makeTempDir("bundle-");
  const [from, to] = [join(dir, "a.aab"), join(dir, "out/binary/a.aab")];
  put(from, "app");
  copyChecked({ from, to, sha256: sha256File(from) });
  assert.ok(existsSync(to));
  for (const sha256 of ["sha256:another", null]) {
    assert.throws(() => copyChecked({ from, to, sha256 }), /not the file that was checked/);
    assert.equal(existsSync(to), false);
  }
});

test("paths of this computer are cut down to the part in the project", () => {
  const root = join(makeTempDir("bundle-"), "game");
  const cut = (v) => withoutPaths(v, [root]);
  assert.equal(cut(join(root, "dev/shot.png")), "dev/shot.png");
  assert.equal(cut(`see ${root.replaceAll("\\", "/")}/a.png, or ${root}`), "see a.png, or .");
  assert.equal(cut(join(os.homedir(), "x/y.txt")), "~/x/y.txt");
  const sibling = cut(`${root}-2`);
  assert.ok(!sibling.startsWith("."), "another folder with a longer name");
  const deep = { a: [{ b: join(root, "c") }], n: 1, t: true, z: null };
  assert.deepEqual(cut(deep), { a: [{ b: "c" }], n: 1, t: true, z: null });
});

test("a source in a folder whose name starts with two dots lies in the bundle folder too", () => {
  const outDir = earlier();
  const sources = [join(outDir, "..art", "icon.png")];
  refused({ outDir, chosen: false, sources }, /lies in the folder this command empties/);
  const beside = [join(outDir, "../icon.png")];
  assert.ok(readBundleFolder({ outDir, chosen: false, sources: beside }));
});
