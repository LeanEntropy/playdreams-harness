/**
 * PreToolUse: an UNSCOPED `git stash` may not run on the shared working tree.
 *
 * THE HAZARD, OBSERVED LIVE. An agent ran a bare stash to get a clean HEAD for a before/after test
 * run. Every agent here shares ONE non-worktree checkout, so that stash swept up a SECOND agent's
 * uncommitted in-flight edits to three files. The follow-up `pop` hit a conflict and aborted,
 * leaving those files reverted to HEAD until the other agent's later writes happened to rewrite
 * them. Nothing was lost that time — by luck.
 *
 * WHY IT IS WORSE THAN IT SOUNDS. The failure is SILENT and ASYMMETRIC. The stasher sees success;
 * the victim sees no error at all. A partial revert followed by a partial rewrite drops the
 * victim's EARLIEST edits while the file still looks healthy and the suite still passes — there is
 * no moment at which anything reports a problem.
 *
 * WHY A HOOK AND NOT A SENTENCE. The doctrine already forbids `git commit -a` and `git commit
 * --amend` on this tree for exactly this reason (harness-doctrine.md § On-demand doctrine, Shared tree).
 * Stashing carries the identical hazard through a different verb. "Is this stash bounded by a
 * pathspec" has a decidable answer, so it belongs in code — Non-negotiable #8.
 *
 * WHAT IS BLOCKED: only the CREATION of an unscoped stash — the bare form, the deprecated `save`
 * form, `push` with no pathspec, and the whole-tree flag forms (`-u`, `-k`, `-a`, `-S`, `-p`).
 * WHAT IS NOT: the scoped form this gate recommends (`push -- <paths>`, any pathspec operand, or
 * `--pathspec-from-file`), the read-only subcommands, and the RESTORE side (`pop`/`apply`/`drop`/
 * `clear`/`branch`), which gets a non-blocking advisory instead. Blocking `pop` would block
 * recovery from the very state this gate exists to prevent — a guard that blocks its own remedy is
 * worse than no guard.
 *
 * ALWAYS ON, NEVER CONDITIONAL. "Only when another agent is live" is not knowable inside a
 * PreToolUse hook: the hook sees one tool payload, may not spawn or walk the filesystem, and has no
 * view of the parent session's other subagents. Any liveness oracle we could build here would be
 * stale and wrong some of the time, and a guard that fires inconsistently is a guard people learn
 * to ignore. Always-block is sound because the scoped form is a COMPLETE substitute: an agent
 * always knows which paths it edited (it wrote them), and a stash bounded to those paths does
 * everything the bare form did for its own work while touching nobody else's.
 *
 * NO ESCAPE HATCH IN THE HOOK, ON PURPOSE. An env-var bypass an agent can read out of this deny
 * message is self-serve, and a self-serve bypass is not a guard. The legitimate unscoped stash is a
 * HUMAN decision, and the director already has a first-class path to it: run the command yourself
 * with the `!` prefix in the prompt. For "I need a clean HEAD to test against", the right tool is a
 * separate checkout (`git worktree add`), not a stash of somebody else's work.
 *
 * MATCHER SCOPE. It inspects command SPELLING and is deliberately not a shell parser — see the
 * headers of lex() and stashInvocation() for exactly what it catches and what it does not.
 *
 * COMMIT ADVISORIES (never a deny — owner decision): `git commit -a`, `--amend` while other
 * sessions are live, and a pathspec-less commit over foreign staged paths each WARN and name
 * commit-own. The logic lives in commit-advisory.mjs.
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Never throws.
 */

import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { commitWarnings } from "./commit-advisory.mjs";

// Characters that end one command and start the next, OUTSIDE quotes. `&&` and `||` need no
// special case: two separator characters in a row just close an already-empty segment.
const SEPARATOR_CHARS = new Set(["\n", "\r", ";", "|", "&", "(", ")"]);
const QUOTE_CHARS = new Set(['"', "'"]);

