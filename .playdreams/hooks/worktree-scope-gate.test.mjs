// worktree-scope-gate — the off-project worktree guard, tested for what it actually claims.
//
// THE FALSE-POSITIVE TESTS MATTER MORE THAN THE TRUE-POSITIVE ONES. This gate's deny message
// recommends an in-project worktree and `git worktree move`; if either were blocked, the guard would
// block its own remedy and be worse than nothing. Those cases come first, together with the
// fail-open branches — this gate is designed to miss rather than to over-block.
//
// The last group is a list of things this gate does NOT stop. They are tests so the boundary is a
// recorded, executable fact rather than a sentence in a header nobody re-reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide,
  destinationArg,
  firstViolation,
  isInside,
  resolveDestination,
  STANDALONE_ENV,
  standaloneRoot,
  worktreeAddInvocation,
} from "./worktree-scope-gate.mjs";

const ROOT = "C:/work/my-game";
// A configured standalone home. Injected explicitly so the developer's own env/config never leaks in.
const STANDALONE_ROOT = "C:/work/standalone";
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const blocks = (command, root = ROOT) =>
  decide(bash(command), { root, standalone: STANDALONE_ROOT }).block;

// ── the legal destinations must never be blocked ───────────────────────────────────────────────

test("a worktree INSIDE the project is ALLOWED, in every spelling", () => {
  const inside = [
    `git worktree add ${ROOT}/.worktrees/feature`,
    `git worktree add ${ROOT}/.worktrees/feature main`,
    `git worktree add -b newbranch ${ROOT}/.worktrees/feature`,
    `git worktree add --detach ${ROOT}/.worktrees/feature`,
    "git worktree add .worktrees/feature", // relative to the project root
    "git worktree add ./.worktrees/feature",
    `git worktree add "${ROOT}/.worktrees/my feature"`, // a quoted path with a space
    "git worktree add C:\\work\\my-game\\.worktrees\\f", // backslashes
    `git -C ${ROOT} worktree add .worktrees/f`,
    `cd ${ROOT} && git worktree add .worktrees/f`,
    `git   worktree   add   --   ${ROOT}/.worktrees/f`, // whitespace and `--` are not meaning
  ];
  for (const c of inside) assert.equal(blocks(c), false, `must NOT block an in-project path: ${c}`);
});

test("the Git-Bash and WSL spellings of an in-project path are ALLOWED", () => {
  // REGRESSION: the gate used to block `/c/projects/…/.worktrees/x` — the destination its own deny
  // message recommends, typed the way the shell it runs under types it.
  assert.equal(blocks("git worktree add /c/work/my-game/.worktrees/f"), false);
  assert.equal(blocks("git worktree add /mnt/c/work/my-game/.worktrees/f"), false);
  assert.equal(blocks("git worktree add /c/work/standalone/scratch"), false, "standalone too");
  assert.equal(
    blocks("git worktree add /c/somewhere/else/wt"),
    true,
    "and a genuinely off-project one still blocks in that spelling",
  );
});

test("the configured standalone home is ALLOWED, and only it", () => {
  assert.equal(blocks(`git worktree add ${STANDALONE_ROOT}/scratch`), false);
  assert.equal(blocks(`git worktree add ${STANDALONE_ROOT}/scratch -b wip`), false);
  assert.equal(blocks(`git worktree add ${STANDALONE_ROOT}`), false, "the root itself counts");
  assert.equal(blocks("git worktree add C:\\work\\standalone\\scratch"), false);
  assert.equal(blocks("git worktree add c:/WORK/Standalone/scratch"), false, "case-insensitive");
});

test("PREFIX BOUNDARY: `…/standalone-other` is NOT inside `…/standalone`", () => {
  assert.equal(blocks("git worktree add C:/work/standalone-other/x"), true);
  assert.equal(blocks("git worktree add C:/work/standalonex/x"), true);
  // …and the same boundary on the project root, which shares the bug class.
  assert.equal(blocks(`git worktree add ${ROOT}-backup/x`), true);
  assert.equal(isInside("C:/work/standalone-other/x", STANDALONE_ROOT), false);
  assert.equal(isInside("C:/work/standalone/x", STANDALONE_ROOT), true);
});

test("NO standalone home is configured by default: only in-project worktrees are legal", () => {
  const d = decide(bash(`git worktree add ${STANDALONE_ROOT}/scratch`), {
    root: ROOT,
    standalone: null,
  });
  assert.equal(d.block, true, "an unconfigured standalone path is just another off-project path");
  assert.match(d.reason, /inside the project/);
  assert.doesNotMatch(d.reason, /deliberately standalone/);
  assert.match(d.reason, new RegExp(STANDALONE_ENV));
  assert.equal(
    decide(bash("git worktree add .worktrees/f"), { root: ROOT, standalone: null }).block,
    false,
  );
});

