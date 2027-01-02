import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { planLintVerdict } from "./plan-lint.mjs";
import { cliNotices, gitTrackedFiles, isNoGit } from "./plan-lint-cli.mjs";

const TRACKED_SKIP = "SKIPPED tracked-file check: no git repository — verdict unverifiable";

test("isNoGit: a missing git binary (ENOENT) is no-git", () => {
  assert.equal(isNoGit(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" })), true);
});

test("isNoGit: 'not a git repository' on stderr or message is no-git", () => {
  const stderr = "fatal: not a git repository (or any of the parent directories): .git";
  assert.equal(isNoGit(Object.assign(new Error("Command failed"), { stderr })), true);
  assert.equal(isNoGit(new Error(`Command failed: git ls-files\n${stderr}`)), true);
});

test("isNoGit: any other failure (maxBuffer, corrupt index) is not no-git", () => {
  assert.equal(
    isNoGit(
      Object.assign(new Error("stdout maxBuffer length exceeded"), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      }),
    ),
    false,
  );
  assert.equal(
    isNoGit(Object.assign(new Error("Command failed"), { stderr: "fatal: index file corrupt" })),
    false,
  );
  assert.equal(isNoGit(undefined), false);
});

test("gitTrackedFiles: other git errors rethrow (a partial list would be a false pass)", () => {
  const overflow = () => {
    throw Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    });
  };
  assert.throws(() => gitTrackedFiles(".", overflow), /maxBuffer/);
  const corrupt = () => {
    throw Object.assign(new Error("Command failed"), { stderr: "fatal: index file corrupt" });
  };
  assert.throws(() => gitTrackedFiles(".", corrupt), /Command failed/);
  const noGit = () => {
    throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
  };
  assert.equal(gitTrackedFiles(".", noGit), null);
});

test("gitTrackedFiles: a directory outside any repository returns null, never throws", () => {
  const dir = makeTempDir("plan-lint-nogit-");
  assert.equal(gitTrackedFiles(dir), null);
});

test("no git: the tracked-file check is unverifiable and the CLI names the skip", () => {
  const dir = makeTempDir("plan-lint-nogit-");
  const verdict = planLintVerdict("# Plan\n\nCreate `src/new.mjs`.\n", {
    trackedFiles: gitTrackedFiles(dir),
  });
  assert.equal(verdict.verdict, "unverifiable");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.tracked, "unavailable");
  assert.ok(cliNotices(verdict).includes(TRACKED_SKIP));
});

test("no git: a blocking violation still fails (unverifiable never masks a fail)", () => {
  const plan = "## Out of scope\n- `src/a.mjs` — no citation\n";
  const verdict = planLintVerdict(plan, { trackedFiles: null });
  assert.equal(verdict.verdict, "fail");
});

test("git present: an explicit tracked list is a normal pass with no skip notice", () => {
  const verdict = planLintVerdict("# Plan\n", { trackedFiles: [] });
  assert.equal(verdict.verdict, "pass");
  assert.equal(verdict.tracked, "ran");
  assert.deepEqual(cliNotices(verdict), []);
});