/**
 * Minimal quote-aware lexer: a command string -> an array of segments, each an array of tokens.
 *
 * Quote-aware matters for correctness in BOTH directions. It keeps `-m "wip stuff"` as one message
 * token (so the message's second word is not misread as a pathspec, which would wave an unscoped
 * stash through), and it keeps `echo "a; git stash; b"` as one token (so a quoted mention is not
 * misread as a command, which would block an innocent echo).
 *
 * NOT a shell parser, and does not pretend to be: no escape sequences, no expansions, no heredoc
 * awareness (a heredoc body line that BEGINS with a bare `git stash` reads as a command — quote or
 * indent such a line), and no backtick substitution (a backtick is an ordinary character, which
 * costs a rare true positive and buys immunity for every prose mention written as `` `git stash` ``).
 * An unterminated quote swallows the rest of the string, which fails toward ALLOW.
 */
export function lex(cmd) {
  const segments = [];
  let tokens = [];
  let cur = "";
  let started = false; // a quote can start an otherwise-empty token
  let quote = null;
  const endToken = () => {
    if (cur !== "" || started) tokens.push(cur);
    cur = "";
    started = false;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  for (const ch of String(cmd ?? "")) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (QUOTE_CHARS.has(ch)) {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      endToken();
      continue;
    }
    if (SEPARATOR_CHARS.has(ch)) {
      endSegment();
      continue;
    }
    cur += ch;
  }
  endSegment();
  return segments;
}

// `git`, `git.exe`, or any path ending in either — quotes already removed by the lexer, so
// `"C:\Program Files\Git\bin\git.exe"` is recognized too.
export function isGitBinary(token) {
  const t = String(token).toLowerCase().replaceAll("\\", "/");
  const leaf = t.slice(t.lastIndexOf("/") + 1);
  return leaf === "git" || leaf === "git.exe";
}

// Git's own global options, before the subcommand. These take a SEPARATE value token (the `--x=y`
// form is self-contained and needs no skip).
export const GIT_OPTS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--super-prefix",
  "--config-env",
]);

/**
 * If these tokens are a `git … stash …` invocation, return the tokens AFTER `stash`; else null.
 *
 * Catches: arbitrary whitespace, a leading `cd foo &&` or `;` chain (via lex), leading `VAR=value`
 * assignments, git global options including `git -C <path> stash`, and a quoted or absolute path
 * to the git binary.
 *
 * KNOWN MISSES, recorded rather than implied — each reaches `git stash` without spelling it as a
 * segment-leading `git … stash`: a shell alias or function (`alias gs='git stash'`), `eval "$CMD"`,
 * `bash -c "$CMD"`, a variable-held binary (`$GIT stash`), a command assembled from parts, a
 * wrapper script that stashes internally, a `sudo`/`env`/`xargs`/`time` prefix, and a stash issued
 * through any tool other than Bash/PowerShell. This gate stops the ACCIDENT — an agent typing the
 * habitual command — which is the whole of the observed failure.
 */
export function stashInvocation(tokens) {
  const inv = gitInvocation(tokens);
  return inv && inv.sub === "stash" ? inv.rest : null;
}

