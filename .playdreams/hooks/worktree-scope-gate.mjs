/**
 * PreToolUse: a git worktree may not be created OUTSIDE the project directory.
 *
 * THE HAZARD. A worktree is a second checkout of this repo, and where it lands decides whether the
 * work inside it is ever seen again. Placed under `~/.claude/…`, in the OS temp dir, or
 * anywhere else off the project, it becomes an invisible second copy of the tree: the director's
 * editor never opens it, `git status` in the project shows nothing, the session's own hooks resolve
 * a DIFFERENT harness root than the files being edited (the incoherence hook-coherence.mjs exists to
 * report), and a temp-dir worktree is one reboot away from being deleted with its commits in it.
 * Nothing errors — the work simply happens somewhere nobody looks.
 *
 * THE RULE, as the director states it: a worktree must never be created outside the project
 * directory the session was initiated in. Legal destinations:
 *   1. INSIDE the originating project (the default — it travels with the repo the session opened), or,
 *      from a worktree or a subfolder, in the main checkout's own `.worktrees` folder;
 *   2. OPTIONALLY, under a configured standalone root — the sanctioned home for a deliberately
 *      STANDALONE worktree. Set by the env var PLAYDREAMS_STANDALONE_WORKTREE_ROOT or the
 *      `worktrees.standaloneRoot` key in .playdreams/config.json (env wins). Unset — the shipped
 *      default — means there is no standalone home and only option 1 is legal.
 *
 * WHY A HOOK AND NOT A SENTENCE. "Is this destination inside the project root" is decidable from the
 * command text plus one env var, so it belongs in code — Non-negotiable #8. The sibling gate
 * (stash-scope-gate.mjs) makes the same argument for the same shared tree through a different verb,
 * and this gate is built to its shape: same lexer, same deny contract, same no-escape-hatch stance.
 *
 * FAIL OPEN, DELIBERATELY. Anything this gate cannot read CONFIDENTLY is allowed: a command that is
 * not clearly a `git worktree add`, a destination it cannot find, a destination carrying a shell
 * expansion (`$WT`, `%TEMP%`, `~`), or a `cd` to a directory it cannot resolve. A gate that blocks
 * legitimate work is worse than one that misses an edge case — the blocked case costs the director a
 * round trip on work they asked for, the missed case costs a misplaced directory a `git worktree
 * move` fixes. Every fail-open branch below says which one it is.
 *
 * MATCHER SCOPE. It inspects command SPELLING and is deliberately not a shell parser — the same
 * known misses stash-scope-gate records (aliases, `eval`, a variable-held binary, a wrapper script)
 * apply here unchanged, because it reuses that gate's lexer.
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Never throws.
 */

import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { mainCheckoutRootFs } from "../scripts/lib/env-worktree.mjs";
import { readConfig } from "../scripts/lib/game-dir-config.mjs";
import { normalizeDrivePath } from "../scripts/lib/repo-root.mjs";
import { lex } from "./stash-scope-gate.mjs";

// The optional sanctioned home for a worktree deliberately kept outside its originating project.
// Named, never inferred, and machine-specific — so it is configuration with NO default: the env var
// first, then `worktrees.standaloneRoot` in .playdreams/config.json. Anything that is not a
// non-empty absolute path reads as unset (null), which disables legal option 2.
export const STANDALONE_ENV = "PLAYDREAMS_STANDALONE_WORKTREE_ROOT";

export function standaloneRoot({ env = process.env, config = null } = {}) {
  for (const v of [env?.[STANDALONE_ENV], config?.worktrees?.standaloneRoot]) {
    if (typeof v !== "string" || !v.trim()) continue;
    const p = normalizeSlashes(v.trim());
    return isAbsolutePath(p) ? p : null;
  }
  return null;
}

// `git`, `git.exe`, or any path ending in either — quotes already removed by the lexer, so
// `"C:\Program Files\Git\bin\git.exe"` is recognized too.
function isGitBinary(token) {
  const t = String(token).toLowerCase().replaceAll("\\", "/");
  const leaf = t.slice(t.lastIndexOf("/") + 1);
  return leaf === "git" || leaf === "git.exe";
}

// Git's own global options, before the subcommand. These take a SEPARATE value token (the `--x=y`
// form is self-contained and needs no skip). `-C` is singled out at the call site: its value is the
// directory the command runs in, which is exactly what a relative destination resolves against.
const GIT_OPTS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--super-prefix",
  "--config-env",
]);

