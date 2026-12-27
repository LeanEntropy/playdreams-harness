import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listBuilds, openBuild, publishWebBuild, removeTree } from "./js-release-builds.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const T0 = Date.UTC(2026, 11, 23, 10, 0, 0);
const at = (ms) => () => T0 + ms;
const release = () => join(makeTempDir("jsbuilds-"), "release/my-game");
const fill = (tmp, text) => writeFileSync(join(tmp, "manifest.json"), text);
const read = (dir) => readFileSync(join(dir, "manifest.json"), "utf8");
const temps = (rel) => readdirSync(join(rel, "builds")).filter((n) => n.startsWith(".tmp-"));

function build(rel, text, now) {
  const { tmp } = openBuild(rel, { now });
  fill(tmp, text);
  return publishWebBuild(rel, tmp, { now });
}

test("a build starts empty and is published under a name that never existed", () => {
  const rel = release();
  const { tmp } = openBuild(rel);
  assert.deepEqual(readdirSync(tmp), []);
  assert.deepEqual(listBuilds(rel, "web"), []);
  fill(tmp, "one");
  const done = publishWebBuild(rel, tmp, { now: at(0) });
  assert.match(done, /web-20261223T100000000Z$/);
  assert.equal(existsSync(tmp), false);
});

test("a second successful build becomes the newest and the first stays whole", () => {
  const rel = release();
  const one = build(rel, "one", at(0));
  const two = build(rel, "two", at(1000));
  assert.deepEqual(listBuilds(rel, "web"), [two, one]);
  assert.equal(read(one), "one");
  assert.equal(read(two), "two");
});

test("a build finished later is the newest even when the clock went back", () => {
  const rel = release();
  build(rel, "one", at(5000));
  const two = build(rel, "two", at(0));
  assert.equal(listBuilds(rel, "web")[0], two);
});

test("interruption before the rename: nothing is published and the next build clears the leftover", () => {
  const rel = release();
  const kept = build(rel, "kept", at(0));
  const { tmp } = openBuild(rel, { pid: 999_999_999 });
  fill(tmp, "half");
  assert.deepEqual(listBuilds(rel, "web"), [kept]);
  const next = openBuild(rel, { alive: (pid) => pid !== 999_999_999 });
  assert.equal(existsSync(tmp), false);
  assert.deepEqual(temps(rel), [next.tmp.split(/[\\/]/).pop()]);
});

test("two builds at once: neither clears the other, and both are published apart", () => {
  const rel = release();
  const a = openBuild(rel);
  const b = openBuild(rel);
  assert.notEqual(a.tmp, b.tmp);
  assert.ok(existsSync(a.tmp), "the first build's folder survives the second one opening");
  fill(a.tmp, "a");
  fill(b.tmp, "b");
  const pa = publishWebBuild(rel, a.tmp, { now: at(0) });
  const pb = publishWebBuild(rel, b.tmp, { now: at(0) });
  assert.notEqual(pa, pb);
  assert.deepEqual([read(pa), read(pb)], ["a", "b"]);
});

test("a name taken between choosing it and renaming is never overwritten", () => {
  const rel = release();
  const { tmp } = openBuild(rel);
  fill(tmp, "mine");
  let raced;
  const rename = (from, to, real) => {
    if (!raced) {
      raced = to;
      mkdirSync(to);
      writeFileSync(join(to, "manifest.json"), "theirs");
    }
    return real(from, to);
  };
  const done = publishWebBuild(rel, tmp, { now: at(0), rename });
  assert.notEqual(done, raced);
  assert.deepEqual([read(raced), read(done)], ["theirs", "mine"]);
});

test("the last three builds are kept", () => {
  const rel = release();
  for (let i = 0; i < 5; i++) build(rel, String(i), at(i));
  assert.deepEqual(listBuilds(rel, "web").map(read), ["4", "3", "2"]);
});

test("the builds folder ignores itself, so an old .gitignore cannot leak one", () => {
  const rel = release();
  openBuild(rel);
  assert.equal(readFileSync(join(rel, "builds/.gitignore"), "utf8"), "*\n");
});

test("clearing a build unlinks a linked folder and never empties its target", () => {
  const rel = release();
  const original = makeTempDir("jsbuilds-nm-");
  writeFileSync(join(original, "keep.js"), "keep");
  const { tmp } = openBuild(rel);
  mkdirSync(join(tmp, "game/deep"), { recursive: true });
  symlinkSync(original, join(tmp, "game/node_modules"), "junction");
  symlinkSync(original, join(tmp, "game/deep/again"), "junction");
  removeTree(tmp);
  assert.equal(existsSync(tmp), false);
  assert.equal(readFileSync(join(original, "keep.js"), "utf8"), "keep");
});

test("builds are ordered by number, not as text", () => {
  const rel = release();
  for (const n of ["android-30000000", "android-100000000", "android-29999999"])
    mkdirSync(join(rel, "builds", n), { recursive: true });
  const names = listBuilds(rel, "android").map((p) => p.split(/[\\/]/).pop());
  assert.deepEqual(names, ["android-100000000", "android-30000000", "android-29999999"]);
});
