// stash-scope-gate — the unscoped-stash guard, tested for what it actually claims.
//
// THE FALSE-POSITIVE TESTS MATTER MORE THAN THE TRUE-POSITIVE ONES. This gate's deny message
// recommends `git stash push -- <paths>`; if any spelling of that form were blocked, the guard
// would block its own remedy and be worse than nothing. Those cases come first.
//
// The last group is a list of things this gate does NOT stop. They are tests so the boundary is a
// recorded, executable fact rather than a sentence in a header nobody re-reads: if someone later
// "fixes" one of them, the test tells them the boundary they were standing on was command spelling.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { classify, decide, lex, stashInvocation } from "./stash-scope-gate.mjs";

const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const blocks = (command) => decide(bash(command)).block;

// ── the remedy must never be blocked ───────────────────────────────────────────────────────────

test("every scoped spelling the deny message recommends is ALLOWED", () => {
  const scoped = [
    "git stash push -- scripts/board.gd",
    "git stash push -- scripts/board.gd tests/board_test.gd",
    "git stash push -u -- art/tile.png",
    "git stash push -m wip -- scripts/board.gd",
    'git stash push -m "work in progress" -- scripts/board.gd',
    "git stash push scripts/board.gd", // pathspec without the `--`
    "git stash -- scripts/board.gd", // pathspec without `push`
    "git stash push --pathspec-from-file=paths.txt",
    "git stash push --pathspec-from-file paths.txt",
    "git -C /repo stash push -- scripts/board.gd",
    "cd /repo && git stash push -- scripts/board.gd",
    "git   stash   push   --   scripts/board.gd", // whitespace is not meaning
  ];
  for (const c of scoped) assert.equal(blocks(c), false, `must NOT block the remedy: ${c}`);
});

test("the read-only and restore subcommands are ALLOWED (pop is how you recover)", () => {
  for (const c of [
    "git stash list",
    "git stash show --name-only",
    "git stash show -p stash@{0}",
    "git stash pop",
    "git stash apply stash@{1}",
    "git stash drop stash@{0}",
    "git stash clear",
    "git stash branch rescue",
    "git stash --help",
    "git stash -h",
  ])
    assert.equal(blocks(c), false, `must not block: ${c}`);
});

test("a stash mentioned inside a quoted string is not a command", () => {
  // The lexer keeps the quoted span whole, so the `;` inside it never starts a segment.
  assert.equal(blocks('echo "a; git stash; b"'), false);
  assert.equal(blocks("git commit -m 'do not git stash here' -- a.md"), false);
  assert.equal(blocks("grep -rn 'git stash' docs/"), false);
});

test("unrelated commands, other tools and malformed payloads all pass", () => {
  assert.equal(blocks("git status --short"), false);
  assert.equal(blocks("npm test"), false);
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "git stash" } }).block, false);
  assert.equal(decide({ tool_name: "Bash", tool_input: {} }).block, false);
  assert.equal(decide({}).block, false);
  assert.equal(decide(null).block, false);
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: 42 } }).block, false);
});

// ── what is blocked ────────────────────────────────────────────────────────────────────────────

test("the bare stash is BLOCKED, and the reason names the shared tree and the scoped form", () => {
  const d = decide(bash("git stash"));
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(shared tree\)/);
  assert.match(d.reason, /git stash push -- /);
  assert.match(d.reason, /git worktree add/);
  assert.match(d.reason, /`!` prefix/); // the only hatch, and it is a human's
});

test("every unscoped creation form is BLOCKED", () => {
  const unscoped = [
    "git stash",
    "git stash save",
    'git stash save "before the refactor"',
    "git stash push",
    "git stash -u",
    "git stash --include-untracked",
    "git stash -k",
    "git stash --keep-index",
    "git stash -a",
    "git stash -S",
    "git stash -p",
    "git stash -q -u -k",
    "git stash push -u -k",
    "git stash push --",
    "git stash push -- .", // a whole-tree pathspec bounds nothing
    "git stash push -- :/",
    'git stash push -m "wip"', // a message is not a pathspec
    "git stash push --message=wip",
  ];
  for (const c of unscoped) assert.equal(blocks(c), true, `must block: ${c}`);
});