test("standaloneRoot: env wins over config, and only a non-empty absolute path counts", () => {
  const config = { worktrees: { standaloneRoot: "D:\\wt-home\\" } };
  assert.equal(standaloneRoot({ env: {}, config: null }), null, "no default");
  assert.equal(standaloneRoot({ env: {}, config }), "D:/wt-home");
  assert.equal(standaloneRoot({ env: { [STANDALONE_ENV]: "/srv/wt" }, config }), "/srv/wt");
  assert.equal(standaloneRoot({ env: { [STANDALONE_ENV]: "  " }, config }), "D:/wt-home");
  assert.equal(standaloneRoot({ env: { [STANDALONE_ENV]: "relative/wt" }, config }), null);
  assert.equal(standaloneRoot({ env: {}, config: { worktrees: { standaloneRoot: 7 } } }), null);
});

test("the other worktree subcommands create nothing and are ALLOWED (move is the remedy)", () => {
  for (const c of [
    "git worktree list",
    "git worktree list --porcelain",
    "git worktree move C:/Users/alice/.claude/wt-x C:/work/standalone/wt-x",
    "git worktree remove C:/Users/alice/.claude/wt-x",
    "git worktree prune",
    "git worktree repair",
    "git worktree lock C:/tmp/x",
  ])
    assert.equal(blocks(c), false, `must not block: ${c}`);
});

test("a worktree mentioned inside a quoted string is not a command", () => {
  assert.equal(blocks('echo "a; git worktree add C:/tmp/x; b"'), false);
  assert.equal(blocks("grep -rn 'git worktree add' docs/"), false);
});

test("unrelated commands, other tools and malformed payloads all pass", () => {
  assert.equal(blocks("git status --short"), false);
  assert.equal(blocks("git stash push -- a.gd"), false);
  assert.equal(blocks("npm test"), false);
  assert.equal(blocks("mkdir C:/Users/alice/.claude/wt-x"), false, "only worktree add is in scope");
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "worktree" } }).block, false);
  assert.equal(decide({ tool_name: "Bash", tool_input: {} }).block, false);
  assert.equal(decide({}).block, false);
  assert.equal(decide(null).block, false);
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: 42 } }).block, false);
});

// ── what is blocked ────────────────────────────────────────────────────────────────────────────

test("an off-project worktree is BLOCKED, and the reason names the path and both legal homes", () => {
  const d = decide(bash("git worktree add C:/Users/alice/.claude/worktrees/x"), {
    root: ROOT,
    standalone: STANDALONE_ROOT,
  });
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(worktree scope\)/);
  assert.match(d.reason, /C:\/Users\/alice\/\.claude\/worktrees\/x/, "names the rejected path");
  assert.match(d.reason, /inside the project/);
  assert.match(d.reason, /C:\/work\/standalone/);
  assert.match(d.reason, /git worktree move/); // the remedy for one already created
  assert.match(d.reason, /`!` prefix/); // the only hatch, and it is a human's
});

test("the forbidden locations the rule names are all BLOCKED", () => {
  const outside = [
    "git worktree add C:/Users/alice/.claude/wt-x",
    "git worktree add C:/Users/alice/.claude/worktrees/feature main",
    "git worktree add C:/Users/alice/AppData/Local/Temp/claude/wt",
    "git worktree add /tmp/wt-x",
    "git worktree add C:\\Users\\alice\\.claude\\wt-x", // backslash spelling
    "git worktree add C:/work/other-repo/wt",
    "git worktree add ../outside-the-project", // relative, resolved against the project root
    `git worktree add ${ROOT}/../sibling-wt`, // `..` is collapsed before judging
  ];
  for (const c of outside) assert.equal(blocks(c), true, `must block: ${c}`);
});

