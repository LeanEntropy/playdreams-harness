import assert from "node:assert/strict";
import { test } from "node:test";
import { harnessRoot, normalizeDrivePath } from "./repo-root.mjs";

// ── normalizeDrivePath ─────────────────────────────────────────────────────────────────────────

test("a Git-Bash absolute path becomes its Windows spelling", () => {
  assert.equal(normalizeDrivePath("/c/projects/studio/harness"), "C:/projects/studio/harness");
  assert.equal(normalizeDrivePath("/C/projects"), "C:/projects");
  assert.equal(normalizeDrivePath("/d"), "D:/");
});

test("a WSL /mnt path becomes its Windows spelling", () => {
  assert.equal(normalizeDrivePath("/mnt/c/projects/studio/harness"), "C:/projects/studio/harness");
  assert.equal(normalizeDrivePath("/mnt/e"), "E:/");
});

test("backslashes fold and repeated separators collapse", () => {
  assert.equal(normalizeDrivePath("C:\\projects\\studio"), "C:/projects/studio");
  assert.equal(normalizeDrivePath("C:\\\\projects//studio"), "C:/projects/studio");
  assert.equal(normalizeDrivePath("\\c\\projects"), "C:/projects");
});

test("an ordinary POSIX path is untouched — the rewrite needs a ONE-letter first segment", () => {
  for (const p of ["/usr/bin", "/home/user/projects", "/opt/x", "/mnt/data/x", "/"])
    assert.equal(normalizeDrivePath(p), p, p);
});

test("a Windows path already in Windows form is a no-op", () => {
  assert.equal(normalizeDrivePath("C:/projects/studio"), "C:/projects/studio");
  assert.equal(normalizeDrivePath("c:/projects"), "c:/projects");
});

// ── harnessRoot ────────────────────────────────────────────────────────────────────────────────

const git = (answer) => () => answer;

test("a linked worktree resolves to the MAIN checkout, not the worktree", () => {
  const main = "C:/projects/studio/harness";
  assert.equal(
    harnessRoot(`${main}/.worktrees/feature`, { runGit: git(`${main}/.git\n`) }),
    main,
    "the common dir names the main checkout's .git",
  );
});

test("a Git-Bash-shaped answer is normalized to the Windows spelling", () => {
  assert.equal(
    harnessRoot("/c/projects/studio/harness", { runGit: git("/c/projects/studio/harness/.git\n") }),
    "C:/projects/studio/harness",
  );
  assert.equal(
    harnessRoot("/mnt/c/projects/studio/harness", {
      runGit: git("/mnt/c/projects/studio/harness/.git"),
    }),
    "C:/projects/studio/harness",
  );
});

test("the relative `.git` git prints at the top of a checkout resolves against cwd", () => {
  const cwd = process.cwd();
  assert.equal(harnessRoot(cwd, { runGit: git(".git\n") }), normalizeDrivePath(cwd));
});

test("no git, or any error at all, falls back to cwd — this must never kill a command", () => {
  const cwd = "C:/projects/studio/harness/sub";
  const throws = () => {
    throw new Error("git: command not found");
  };
  assert.equal(harnessRoot(cwd, { runGit: throws }), cwd);
  assert.equal(harnessRoot(cwd, { runGit: git("") }), cwd, "an empty answer is not an answer");
  assert.equal(harnessRoot(cwd, { runGit: git(null) }), cwd);
});

test("a bare repository is its own root — there is no worktree above it", () => {
  assert.equal(
    harnessRoot("/tmp", { runGit: git("/srv/repos/harness.git") }),
    "/srv/repos/harness.git",
  );
});

test("the real repository answers with a directory that contains .playdreams", async () => {
  const { existsSync } = await import("node:fs");
  const root = harnessRoot(process.cwd());
  assert.ok(
    existsSync(`${root}/.playdreams`) || !existsSync(`${process.cwd()}/.playdreams`),
    `harnessRoot() returned ${root}, which holds no .playdreams`,
  );
});