// Options of `git worktree add` that take a SEPARATE value token — skipping their value is what
// keeps `-b newbranch <path>` from reading `newbranch` as the destination.
const ADD_OPTS_WITH_VALUE = new Set(["-b", "-B", "--reason"]);

/**
 * If these tokens are a `git … worktree add …` invocation, return
 * `{ chdir, args }` — `chdir` is the `-C <dir>` value (or null), `args` the tokens after `add`.
 * Anything else returns null.
 *
 * Catches: arbitrary whitespace, leading `VAR=value` assignments, git global options including
 * `git -C <dir> worktree add`, and a quoted or absolute path to the git binary. The other worktree
 * subcommands (`list`, `remove`, `prune`, `move`, `lock`, `unlock`, `repair`) create nothing and
 * return null here — `move` in particular is the REMEDY this gate's deny message recommends.
 */
export function worktreeAddInvocation(tokens) {
  const t = Array.isArray(tokens) ? tokens : [];
  let i = 0;
  let chdir = null;
  while (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++; // FOO=bar git …
  if (i >= t.length || !isGitBinary(t[i])) return null;
  i++;
  while (i < t.length && t[i].startsWith("-")) {
    const opt = t[i];
    i++;
    if (opt.includes("=")) continue; // self-contained `--git-dir=…`
    if (GIT_OPTS_WITH_VALUE.has(opt)) {
      if (opt === "-C") chdir = t[i] ?? null;
      i++; // consume its value
    }
  }
  if (t[i] !== "worktree" || t[i + 1] !== "add") return null;
  return { chdir, args: t.slice(i + 2) };
}

/**
 * The destination operand of `git worktree add`: the first NON-option token, with `-b`/`-B`/
 * `--reason` values skipped and `--` honoured as end-of-options.
 *
 * Returns null when there is no operand at all — FAIL OPEN: a malformed invocation git itself will
 * reject is not this gate's business.
 */
export function destinationArg(args) {
  const t = (args ?? []).filter((s) => s !== "");
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok === "--") return t[i + 1] ?? null; // everything after `--` is an operand
    if (ADD_OPTS_WITH_VALUE.has(tok)) {
      i++; // the branch name / lock reason is not the destination
      continue;
    }
    if (tok.startsWith("-")) continue; // -f --detach --no-checkout --lock -q --orphan …
    return tok; // the first operand IS the path; the optional second is a commit-ish
  }
  return null;
}

