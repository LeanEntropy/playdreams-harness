import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  BASE_DIR_REL,
  BASE_MANIFEST_REL,
  baseVerdict,
  readBaseBlob,
  readBaseRecord,
  recordedScope,
  updateBaseRecord,
  writeBaseRecord,
} from "./install-base.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("base paths are the committed install-base dir", () => {
  assert.equal(BASE_DIR_REL, ".playdreams/install-base");
  assert.equal(BASE_MANIFEST_REL, ".playdreams/install-base/manifest.json");
});

test("baseVerdict table", () => {
  assert.equal(baseVerdict({ baseHash: "b", oursHash: "o", theirsHash: "b" }), "keep-local");
  assert.equal(baseVerdict({ baseHash: "b", oursHash: "b", theirsHash: "t" }), "take-upstream");
  assert.equal(baseVerdict({ baseHash: "b", oursHash: "o", theirsHash: "t" }), "merge");
  assert.equal(baseVerdict({ baseHash: null, oursHash: "o", theirsHash: "t" }), "no-base");
});

test("readBaseRecord returns null when nothing was recorded", () => {
  assert.equal(readBaseRecord(makeTempDir("ib-none-")), null);
});

test("readBaseRecord returns null on a corrupt manifest", () => {
  const root = makeTempDir("ib-bad-");
  mkdirSync(join(root, BASE_DIR_REL), { recursive: true });
  writeFileSync(join(root, BASE_MANIFEST_REL), "{nope");
  assert.equal(readBaseRecord(root), null);
});

test("write/read round trip: sorted keys, LF + trailing newline, blobs, prune", () => {
  const root = makeTempDir("ib-rt-");
  const blobs = new Map([
    ["h2", "base two\n"],
    ["h1", "base one\n"],
  ]);
  const files = { "z.md": "h2", "a.md": "h1" };
  writeBaseRecord(root, { version: "1.2.3", commit: "abc", files, blobs });
  const raw = readFileSync(join(root, BASE_MANIFEST_REL), "utf8");
  assert.ok(raw.endsWith("}\n"));
  assert.ok(!raw.includes("\r"));
  assert.ok(raw.indexOf('"a.md"') < raw.indexOf('"z.md"'), "file keys sorted");
  assert.ok(!raw.includes(root.replaceAll("\\", "\\\\")), "no absolute paths");
  const rec = readBaseRecord(root);
  assert.deepEqual(rec, {
    schema: 1,
    version: "1.2.3",
    commit: "abc",
    files: { "a.md": "h1", "z.md": "h2" },
  });
  assert.equal(readBaseBlob(root, "h1"), "base one\n");
  assert.equal(readBaseBlob(root, "h2"), "base two\n");
  assert.equal(readBaseBlob(root, "missing"), null);

  // A second write that no longer references h2 prunes its blob; h1 stays (already on disk).
  const next = { version: "1.2.4", commit: "def", files: { "a.md": "h1" }, blobs: new Map() };
  writeBaseRecord(root, next);
  assert.equal(readBaseBlob(root, "h1"), "base one\n");
  assert.equal(existsSync(join(root, BASE_DIR_REL, "blobs", "h2")), false);
  assert.equal(readBaseRecord(root).version, "1.2.4");
});

test("readBaseBlob refuses path-like hashes", () => {
  const root = makeTempDir("ib-trav-");
  assert.equal(readBaseBlob(root, "../manifest.json"), null);
});

test("recordedScope: managed-hash files and seeds with a hash entry", () => {
  const deps = {
    inManagedHashScope: (rel) => rel.startsWith(".playdreams/"),
    seedHashes: { "CLAUDE.md": ["x"] },
  };
  assert.equal(recordedScope(".playdreams/a.mjs", deps), true);
  assert.equal(recordedScope("CLAUDE.md", deps), true);
  assert.equal(recordedScope("Game/main.gd", deps), false);
  assert.equal(recordedScope("CLAUDE.md", { inManagedHashScope: () => false }), false);
});

test("updateBaseRecord carries an unrelated pending entry + its blob, clears the advanced one", () => {
  const root = makeTempDir("ib-pend-");
  writeBaseRecord(root, {
    version: "1",
    commit: "c",
    files: { "a.md": "ha", "b.md": "hb" },
    blobs: new Map([
      ["pa", "pending a\n"],
      ["pb", "pending b\n"],
    ]),
    pending: { "a.md": "pa", "b.md": "pb" },
  });
  assert.deepEqual(readBaseRecord(root).pending, { "a.md": "pa", "b.md": "pb" });
  updateBaseRecord(root, new Map([["a.md", { hash: "pa", text: null }]]));
  const rec = readBaseRecord(root);
  assert.equal(rec.files["a.md"], "pa");
  assert.deepEqual(rec.pending, { "b.md": "pb" }, "the advanced path's pending entry is cleared");
  assert.equal(readBaseBlob(root, "pb"), "pending b\n", "the unrelated pending blob survives");
  assert.equal(rec.version, "1");
  assert.equal(rec.commit, "c");
  updateBaseRecord(root, new Map([["b.md", { hash: "pb", text: null }]]));
  assert.equal(readBaseRecord(root).pending, undefined, "an empty pending map is not written");
});