test("BLOCKED through the shapes a command actually arrives in", () => {
  const shapes = [
    "git  stash", // extra whitespace
    "cd /repo && git stash", // a leading cd
    "npm test; git stash", // `;`-chained
    "git status || git stash", // `||`-chained
    "git stash && npm test", // the stash first
    "git -C /repo stash", // -C takes a value, then the subcommand
    "git -C 'C:/projects/studio/playdreams' stash", // quoted, with forward slashes
    "git --git-dir=/repo/.git stash",
    "git -c core.autocrlf=false stash",
    "GIT_DIR=/repo/.git git stash", // a leading env assignment
    "echo $(git stash)", // command substitution
    "/usr/bin/git stash", // an absolute binary path
    "git.exe stash", // Windows spelling
    '"C:\\Program Files\\Git\\bin\\git.exe" stash', // a QUOTED Windows path with a space
    "git stash\n", // a trailing newline
    "npm test\ngit stash", // newline-separated
  ];
  for (const c of shapes) assert.equal(blocks(c), true, `must block: ${c}`);
});

test("one unscoped stash anywhere in a chain blocks the whole call", () => {
  assert.equal(blocks("git stash push -- a.gd && npm test && git stash"), true);
});

// ── the restore advisory (non-blocking) ────────────────────────────────────────────────────────

test("pop/apply return a WARN, never a block, and the warn names the safe restore", () => {
  const d = decide(bash("git stash pop"));
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /WARN \(shared tree\)/);
  assert.match(d.reason, /git checkout stash@\{0\} -- /);
  assert.equal(decide(bash("git stash apply")).warn, true);
  assert.equal(decide(bash("git stash list")).warn, undefined);
});

// ── the pieces, directly ───────────────────────────────────────────────────────────────────────

test("lex keeps a quoted span whole and splits on every separator outside quotes", () => {
  assert.deepEqual(lex('git stash push -m "wip stuff"'), [
    ["git", "stash", "push", "-m", "wip stuff"],
  ]);
  assert.deepEqual(lex("a && b | c ; d"), [["a"], ["b"], ["c"], ["d"]]);
  assert.deepEqual(lex('echo "a; b"'), [["echo", "a; b"]]);
  assert.deepEqual(lex(""), []);
  assert.deepEqual(lex(null), []);
});

test("stashInvocation returns the tokens after `stash`, or null for anything else", () => {
  assert.deepEqual(stashInvocation(["git", "stash", "push", "--", "a.gd"]), ["push", "--", "a.gd"]);
  assert.deepEqual(stashInvocation(["git", "stash"]), []);
  assert.equal(stashInvocation(["git", "status"]), null);
  assert.equal(stashInvocation(["npm", "stash"]), null);
  assert.equal(stashInvocation(["stash"]), null); // no binary
  assert.equal(stashInvocation([]), null);
  assert.equal(stashInvocation(undefined), null);
});

test("classify separates creation from inspection from restoration", () => {
  assert.equal(classify([]), "unscoped");
  assert.equal(classify(["save"]), "unscoped");
  assert.equal(classify(["push", "--", "a.gd"]), "scoped");
  assert.equal(classify(["pop"]), "restore");
  assert.equal(classify(["list"]), "inspect");
});

// ── PROOF THE GATE FIRES END TO END, through the real dispatcher ───────────────────────────────
//
// A predicate proven correct while nothing calls it is a failure mode this repo has hit before.
// These spawn pretool-dispatch.mjs as a REAL child and inspect only what the runtime sees.

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "pretool-dispatch.mjs");

const runDispatcher = (payload) =>
  spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });

test("DISPATCHER: a bare `git stash` is denied — exit 0, the deny JSON alone on stdout", () => {
  const r = runDispatcher(bash("git stash"));
  assert.equal(r.status, 0, "the JSON-deny contract is exit 0, never exit 2");
  assert.notEqual(r.stdout, "", "no deny payload on stdout — the gate did not fire");
  const parsed = JSON.parse(r.stdout);
  assert.equal(r.stdout, JSON.stringify(parsed), "stdout must be exactly one JSON object");
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  assert.match(parsed.hookSpecificOutput.permissionDecisionReason, /BLOCKED \(shared tree\)/);
});

test("DISPATCHER: the scoped form is allowed — exit 0, nothing on stdout", () => {
  const r = runDispatcher(bash("git stash push -- scripts/board.gd"));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "an allow must write nothing to stdout");
});

test("DISPATCHER: `git stash pop` is allowed, with the advisory on STDERR only", () => {
  const r = runDispatcher(bash("git stash pop"));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "an advisory must never contaminate the deny channel");
  assert.match(r.stderr, /WARN \(shared tree\)/);
});

// ── what this gate does NOT stop (recorded, not implied) ───────────────────────────────────────