/** Any `git … <sub> …` segment -> { sub, rest, dir } (dir = a `-C` value, else null); else null. */
export function gitInvocation(tokens) {
  const t = Array.isArray(tokens) ? tokens : [];
  let i = 0;
  let dir = null;
  while (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++; // FOO=bar git …
  if (i >= t.length || !isGitBinary(t[i])) return null;
  i++;
  while (i < t.length && t[i].startsWith("-")) {
    const opt = t[i];
    i++;
    if (opt === "-C" && i < t.length) dir = t[i];
    if (!opt.includes("=") && GIT_OPTS_WITH_VALUE.has(opt)) i++; // consume its value
  }
  if (i >= t.length) return null;
  return { sub: t[i], rest: t.slice(i + 1), dir };
}

// Stash subcommands that never create a stash. `pop`/`apply` are split out: they cannot sweep up
// another agent's work, but they CAN conflict and abort mid-restore, which is the second half of
// the observed incident — so they earn an advisory, not a block.
const RESTORE_SUBCOMMANDS = new Set(["pop", "apply"]);
const OTHER_SUBCOMMANDS = new Set(["list", "show", "drop", "clear", "branch", "create", "store"]);

// A pathspec naming the whole tree bounds nothing — `git stash push -- .` is the bare form wearing
// a pathspec. Cheap literal set; an ABSOLUTE path to the repo root is not detectable here without
// touching the filesystem, and is a stated miss.
const WHOLE_TREE = new Set([".", "./", "..", "*", "**", ":", ":/", ":/*", ":(top)"]);

// Options of `git stash push` that take a SEPARATE value token.
const PUSH_OPTS_WITH_VALUE = new Set(["-m", "--message"]);

/**
 * Classify the tokens after `stash`:
 *   "inspect" | "restore" — never creates a stash
 *   "scoped"              — a pathspec (or --pathspec-from-file) bounds it: allowed
 *   "unscoped"            — sweeps the whole shared tree: blocked
 */
export function classify(rest) {
  const t = (rest ?? []).filter((s) => s !== "");
  const head = t[0];
  if (head && RESTORE_SUBCOMMANDS.has(head)) return "restore";
  if (head && OTHER_SUBCOMMANDS.has(head)) return "inspect";
  // `save` is the deprecated form: a message only, never a pathspec. Always unscoped.
  if (head === "save") return "unscoped";
  for (let i = head === "push" ? 1 : 0; i < t.length; i++) {
    const tok = t[i];
    if (tok === "--") {
      // Everything after `--` is a pathspec; a `--` with nothing behind it bounds nothing.
      return t.slice(i + 1).some((p) => p !== "" && !WHOLE_TREE.has(p)) ? "scoped" : "unscoped";
    }
    if (tok === "-h" || tok === "--help") return "inspect";
    if (tok.startsWith("--pathspec-from-file")) return "scoped"; // both `=file` and ` file` forms
    if (PUSH_OPTS_WITH_VALUE.has(tok)) {
      i++; // the message is not a pathspec
      continue;
    }
    if (tok.startsWith("-")) continue; // -u -k -a -S -p -q --include-untracked …
    if (!WHOLE_TREE.has(tok)) return "scoped"; // a bare pathspec operand
  }
  return "unscoped";
}

const DENY = [
  "BLOCKED (shared tree): an UNSCOPED `git stash` on this working tree stashes EVERY agent's",
  "  uncommitted work, not just yours. Agents here share ONE checkout, so a bare stash sweeps up",
  "  another session's in-flight edits; a later pop that conflicts aborts and leaves those files",
  "  reverted to HEAD. The victim gets NO error — the loss is silent and only theirs.",
  "  Do this instead — bound it to the paths YOU edited (you know them; you wrote them):",
  "      git stash push -- path/one path/two",
  "  Need a clean HEAD to test against? Use a separate checkout (`git worktree add`), never a stash",
  "  of somebody else's work.",
  "  Same rule and same reason as `git commit -a` and `git commit --amend` — see harness-doctrine.md",
  "  § On-demand doctrine (Shared tree) and _agent-operating-model.md § Shared tree.",
  "  There is no env-var bypass, on purpose. A deliberate unscoped stash is the DIRECTOR's call:",
  "  they run it themselves with the `!` prefix in the prompt.",
].join("\n");

const RESTORE_WARN = [
  "WARN (shared tree): a stash pop/apply can conflict and ABORT mid-restore, leaving files reverted",
  "  to HEAD with no error shown to whoever owned those edits. If the entry was created unscoped it",
  "  holds other agents' work: check `git stash show --name-only` first, and prefer",
  "  `git checkout stash@{0} -- <your paths>` to restore only what is yours.",
].join("\n");

// `deps` is injected by tests only (commit-advisory.mjs: stagedOutside, otherLiveSessions).
export function decide(payload, deps) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !/stash|commit/.test(cmd)) return { block: false }; // cheap reject
  const warnings = [];
  const gitCalls = [];
  for (const segment of lex(cmd)) {
    const inv = gitInvocation(segment);
    if (inv === null) continue;
    gitCalls.push(inv);
    if (inv.sub !== "stash") continue;
    const verdict = classify(inv.rest);
    if (verdict === "unscoped") return { block: true, reason: DENY };
    if (verdict === "restore" && !warnings.includes(RESTORE_WARN)) warnings.push(RESTORE_WARN);
  }
  // Commit shapes that sweep another lane's work: ADVISORY ONLY, never a deny (owner decision).
  if (gitCalls.some((c) => c.sub === "commit")) {
    try {
      warnings.push(...commitWarnings(gitCalls, payload, deps));
    } catch {
      /* an advisory never breaks the gate */
    }
  }
  return warnings.length
    ? { block: false, warn: true, reason: warnings.join("\n") }
    : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