// A path this gate must not pretend to understand: a shell/CMD expansion or a `~` home reference
// resolves at runtime to something the hook cannot see. FAIL OPEN on all of them.
const UNRESOLVABLE = /[$`~]|%[^%]+%/;

// Slash direction is spelling, not meaning — and neither is DRIVE spelling. Fold to `/`, collapse
// runs, rewrite the Git-Bash/WSL drive forms (`/c/…`, `/mnt/c/…`) to `C:/…`, and drop a trailing
// separator (but never the one in a drive root or a POSIX root).
//
// The drive fold is not cosmetic: without it this gate BLOCKED `/c/projects/…/.worktrees/x` — the
// exact destination its own deny message recommends, spelled the way a Git-Bash shell spells it.
function normalizeSlashes(p) {
  const s = normalizeDrivePath(p);
  return s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s) ? s.slice(0, -1) : s;
}

function isAbsolutePath(p) {
  return /^[A-Za-z]:\//.test(p) || p.startsWith("/");
}

// `.` and `..` folded away textually. Node's path.resolve is deliberately NOT used: it changes
// meaning with the HOST platform, so a Windows-shaped path would be treated as relative on Linux
// and this gate's verdict would depend on where the tests happen to run.
function collapse(p) {
  const abs = isAbsolutePath(p);
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? "";
  const body = p.slice(drive.length);
  const out = [];
  for (const part of body.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  const joined = out.join("/");
  if (drive) return `${drive}/${joined}`;
  return abs ? `/${joined}` : joined;
}

/** Resolve `dest` against `cwd`. Returns null when it cannot be resolved — FAIL OPEN. */
export function resolveDestination(dest, cwd) {
  if (!dest || UNRESOLVABLE.test(dest)) return null;
  const d = normalizeSlashes(dest);
  if (isAbsolutePath(d)) return collapse(d);
  if (!cwd) return null; // relative path with no knowable base
  const base = normalizeSlashes(cwd);
  if (!isAbsolutePath(base)) return null;
  return collapse(`${base}/${d}`);
}

/**
 * Is `child` at or beneath `parent`? Case-insensitive (Windows), and separator-bounded so
 * `C:/work/standalone-other` is NOT inside `C:/work/standalone`.
 */
export function isInside(child, parent) {
  if (!child || !parent) return false;
  const c = normalizeSlashes(child).toLowerCase();
  const p = normalizeSlashes(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith("/") ? p : `${p}/`);
}

/**
 * Walk the segments in order, tracking the effective cwd through leading `cd` commands, and return
 * the first blocked destination (or null).
 *
 * A `cd` whose target this gate cannot resolve sets the cwd to null, which makes every later
 * RELATIVE destination fail open — the honest answer when the base is unknown.
 */
export function firstViolation(cmd, projectRoot, standalone = null, main = projectRoot) {
  let cwd = projectRoot ? normalizeSlashes(projectRoot) : null;
  for (const segment of lex(cmd)) {
    const inv = worktreeAddInvocation(segment);
    if (inv === null) {
      if (segment[0] === "cd") cwd = resolveDestination(segment[1], cwd);
      continue;
    }
    const base = inv.chdir ? resolveDestination(inv.chdir, cwd) : cwd;
    const abs = resolveDestination(destinationArg(inv.args), base);
    if (!abs) continue; // undeterminable destination — FAIL OPEN
    if (isInside(abs, projectRoot)) continue; // legal option 1: inside the project
    if (main && isInside(abs, `${main}/.worktrees`)) continue; // the main checkout's own folder for them
    if (standalone && isInside(abs, standalone)) continue; // legal option 2: configured standalone home
    return abs;
  }
  return null;
}

function denyReason(dest, projectRoot, standalone, main) {
  const homes = standalone
    ? [
        "  There are exactly TWO legal destinations:",
        `      1. inside the project        -> git worktree add ${main}/.worktrees/<name>`,
        `      2. deliberately standalone   -> git worktree add ${standalone}/<name>`,
      ]
    : [
        "  The legal destination is inside the project:",
        `      git worktree add ${main}/.worktrees/<name>`,
        `  (A standalone home can be configured via ${STANDALONE_ENV} or worktrees.standaloneRoot.)`,
      ];
  return [
    `BLOCKED (worktree scope): \`git worktree add ${dest}\` would create a worktree OUTSIDE the`,
    `  project directory this session was initiated in (${projectRoot}).`,
    "  A worktree off the project is an invisible second checkout: your editor never opens it, the",
    "  project's `git status` says nothing about it, this session's hooks resolve a DIFFERENT harness",
    "  root than the files you edit, and a temp-dir one is a reboot away from deletion — commits and",
    "  all. Nothing errors; the work just happens where nobody looks.",
    ...homes,
    "  Already created one in the wrong place? `git worktree move <old> <new>` relocates it without",
    "  losing the branch or the working files.",
    "  There is no env-var bypass, on purpose. A worktree somewhere else is the DIRECTOR's call:",
    "  they run it themselves with the `!` prefix in the prompt.",
  ].join("\n");
}

// `standalone` (tests) overrides the configured home; omitted, it is read from env, then config.
export function decide(payload, { root = null, standalone } = {}) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !cmd.includes("worktree")) return { block: false }; // cheap reject
  const projectRoot = normalizeSlashes(
    root ?? payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? process.cwd(),
  );
  if (!isAbsolutePath(projectRoot)) return { block: false }; // no knowable project — FAIL OPEN
  const home =
    standalone === undefined
      ? standaloneRoot({ config: readConfig(projectRoot) })
      : standaloneRoot({ env: {}, config: { worktrees: { standaloneRoot: standalone } } });
  // A session in a worktree or a subfolder: the main checkout, from Git's files (silent when unreadable).
  const main = normalizeSlashes(
    mainCheckoutRootFs(projectRoot, undefined, () => {}) ?? projectRoot,
  );
  const dest = firstViolation(cmd, projectRoot, home, main);
  return dest
    ? { block: true, reason: denyReason(dest, projectRoot, home, main) }
    : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
