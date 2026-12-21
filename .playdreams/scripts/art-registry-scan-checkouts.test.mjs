// The art scan never walks into other checkouts: the root `.worktrees/` dir and any nested dir
// holding its own `.git` (file or dir) are skipped, so their media is never registered as art.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendEvent, loadIndex } from "./art-registry.mjs";
import { probeMedia } from "./art-registry-media.mjs";
import { listMedia, scanArt } from "./art-registry-scan.mjs";
import { markAsDevRepo } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const png = (fill = 7) => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, fill) });

function put(root, rel, buf) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
}

const SUBDIR = '{"gameDir":"Game","gameDirMode":"subdir"}';
const REPO_ROOT = '{"gameDir":".","gameDirMode":"repo-root"}';

function repo(files = {}, config = SUBDIR) {
  const root = makeTempDir("art-scan-co-");
  put(root, ".playdreams/config.json", Buffer.from(config));
  for (const [rel, buf] of Object.entries(files)) put(root, rel, buf);
  return root;
}

const livePaths = (root) =>
  [...loadIndex(root).records.values()]
    .filter((r) => !r.supersededBy)
    .map((r) => r.file.path)
    .sort();

test("a .worktrees/ tree and a nested checkout (.git file or dir) are never scanned", () => {
  const root = repo({
    "art/a.png": png(1),
    ".git/HEAD": Buffer.from("ref: refs/heads/main\n"),
    ".worktrees/x/art/b.png": png(2),
    ".worktrees/x/.git": Buffer.from("gitdir: ../../.git/worktrees/x\n"),
    "vendor/lib/.git": Buffer.from("gitdir: elsewhere\n"),
    "vendor/lib/art/c.png": png(3),
    "tools/sub/.git/HEAD": Buffer.from("ref: refs/heads/main\n"),
    "tools/sub/d.png": png(4),
    "tools/own/e.png": png(5),
  });
  const r = scanArt(root, { full: true });
  assert.equal(r.complete, true);
  assert.deepEqual(livePaths(root), ["art/a.png", "tools/own/e.png"]);
  assert.deepEqual(listMedia(root), ["art/a.png", "tools/own/e.png"]);
  // A later non-full scan still skips new files inside either nested checkout.
  put(root, "vendor/lib/art/f.png", png(6));
  put(root, "tools/sub/g.png", png(7));
  assert.deepEqual(scanArt(root).added, []);
});

test("a dir that becomes a nested checkout stops being scanned, cached subdirs included", () => {
  const root = repo({ "lib/art/a.png": png(1) });
  scanArt(root, { full: true });
  put(root, "lib/.git", Buffer.from("gitdir: elsewhere\n"));
  put(root, "lib/art/b.png", png(2));
  const r = scanArt(root);
  assert.equal(r.complete, true);
  assert.deepEqual(r.added, []);
});

test("an existing record under .worktrees/ is not re-verified or reported missing", () => {
  const root = repo({ ".worktrees/x/art/a.png": png(1) });
  const abs = join(root, ".worktrees/x/art/a.png");
  appendEvent(root, {
    type: "observed",
    file: { path: ".worktrees/x/art/a.png", ...probeMedia(abs), durationSec: null, members: null },
  });
  nodeFs.rmSync(join(root, ".worktrees"), { recursive: true, force: true });
  const r = scanArt(root, { full: true });
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.added, []);
});

test("many files under .worktrees/ cost the scan nothing: it completes inside the budget", () => {
  const root = repo({ "art/a.png": png(1) });
  for (let w = 0; w < 20; w++)
    for (let d = 0; d < 10; d++)
      for (let f = 0; f < 5; f++) put(root, `.worktrees/w${w}/d${d}/f${f}.png`, png(f));
  // A clock that ticks on every budget check: walking the 200+ worktree dirs would exhaust it.
  let t = 0;
  const r = scanArt(root, { full: true, budgetMs: 50, now: () => t++ });
  assert.equal(r.complete, true);
  assert.deepEqual(livePaths(root), ["art/a.png"]);
});

// Media no game ever ships: other checkouts, dependencies, fixtures/tests, vendored and harness trees.
const NOT_ART = {
  "wt/nested/.git": Buffer.from("gitdir: ../../.git/worktrees/nested\n"),
  "wt/nested/art/a.png": png(1),
  ".claude/worktrees/w1/art/b.png": png(2),
  "node_modules/pkg/c.png": png(3),
  "Game/node_modules/pkg/d.png": png(4),
  "Game/__fixtures__/e.png": png(5),
  "Game/tests/fixtures/f.png": png(6),
  "scripts/test/g.png": png(7),
  "_bmad/gds/h.png": png(8),
  [["harness-dev", "code-templates", "m3", "i.png"].join("/")]: png(9),
  ".playdreams/var/tmp/j.png": png(10),
  ".playdreams/engines/k.png": png(11),
};

for (const [mode, config] of [
  ["subdir", SUBDIR],
  ["repo-root", REPO_ROOT],
])
  test(`${mode}: worktrees, node_modules, fixtures, tests and harness trees are never art`, () => {
    const root = repo(
      {
        ...NOT_ART,
        "Game/art/hero.png": png(20),
        ".playdreams/var/jen/sprite-studio/s.png": png(21),
      },
      config,
    );
    const r = scanArt(root, { full: true });
    assert.equal(r.complete, true);
    const want = [".playdreams/var/jen/sprite-studio/s.png", "Game/art/hero.png"];
    assert.deepEqual(livePaths(root), want);
    assert.deepEqual(listMedia(root), want);
  });

test("in the harness dev repo only docs diagrams and the studio store are art", () => {
  const root = repo(
    {
      ...NOT_ART,
      "docs/arch.svg": Buffer.from("<svg/>"),
      "assets/ui/button.png": png(30),
      ".playdreams/var/jen/sprite-studio/s.png": png(31),
    },
    REPO_ROOT,
  );
  markAsDevRepo(root);
  assert.equal(scanArt(root, { full: true }).complete, true);
  const want = [".playdreams/var/jen/sprite-studio/s.png", "docs/arch.svg"];
  assert.deepEqual(livePaths(root), want);
  assert.deepEqual(listMedia(root), want);
});