test("KNOWN GAPS — an alias, an eval, a variable-held binary and a wrapper all pass", () => {
  // None of these SPELLS a segment-leading `git … stash`, which is the only thing this gate sees.
  // It stops the accident, not a determined caller — and no hook of this shape ever could.
  const gaps = [
    "alias gs='git stash'; gs",
    'eval "$STASH_CMD"',
    'bash -c "git stash"', // the inner command is one quoted token
    "$GIT stash",
    "sudo git stash",
    "./scripts/reset-tree.sh", // a wrapper that stashes internally
    "git stash push -- /abs/path/to/repo-root", // an absolute whole-tree pathspec
    // An UNQUOTED binary path containing a space: whitespace is the tokenizer's only word rule, so
    // the first token is `C:\Program`, not a git binary. Quote the path and it IS caught (above).
    "C:\\Program Files\\Git\\bin\\git.exe stash",
  ];
  for (const g of gaps) assert.equal(blocks(g), false, `still passes, by design: ${g}`);
});

test("KNOWN FALSE POSITIVE — a heredoc line that IS exactly a bare stash reads as a command", () => {
  // The lexer has no heredoc awareness, so writing documentation about this very rule can trip it.
  // The window is narrow: only a line whose whole content is an unscoped invocation. Recorded
  // because this false positive is obvious and recoverable, whereas a shell parser would be
  // neither cheap nor honest at this size.
  assert.equal(blocks("cat > doc.md <<EOF\ngit stash\nEOF"), true);
  // Any surrounding prose already saves it — a trailing word reads as a pathspec, and a backticked
  // mention never starts a segment. Both spellings below are how the doctrine actually writes it.
  assert.equal(blocks("cat > doc.md <<EOF\ngit stash is forbidden here\nEOF"), false);
  assert.equal(blocks("cat > doc.md <<EOF\nnever run git stash here\nEOF"), false);
  assert.equal(blocks("cat > doc.md <<EOF\n- never `git stash` on this tree\nEOF"), false);
});

// ── commit advisories (I211): every commit case WARNS, never denies, and names commit-own ──────

const commitDeps = (staged = [], live = 0) => ({
  stagedOutside: (_cwd, mine) => staged.filter((p) => !mine.some((m) => p.startsWith(m))),
  otherLiveSessions: () => live,
});
const commitWarn = (command, deps) => decide(bash(command), deps);

test("COMMIT: -a, a live-session --amend and a foreign-staged pathspec-less commit WARN", () => {
  const cases = [
    ["git commit -a -m wip", commitDeps()],
    ["git commit -am wip", commitDeps()],
    ["git commit --all -m wip", commitDeps()],
    ["cd /repo && git -C /repo commit -qam wip", commitDeps()],
    ["git commit --amend --no-edit", commitDeps([], 2)],
    ['git commit -m "x"', commitDeps(["theirs.gd"])],
    ["git add mine.gd && git commit -m x", commitDeps(["mine.gd", "theirs.gd"])],
  ];
  for (const [c, deps] of cases) {
    const d = commitWarn(c, deps);
    assert.equal(d.block, false, `a commit must never be denied: ${c}`);
    assert.equal(d.warn, true, `must warn: ${c}`);
    assert.match(d.reason, /commit-own/, `the warning names commit-own: ${c}`);
  }
  assert.match(commitWarn("git commit -m x", commitDeps(["theirs.gd"])).reason, /theirs\.gd/);
});

test("COMMIT: the safe spellings pass silently", () => {
  const quiet = [
    ["git commit -m x -- a.gd", commitDeps(["theirs.gd"])], // bounded by a pathspec
    ["git commit -m x a.gd b.gd", commitDeps(["theirs.gd"])],
    ["git commit -m x", commitDeps([])], // nothing foreign staged
    ["git add a.gd && git commit -m x", commitDeps(["a.gd"])],
    ["git commit --amend --no-edit", commitDeps([], 0)], // no other live session
    ['git commit -m "do not -a here" -- a.gd', commitDeps()],
    ["git log --all", commitDeps(["theirs.gd"])],
  ];
  for (const [c, deps] of quiet) {
    const d = commitWarn(c, deps);
    assert.equal(d.block, false, c);
    assert.equal(d.warn, undefined, `must not warn: ${c}`);
  }
});

test("COMMIT: an unscoped stash in the same chain still denies; a broken dep fails open", () => {
  assert.equal(commitWarn("git commit -am x && git stash", commitDeps()).block, true);
  const boom = () => {
    throw new Error("git missing");
  };
  const d = commitWarn("git commit -m x", { stagedOutside: boom, otherLiveSessions: boom });
  assert.equal(d.block, false);
});

test("DISPATCHER: `git commit -a` is allowed with the commit-own advisory on STDERR", () => {
  const r = runDispatcher(bash("git commit -a -m wip"));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "a commit advisory must never be a deny");
  assert.match(r.stderr, /commit-own/);
});
