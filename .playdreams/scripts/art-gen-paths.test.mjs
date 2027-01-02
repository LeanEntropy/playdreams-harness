// safeRepoPath: the one containment check for every art-gen path input. Traversal, absolute and
// cross-drive paths, a link out of the repo, and an --out into harness state or onto a pinned
// identity baseline are all BAD_PATH; an ordinary art path passes.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./art-gen.mjs";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { recordBaseline } from "./jen-character-sheet.mjs";
import { JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const refusedPath = (fn) => assert.throws(fn, (e) => e.code === "BAD_PATH");

test("ordinary repo paths pass, as forward-slash repo-relative", () => {
  const root = makeTempDir("agp-");
  assert.equal(safeRepoPath(root, "art/x.png", "--out", { out: true }), "art/x.png");
  assert.equal(safeRepoPath(root, "art\\ui\\b.png", "--ref"), "art/ui/b.png");
});

test("traversal, absolute, cross-drive and UNC paths are refused", () => {
  const root = makeTempDir("agp-");
  for (const p of [
    "../x.png",
    "art/../../x.png",
    "",
    "/etc/x.png",
    "C:/x.png",
    "D:\\x.png",
    "\\\\host\\share\\x.png",
  ])
    refusedPath(() => safeRepoPath(root, p, "--out"));
  // A repo on one drive and a target on another: relative() answers an absolute path.
  if (process.platform === "win32") {
    const other = root.toUpperCase().startsWith("C:") ? "D:" : "C:";
    refusedPath(() => safeRepoPath(root, `${other}x.png`, "--ref"));
  }
});

test("a symlink or junction leading out of the repo is refused", (t) => {
  const root = makeTempDir("agp-");
  const outside = makeTempDir("agp-outside-");
  writeFileSync(join(outside, "secret.png"), "x");
  try {
    symlinkSync(outside, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  } catch (e) {
    t.skip(`the OS refused a link: ${e.code}`);
    return;
  }
  refusedPath(() => safeRepoPath(root, "link/secret.png", "--ref"));
  refusedPath(() => safeRepoPath(root, "link/new.png", "--out", { out: true }));
  refusedPath(() => safeRepoPath(root, "link", "--ref"));
});

test("--out may not land in harness state, .git, or a pinned identity baseline", () => {
  const root = makeTempDir("agp-");
  for (const p of [
    ".playdreams/var/jen/sprite-studio/plans/x.json",
    ".playdreams/var/art/registry/index.json",
    ".playdreams/var/jen/character-sheet-hero.json",
    ".git/config",
  ])
    refusedPath(() => safeRepoPath(root, p, "--out", { out: true }));
  mkdirSync(join(root, "art", "hero"), { recursive: true });
  writeFileSync(join(root, "art/hero/baseline.png"), "b");
  recordBaseline({ name: "hero", image: "art/hero/baseline.png", brief: "b", root });
  refusedPath(() => safeRepoPath(root, "art/hero/baseline.png", "--out", { out: true }));
  assert.equal(safeRepoPath(root, "art/hero/baseline.png", "--ref"), "art/hero/baseline.png");
});

test("art-gen refuses an --out into the studio store before anything is recorded", async () => {
  const r = jobRig();
  const out = await run(
    [
      "generate",
      "--prompt",
      "p",
      "--model",
      "gpt-image-2.5-flare",
      "--out",
      ".playdreams/var/jen/sprite-studio/images/x.png",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.out.code, "BAD_PATH", JSON.stringify(out.out));
  assert.equal(r.seen.length, 0);
});
