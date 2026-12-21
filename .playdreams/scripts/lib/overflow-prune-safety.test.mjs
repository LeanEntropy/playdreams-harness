// The prune never deletes bytes it did not prove: a bounded write can REPLACE an overflow record at
// any moment (memory-write.mjs), and every audit write must land before anything is deleted.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MEMORY_OVERFLOW_DIR } from "../paths.mjs";
import { defaultRunGit } from "./overflow-git.mjs";
import { PRESERVED_FILE, PRUNED_LOG } from "./overflow-preserved.mjs";
import { pruneOverflow } from "./overflow-prune.mjs";
import { overflowRepo } from "./overflow-repo-fixture.mjs";

const N = "2026-09-10.md.overflow.md";
const NOW = () => new Date("2026-09-24T10:00:00Z");

function committed() {
  const r = overflowRepo();
  r.put(N, "- proven\n");
  r.commitAll();
  const dir = join(r.root, MEMORY_OVERFLOW_DIR);
  return { r, dir, orig: join(dir, N) };
}
const names = (dir) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".md"))
    .sort();
// fsLike whose rename of the overflow file runs `before`/`after` around the real rename.
const aroundRename = (orig, { before = () => {}, after = () => {} }) => ({
  ...nodeFs,
  renameSync: (from, to) => {
    if (from !== orig) return nodeFs.renameSync(from, to);
    before();
    nodeFs.renameSync(from, to);
    after();
  },
});

test("a replacement that lands before the quarantine is kept", () => {
  const { r, dir, orig } = committed();
  const fsLike = aroundRename(orig, {
    before: () => writeFileSync(orig, "- NEW uncommitted drop\n"),
  });
  const res = pruneOverflow(r.root, { now: NOW, fsLike });
  assert.deepEqual(res.kept, [{ name: N, reason: "replaced after the evidence was taken" }]);
  assert.equal(readFileSync(orig, "utf8"), "- NEW uncommitted drop\n");
  assert.deepEqual(names(dir), [N], "no quarantine file left behind");
});

test("a replacement that lands after the quarantine survives; the proven bytes go", () => {
  const { r, dir, orig } = committed();
  const fsLike = aroundRename(orig, { after: () => writeFileSync(orig, "- NEW drop\n") });
  const res = pruneOverflow(r.root, { now: NOW, fsLike });
  assert.deepEqual(
    res.pruned.map((p) => p.name),
    [N],
  );
  assert.equal(readFileSync(orig, "utf8"), "- NEW drop\n");
  assert.deepEqual(names(dir), [N]);
});

test("restoring never replaces a newer file: both versions stay visible", () => {
  const { r, dir, orig } = committed();
  const fsLike = aroundRename(orig, {
    before: () => writeFileSync(orig, "- B1\n"),
    after: () => writeFileSync(orig, "- B2\n"),
  });
  pruneOverflow(r.root, { now: NOW, fsLike });
  const texts = names(dir)
    .map((n) => readFileSync(join(dir, n), "utf8"))
    .sort();
  assert.deepEqual(texts, ["- B1\n", "- B2\n"]);
  assert.ok(names(dir).every((n) => !n.startsWith(".pruning.")));
});

const throwOn = (target) => ({
  ...nodeFs,
  writeFileSync: (p, ...a) => {
    if (String(p).startsWith(target)) throw new Error("simulated EACCES");
    return nodeFs.writeFileSync(p, ...a);
  },
});

test("each audit write failing on its own: every overflow file remains", () => {
  const cases = {
    registry: (dir) => ({ fsLike: throwOn(join(dir, PRESERVED_FILE)) }),
    "daily log": () => ({
      appendDaily: () => {
        throw new Error("simulated EACCES");
      },
    }),
    "daily line missing": () => ({ appendDaily: () => {} }),
    jsonl: (dir) => ({ fsLike: throwOn(join(dir, PRUNED_LOG)) }),
  };
  for (const [label, opts] of Object.entries(cases)) {
    const { r, dir } = committed();
    r.put("b.md.overflow.md", "- also proven\n");
    r.commitAll();
    const res = pruneOverflow(r.root, { now: NOW, ...opts(dir) });
    assert.match(res.error, /audit write failed/, label);
    assert.deepEqual(res.pruned, [], label);
    assert.deepEqual(names(dir), [N, "b.md.overflow.md"], label);
  }
});

test("a quarantine left by a killed run is restored first, then proven and pruned", () => {
  const { r, dir, orig } = committed();
  nodeFs.renameSync(orig, join(dir, `.pruning.k1ll3d.${N}`));
  const res = pruneOverflow(r.root, { now: NOW });
  assert.match(res.notes[0], /restored 2026-09-10\.md\.overflow\.md/);
  assert.deepEqual(
    res.pruned.map((p) => p.name),
    [N],
  );
  assert.deepEqual(names(dir), []);
});

test("a blob git cannot read at delete time is kept, un-audited, with the quarantine restored", () => {
  const { r, dir, orig } = committed();
  const real = defaultRunGit(r.root);
  const runGit = (args, o) =>
    args[0] === "cat-file" && args.includes("--batch-check")
      ? Buffer.from(`${o.input.trim()} missing\n`)
      : real(args, o);
  const res = pruneOverflow(r.root, { now: NOW, runGit });
  assert.deepEqual(res.pruned, []);
  assert.match(res.error, /not readable from git/);
  assert.equal(readFileSync(orig, "utf8"), "- proven\n", "back under its own name");
  assert.deepEqual(names(dir), [N]);
  assert.ok(!existsSync(join(dir, PRUNED_LOG)), "no prune recorded");
  assert.ok(!existsSync(join(dir, PRESERVED_FILE)), "not registered as preserved");
});
