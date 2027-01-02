// The registry fold under git's union merge (plan 2026-11-18 §9.5.5, Task 14): the same lines fold
// to the same records in either order (a relinked/enriched line or a successor may precede the
// birth it names), a merge that rewrites bytes before the stored offset forces a refold, and a
// birth that arrives twice (adopted in canonical, then merged in from the worktree) folds to one.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { appendEvent, foldEvents, loadIndex, registryPaths } from "./art-registry.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (c) => c.repeat(64);
const at = (n) => `2026-11-18T00:00:${String(n).padStart(2, "0")}.000Z`;
const born = (artId, path, s, n, extra = {}) => ({
  v: 1,
  type: "created",
  artId,
  origin: "generated",
  file: { path, sha256: s },
  at: at(n),
  ...extra,
});
const sorted = (m) => [...m.values()].sort((a, b) => (a.artId < b.artId ? -1 : 1));

test("a union-merged log folds the same in either order", () => {
  const base = [born("a-base", "art/base.png", sha("0"), 1)];
  // Ours: a record, its relink, and a successor of the shared base record.
  const ours = [
    born("a-o1", "art/o.png", sha("1"), 2),
    { v: 1, type: "relinked", artId: "a-o1", file: { path: "art/o2.png" }, at: at(3) },
    born("a-o2", "art/base.png", sha("2"), 4, { supersedes: "a-base" }),
  ];
  // Theirs: an enrichment that reaches canonical BEFORE its birth, and a later successor.
  const theirs = [
    { v: 1, type: "enriched", artId: "a-t1", fields: { label: "late" }, at: at(6) },
    born("a-t1", "art/t.png", sha("3"), 5),
    born("a-t2", "art/base.png", sha("4"), 7, { supersedes: "a-base" }),
  ];
  const one = foldEvents([...base, ...ours, ...theirs]);
  const two = foldEvents([...base, ...theirs, ...ours]);
  assert.deepEqual(sorted(one), sorted(two));
  assert.equal(one.get("a-t1").label, "late", "an enrichment that preceded its birth applies");
  assert.equal(one.get("a-o1").file.path, "art/o2.png");
  assert.equal(one.get("a-base").supersededBy, "a-t2", "the latest successor, whatever the order");
});

test("the index refolds when bytes before its stored offset change", () => {
  const root = makeTempDir("art-fold-");
  // Enough lines that the offset sits past the 4 KB head the old check covered.
  for (let i = 0; i < 40; i++)
    appendEvent(root, {
      type: "created",
      artId: `a-${String(i).padStart(3, "0")}`,
      origin: "generated",
      file: { path: `art/f${i}.png`, sha256: sha("a") },
      label: `label-${String(i).padStart(3, "0")}-${"x".repeat(80)}`,
    });
  const first = loadIndex(root);
  assert.ok(first.offset > 8192);
  assert.equal(first.records.get("a-039").label.startsWith("label-039"), true);
  // A merge rewrites the last line in place (same length), past the head and before the offset.
  const p = registryPaths(root).events;
  writeFileSync(p, readFileSync(p, "utf8").replace("label-039-", "label-ZZZ-"));
  const again = loadIndex(root);
  assert.equal(again.folded, 40, "every line folded again");
  assert.equal(again.records.get("a-039").label.startsWith("label-ZZZ"), true);
  assert.equal(loadIndex(root).folded, 0, "and the refreshed index is reused afterwards");
});

test("a birth that arrives again with a later git merge folds to one record", () => {
  const root = makeTempDir("art-fold-dup-");
  const adopted = born("a-x", "art/hero.png", sha("5"), 1, { supersedes: "a-old" });
  appendEvent(root, born("a-old", "art/hero.png", sha("6"), 0));
  appendEvent(root, adopted);
  const before = loadIndex(root).records;
  // The worktree's own line for the same record, union-merged in later.
  const theirs = { ...born("a-x", "art/hero.png", sha("5"), 1), label: "worktree copy" };
  appendFileSync(registryPaths(root).events, `${JSON.stringify(theirs)}\n`);
  const after = loadIndex(root).records;
  assert.equal(after.size, before.size);
  assert.equal(after.get("a-x").label, null, "the first birth stands");
  assert.equal(after.get("a-old").supersededBy, "a-x");
});
