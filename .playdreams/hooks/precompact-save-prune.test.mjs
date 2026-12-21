// /save-context (`precompact-save.mjs --manual`) also prunes overflow already safe in git, and exits
// non-zero when that prune fails; the PreCompact hook path never prunes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PRESERVED_FILE } from "../scripts/lib/overflow-preserved.mjs";
import { overflowRepo } from "../scripts/lib/overflow-repo-fixture.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { MEMORY_OVERFLOW_DIR } from "../scripts/paths.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "precompact-save.mjs");
const N = "2026-09-10.md.overflow.md";
const save = (root) =>
  spawnSync(process.execPath, [SCRIPT, "--manual", "--root", root], {
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });

test("--manual prunes a committed overflow file and prints the audit line", () => {
  const r = overflowRepo();
  r.put(N, "- dropped\n");
  r.commitAll();
  const out = save(r.root);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /\[memory\] pruned 2026-09-10\.md\.overflow\.md/);
  assert.ok(!existsSync(join(r.root, MEMORY_OVERFLOW_DIR, N)));
});

test("--manual exits non-zero when git fails, and keeps the file", () => {
  const root = makeTempDir("pd-save-nogit-");
  mkdirSync(join(root, MEMORY_OVERFLOW_DIR), { recursive: true });
  writeFileSync(join(root, MEMORY_OVERFLOW_DIR, N), "- dropped\n");
  const out = save(root);
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout, /overflow prune FAILED/);
  assert.ok(existsSync(join(root, MEMORY_OVERFLOW_DIR, N)));
});

test("--manual exits non-zero when an audit write fails, and keeps the file", () => {
  const r = overflowRepo();
  r.put(N, "- dropped\n");
  r.commitAll();
  mkdirSync(join(r.root, MEMORY_OVERFLOW_DIR, PRESERVED_FILE)); // the registry write cannot land
  const out = save(r.root);
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout, /overflow prune FAILED: audit write failed/);
  assert.ok(existsSync(join(r.root, MEMORY_OVERFLOW_DIR, N)));
});

// A save that cannot write: a FILE where the memory directory must be makes every mkdir fail.
function unwritable() {
  const root = makeTempDir("pd-save-blocked-");
  mkdirSync(join(root, ".playdreams", "var"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "var", "memory"), "not a directory");
  return root;
}

test("--manual exits non-zero with a fail verdict when the save itself fails", () => {
  const out = save(unwritable());
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout, /Pre-compaction save failed/);
  assert.match(`${out.stdout}${out.stderr}`, /\[X\] FAIL/);
});

test("the PreCompact hook path stays non-blocking when the save fails", () => {
  const out = spawnSync(process.execPath, [SCRIPT, "--root", unwritable()], {
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
    input: "{}",
  });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Pre-compaction save failed/);
});
