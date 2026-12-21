import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { placeDirectory } from "./sprite-studio-place.mjs";

function scene(prefix) {
  const base = makeTempDir(prefix);
  const src = join(base, "src");
  mkdirSync(src);
  writeFileSync(join(src, "a.png"), "new-a");
  writeFileSync(join(src, "hero.tres"), "new-tres");
  const target = join(base, "art", "sprites", "hero");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "a.png"), "old-a");
  writeFileSync(join(target, "a.png.import"), "old-import");
  return {
    base,
    target,
    files: [
      { name: "a.png", from: join(src, "a.png") },
      { name: "hero.tres", from: join(src, "hero.tres") },
    ],
  };
}
const leftovers = (target) => readdirSync(join(target, "..")).filter((n) => n.startsWith("."));
const old = (target) => [
  readFileSync(join(target, "a.png"), "utf8"),
  existsSync(join(target, "hero.tres")),
];

test("a placement replaces the directory whole and leaves no stage or backup", () => {
  const { target, files } = scene("ss-place-ok-");
  placeDirectory({ target, files });
  assert.deepEqual(readdirSync(target).sort(), ["a.png", "hero.tres"]);
  assert.equal(readFileSync(join(target, "hero.tres"), "utf8"), "new-tres");
  assert.deepEqual(leftovers(target), []);
});

function copyFailsOnTres(from, to) {
  if (from.endsWith("hero.tres")) throw new Error("disk full");
  copyFileSync(from, to);
}
function badStage() {
  throw new Error("bad stage");
}
function backupRenameFails(from, to) {
  if (to.includes(".backup-")) throw new Error("EPERM");
  renameSync(from, to);
}

test("a copy failure, a validation failure or a failed backup rename leaves the existing export untouched", () => {
  for (const [label, opts, deps] of [
    ["copy", {}, { copyFile: copyFailsOnTres }],
    ["validate", { validate: badStage }, {}],
    ["backup rename", {}, { rename: backupRenameFails }],
  ]) {
    const { target, files } = scene(`ss-place-${label.replace(" ", "-")}-`);
    assert.throws(() => placeDirectory({ target, files, ...opts }, deps), label);
    assert.deepEqual(old(target), ["old-a", false], label);
    assert.deepEqual(leftovers(target), [], label);
  }
});

test("a failed swap rolls the backup back into place", () => {
  const { target, files } = scene("ss-place-rollback-");
  const rename = (from, to) => {
    if (from.includes(".staging-")) throw new Error("EBUSY");
    renameSync(from, to);
  };
  assert.throws(() => placeDirectory({ target, files }, { rename }), /EBUSY/);
  assert.deepEqual(old(target), ["old-a", false]);
  assert.deepEqual(leftovers(target), []);
});

test("a swap failure whose restore also fails is a hard failure that preserves the old export", () => {
  const { target, files } = scene("ss-place-hard-");
  const rename = (from, to) => {
    if (from.includes(".staging-")) throw new Error("swap EBUSY");
    if (from.includes(".backup-")) throw new Error("restore EPERM");
    renameSync(from, to);
  };
  let thrown;
  try {
    placeDirectory({ target, files }, { rename });
  } catch (e) {
    thrown = e;
  }
  assert.equal(thrown?.code, "PLACE_UNRECOVERED");
  assert.equal(existsSync(target), false, "the target is left absent, never a false 'placed'");
  // The old export is preserved at the NAMED backup, and that is the only leftover.
  assert.ok(thrown.backup && existsSync(thrown.backup), "the backup is named and preserved");
  assert.equal(readFileSync(join(thrown.backup, "a.png"), "utf8"), "old-a");
  assert.deepEqual(
    leftovers(target),
    [basename(thrown.backup)],
    "only the recoverable backup remains",
  );
});

test("a backup that cannot be deleted completes the swap but reports a degraded result, not silence", () => {
  const { target, files } = scene("ss-place-rm-");
  const rm = (p) => {
    if (p.includes(".backup-")) throw new Error("EBUSY");
  };
  const r = placeDirectory({ target, files }, { rm });
  assert.equal(readFileSync(join(target, "hero.tres"), "utf8"), "new-tres");
  assert.ok(
    r.backupRetained?.includes(".backup-"),
    "the leftover backup is surfaced, not swallowed",
  );
  assert.match(r.cleanupError, /EBUSY/);
});

test("a staged name that escapes the stage is refused before any write, nothing lands outside", () => {
  const { base, target } = scene("ss-place-escape-");
  const evil = join(base, "src", "a.png");
  const outside = join(base, "art", "sprites", "pwned");
  assert.throws(
    () => placeDirectory({ target, files: [{ name: "../pwned", from: evil }] }),
    (e) => e.code === "PATH_ESCAPE",
  );
  assert.equal(existsSync(outside), false, "the traversal target was never created");
  assert.equal(
    readFileSync(join(target, "a.png"), "utf8"),
    "old-a",
    "the existing export is untouched",
  );
  assert.deepEqual(leftovers(target), [], "the stage is cleaned up");
});