test("BLOCKED through the shapes a command actually arrives in", () => {
  const shapes = [
    "git worktree add -b newbranch C:/Users/alice/.claude/wt-x", // -b's value is not the dest
    "git worktree add -B newbranch C:/Users/alice/.claude/wt-x",
    "git worktree add --detach C:/Users/alice/.claude/wt-x",
    "git worktree add --force --no-checkout C:/Users/alice/.claude/wt-x",
    "git worktree add --lock --reason C:/in/project C:/Users/alice/.claude/wt-x", // --reason's value
    "git worktree add -- C:/Users/alice/.claude/wt-x", // an explicit end-of-options
    "git  worktree   add   C:/Users/alice/.claude/wt-x", // extra whitespace
    'git worktree add "C:/Users/alice/.claude/wt x"', // a quoted path with a space
    "git -C C:/some/repo worktree add C:/Users/alice/.claude/wt-x",
    "cd C:/some/repo && git worktree add C:/Users/alice/.claude/wt-x",
    "cd /tmp && git worktree add wt-x", // relative, resolved against the cd
    "npm test; git worktree add C:/tmp/wt", // `;`-chained
    "git status || git worktree add C:/tmp/wt", // `||`-chained
    "git worktree add C:/tmp/wt && npm test", // the add first
    "GIT_DIR=/repo/.git git worktree add /tmp/wt", // a leading env assignment
    "/usr/bin/git worktree add /tmp/wt", // an absolute binary path
    "git.exe worktree add C:/tmp/wt", // Windows spelling
    '"C:\\Program Files\\Git\\bin\\git.exe" worktree add C:/tmp/wt', // a QUOTED path with a space
    "npm test\ngit worktree add C:/tmp/wt", // newline-separated
  ];
  for (const c of shapes) assert.equal(blocks(c), true, `must block: ${c}`);
});

test("one off-project add anywhere in a chain blocks the whole call", () => {
  assert.equal(blocks(`git worktree add ${ROOT}/.worktrees/a && git worktree add /tmp/b`), true);
});

test("the project root comes from the payload cwd / HARNESS_PROJECT_DIR when no root is injected", () => {
  const payload = { ...bash("git worktree add /tmp/wt"), cwd: "C:/work/some-game" };
  assert.equal(decide(payload).block, true);
  assert.equal(decide({ ...payload, tool_input: { command: "git worktree add wt" } }).block, false);
});

// ── the fail-open branches, which are the design and not an accident ───────────────────────────

test("FAIL OPEN: anything the gate cannot read confidently is ALLOWED", () => {
  const open = [
    "git worktree add $WT_DIR", // a shell expansion
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the `${…}` is the shell expansion under test
    "git worktree add ${HOME}/wt",
    "git worktree add %TEMP%/wt", // a cmd expansion
    "git worktree add ~/wt", // a home reference
    "git worktree add", // no destination at all — git rejects it itself
    "git worktree add --detach", // options only
    "cd $SOMEWHERE && git worktree add wt", // a relative dest on an unknowable base
    "git -C $REPO worktree add wt",
    "git worktree add -b topic", // `-b`'s value consumed, nothing left
  ];
  for (const c of open) assert.equal(blocks(c), false, `must fail OPEN: ${c}`);
});

test("FAIL OPEN: an unusable project root disables the gate rather than blocking everything", () => {
  assert.equal(blocks("git worktree add /tmp/wt", "not-an-absolute-path"), false);
});

// ── the pieces, directly ───────────────────────────────────────────────────────────────────────

test("worktreeAddInvocation isolates `add` and captures `-C`", () => {
  assert.deepEqual(worktreeAddInvocation(["git", "worktree", "add", "wt"]), {
    chdir: null,
    args: ["wt"],
  });
  assert.deepEqual(worktreeAddInvocation(["git", "-C", "/repo", "worktree", "add", "wt"]), {
    chdir: "/repo",
    args: ["wt"],
  });
  assert.equal(worktreeAddInvocation(["git", "worktree", "list"]), null);
  assert.equal(worktreeAddInvocation(["git", "worktree"]), null);
  assert.equal(worktreeAddInvocation(["git", "status"]), null);
  assert.equal(worktreeAddInvocation(["npm", "worktree", "add", "x"]), null);
  assert.equal(worktreeAddInvocation(["worktree", "add", "x"]), null); // no binary
  assert.equal(worktreeAddInvocation([]), null);
  assert.equal(worktreeAddInvocation(undefined), null);
});

test("destinationArg skips option values and honours `--`", () => {
  assert.equal(destinationArg(["wt", "main"]), "wt");
  assert.equal(destinationArg(["-b", "topic", "wt"]), "wt");
  assert.equal(destinationArg(["--detach", "--force", "wt"]), "wt");
  assert.equal(destinationArg(["--reason", "why", "wt"]), "wt");
  assert.equal(destinationArg(["--", "wt"]), "wt");
  assert.equal(destinationArg([]), null);
  assert.equal(destinationArg(["--detach"]), null);
  assert.equal(destinationArg(undefined), null);
});

