import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  assertContained,
  assertId,
  assertImageId,
  assertSlug,
  formatSeq,
  isImageId,
  parseSeq,
  RESERVED_NAMES,
  SLUG_RE,
  StoreError,
} from "./sprite-studio-ids.mjs";

test("assertId accepts the documented slug and returns it unchanged", () => {
  assert.equal(assertId("goblin"), "goblin");
  assert.equal(assertId("fire-burst-2"), "fire-burst-2");
  assert.equal(assertId("a".repeat(63)), "a".repeat(63));
});

test("assertId rejects near-misses instead of repairing them", () => {
  const bad = [
    "Goblin",
    " goblin",
    "goblin ",
    "2fast",
    "-lead",
    "gob_lin",
    "a".repeat(64),
    "",
    "gob/lin",
    "..",
    ".",
  ];
  for (const id of bad) {
    assert.throws(
      () => assertId(id),
      (e) => e instanceof StoreError && e.code === "BAD_ID",
      `expected BAD_ID for ${JSON.stringify(id)}`,
    );
  }
});

test("assertId rejects every Windows reserved device name", () => {
  for (const id of ["con", "prn", "aux", "nul", "com1", "com9", "lpt1", "lpt9"]) {
    assert.throws(
      () => assertId(id),
      (e) => e.code === "BAD_ID",
    );
  }
  assert.equal(RESERVED_NAMES.has("com5"), true);
  assert.equal(RESERVED_NAMES.has("lpt4"), true);
});

test("formatSeq / parseSeq are inverse and zero-pad to three digits", () => {
  assert.equal(formatSeq("r", 1), "r-001");
  assert.equal(formatSeq("t", 42), "t-042");
  assert.equal(formatSeq("r", 1234), "r-1234");
  assert.equal(parseSeq("r", "r-002"), 2);
  assert.equal(parseSeq("r", "t-002"), null);
  assert.equal(parseSeq("r", "r-x"), null);
});

test("assertContained accepts a path inside the root, including one not yet created", () => {
  const root = makeTempDir("ss-ids-ok-");
  mkdirSync(join(root, "goblin"), { recursive: true });
  const leaf = assertContained(root, join(root, "goblin", "references", "r-001.png"));
  assert.ok(leaf.endsWith(join("goblin", "references", "r-001.png")));
});

test("assertContained refuses traversal and a symlink that resolves outside the root", (t) => {
  const base = makeTempDir("ss-ids-esc-");
  const root = join(base, "store");
  const outside = join(base, "outside");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "s");
  assert.throws(
    () => assertContained(root, join(root, "..", "outside", "secret.txt")),
    (e) => e instanceof StoreError && e.code === "PATH_ESCAPE",
  );
  try {
    symlinkSync(outside, join(root, "link"), "junction");
  } catch {
    t.skip("symlink/junction creation not permitted on this box");
    return;
  }
  assert.throws(
    () => assertContained(root, join(root, "link", "secret.txt")),
    (e) => e instanceof StoreError && e.code === "PATH_ESCAPE",
  );
});

test("SLUG_RE bounds the descriptive tail at 48 and forbids a hyphen at either end", () => {
  assert.equal(SLUG_RE.test("a"), true);
  assert.equal(SLUG_RE.test("goblin-scout-side-view"), true);
  assert.equal(SLUG_RE.test("a".repeat(48)), true);
  assert.equal(SLUG_RE.test("a".repeat(49)), false);
  for (const s of ["-lead", "trail-", "Upper", "a b", "a_b", "a.b", "a/b", "..", ""])
    assert.equal(SLUG_RE.test(s), false, `${JSON.stringify(s)} must not match SLUG_RE`);
});

test("assertSlug accepts the empty tail, returns unchanged, and refuses the rest", () => {
  assert.equal(assertSlug(""), "");
  assert.equal(assertSlug("goblin-scout"), "goblin-scout");
  for (const s of ["con", "nul", "com1", "lpt9", "-lead", "Upper", "a/b", undefined, null, 7])
    assert.throws(
      () => assertSlug(s),
      (e) => e instanceof StoreError && e.code === "BAD_ID",
      `${JSON.stringify(s)} must be refused as a slug`,
    );
});

test("isImageId is the ONLY canonical test; the shape regex is not part of the surface", () => {
  // The regex is deliberately module-private: it admits i-0012, i-000 and i-0000, which
  // isImageId refuses. An exported vocabulary that disagrees with the gate is how Tasks 16
  // and 24 both shipped a consumer bound to the wrong thing.
  assert.equal(assertImageId("i-012"), "i-012");
  for (const near of [
    "i-12",
    "i-000",
    "i-0000",
    "i-0012",
    "I-012",
    "i-012 ",
    " i-012",
    "i-1234567890",
  ])
    assert.throws(
      () => assertImageId(near),
      (e) => e.code === "BAD_ID",
      `${JSON.stringify(near)} must not be a canonical image id`,
    );
  // Every canonical id round-trips through formatSeq, which is what makes it canonical.
  for (const n of [1, 9, 12, 99, 100, 999, 1000, 123456789])
    assert.equal(isImageId(formatSeq("i", n)), true, `formatSeq("i", ${n}) must be canonical`);
});