test("resolveDestination normalizes slashes, collapses `..`, and refuses expansions", () => {
  assert.equal(resolveDestination("C:\\a\\b\\", "C:/root"), "C:/a/b");
  assert.equal(resolveDestination("wt", "C:/root"), "C:/root/wt");
  assert.equal(resolveDestination("../wt", "C:/root/sub"), "C:/root/wt");
  assert.equal(resolveDestination("/abs/wt", "C:/root"), "/abs/wt");
  assert.equal(resolveDestination("$X", "C:/root"), null);
  assert.equal(resolveDestination("wt", null), null);
  assert.equal(resolveDestination("wt", "relative-base"), null);
  assert.equal(resolveDestination("", "C:/root"), null);
});

test("isInside is case-insensitive, slash-agnostic and separator-bounded", () => {
  assert.equal(isInside("C:\\Root\\a", "c:/root"), true);
  assert.equal(isInside("C:/root", "C:/root"), true);
  assert.equal(isInside("C:/root/", "C:/root"), true);
  assert.equal(isInside("C:/rootx", "C:/root"), false);
  assert.equal(isInside("C:/ro", "C:/root"), false);
  assert.equal(isInside(null, "C:/root"), false);
  assert.equal(isInside("C:/root/a", null), false);
});

test("firstViolation returns the resolved offending path, not the spelling", () => {
  assert.equal(firstViolation("git worktree add ..\\wt", "C:/root/proj"), "C:/root/wt");
  assert.equal(firstViolation(`git worktree add ${ROOT}/.worktrees/a`, ROOT), null);
});

// ── PROOF THE GATE FIRES END TO END, through the real dispatcher ───────────────────────────────
//
// A predicate proven correct while nothing calls it is a failure mode this repo has hit before.
// These spawn pretool-dispatch.mjs as a REAL child and inspect only what the runtime sees.

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "pretool-dispatch.mjs");

const runDispatcher = (payload, standalone = null) => {
  const env = { ...process.env, HARNESS_PROJECT_DIR: ROOT };
  delete env[STANDALONE_ENV];
  if (standalone) env[STANDALONE_ENV] = standalone;
  return spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
};

test("DISPATCHER: an off-project worktree is denied — exit 0, the deny JSON alone on stdout", () => {
  const r = runDispatcher({ ...bash("git worktree add C:/Users/alice/.claude/wt-x"), cwd: ROOT });
  assert.equal(r.status, 0, "the JSON-deny contract is exit 0, never exit 2");
  assert.notEqual(r.stdout, "", "no deny payload on stdout — the gate did not fire");
  const parsed = JSON.parse(r.stdout);
  assert.equal(r.stdout, JSON.stringify(parsed), "stdout must be exactly one JSON object");
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  assert.match(parsed.hookSpecificOutput.permissionDecisionReason, /BLOCKED \(worktree scope\)/);
});

test("DISPATCHER: an in-project worktree is allowed — exit 0, nothing on stdout", () => {
  const r = runDispatcher({ ...bash(`git worktree add ${ROOT}/.worktrees/f`), cwd: ROOT });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "an allow must write nothing to stdout");
});

test("DISPATCHER: a standalone home configured via the env var is allowed", () => {
  const payload = { ...bash(`git worktree add ${STANDALONE_ROOT}/wt`), cwd: ROOT };
  const r = runDispatcher(payload, STANDALONE_ROOT);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.notEqual(runDispatcher(payload).stdout, "", "and denied when it is not configured");
});

// ── what this gate does NOT stop (recorded, not implied) ───────────────────────────────────────

test("KNOWN GAPS — an alias, an eval, a variable-held binary and a wrapper all pass", () => {
  // None of these SPELLS a segment-leading `git … worktree add`, which is the only thing this gate
  // sees. It stops the accident, not a determined caller — and no hook of this shape ever could.
  const gaps = [
    "alias wt='git worktree add'; wt /tmp/x",
    'eval "$WT_CMD"',
    'bash -c "git worktree add /tmp/x"', // the inner command is one quoted token
    "$GIT worktree add /tmp/x",
    "sudo git worktree add /tmp/x",
    "./scripts/make-worktree.sh", // a wrapper that adds one internally
    // An UNQUOTED binary path containing a space: whitespace is the tokenizer's only word rule, so
    // the first token is `C:\Program`, not a git binary. Quote the path and it IS caught (above).
    "C:\\Program Files\\Git\\bin\\git.exe worktree add /tmp/x",
    // A symlink/junction inside the project pointing elsewhere: the gate judges the WRITTEN path
    // and never touches the filesystem, on purpose — a PreToolUse hook that stats paths is slower
    // and still wrong whenever the path does not exist yet, which is always for `worktree add`.
    `git worktree add ${ROOT}/.worktrees/link-to-temp`,
  ];
  for (const g of gaps) assert.equal(blocks(g), false, `still passes, by design: ${g}`);
});
