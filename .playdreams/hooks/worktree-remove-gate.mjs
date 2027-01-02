/**
 * PreToolUse (Bash, PowerShell): no FORCED `git worktree remove` of a worktree nested inside the
 * main checkout.
 *
 * THE HAZARD, OBSERVED LIVE (I223). On Windows an agent ran `git worktree remove --force` on a
 * worktree under the main tree. The worktree held a directory junction back into the main checkout
 * (a linked node_modules or similar); the forced recursive delete followed it and removed 1016
 * TRACKED files of the main tree. An unforced remove refuses a worktree with untracked content (a
 * junction is untracked), so `--force` is exactly the flag that turns a cleanup into data loss.
 *
 * THE SAFE PATH. `node .playdreams/scripts/worktree-hygiene.mjs --apply` removes merged worktrees
 * and never forces; a plain `git worktree remove <path>` does the same for one. If git refuses, the
 * refusal is the information: remove the junction itself first (`cmd /c rmdir <link>` deletes the
 * link, never its target), or ask the director.
 *
 * SCOPE. Denied: `git [-C dir]… worktree remove` with ANY option (its only one is -f/--force, which
 * git also takes abbreviated or clustered) whose target resolves inside the session's project
 * directory or the repository's main checkout (from git, never from the payload's cwd alone; `-C`
 * values applied cumulatively, leading `cd`s followed), or cannot be resolved at all (a
 * variable, `~`): that one fails CLOSED, the damage is not recoverable. Allowed: every unforced
 * remove, a forced remove of a worktree outside the project, and every other subcommand (`prune`
 * deletes administrative files only). Spelling-level, with stash-scope-gate's lexer and its known
 * misses (aliases, `eval`, a wrapper script). The `!` prefix is the director's override.
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Never throws.
 */
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { execFileSync } from "../scripts/lib/env-child.mjs";
import { GIT_OPTS_WITH_VALUE, isGitBinary, lex } from "./stash-scope-gate.mjs";
import { isInside, resolveDestination } from "./worktree-scope-gate.mjs";

const UNRESOLVED = Symbol("unresolved");

/**
 * `git … worktree remove …` tokens -> { dirs, args } (every `-C` value, in order: git applies them
 * cumulatively, `-C a -C b` is a/b), else null.
 */
function removeInvocation(tokens) {
  const t = Array.isArray(tokens) ? tokens : [];
  let i = 0;
  while (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++;
  if (i >= t.length || !isGitBinary(t[i])) return null;
  i++;
  const dirs = [];
  while (i < t.length && t[i].startsWith("-")) {
    const opt = t[i++];
    if (opt === "-C") dirs.push(t[i] ?? "");
    if (!opt.includes("=") && GIT_OPTS_WITH_VALUE.has(opt)) i++;
  }
  if (t[i] !== "worktree" || t[i + 1] !== "remove") return null;
  return { dirs, args: t.slice(i + 2) };
}

/**
 * The resolved target of a FORCED `git worktree remove` in these tokens (UNRESOLVED when it cannot
 * be resolved), or null when the tokens are anything else. `worktree remove` has one option, -f /
 * --force, and git takes any abbreviation (`--fo`) or cluster (`-ff`): so ANY dash option before
 * `--` counts as force — fail closed, never a parse of what it might mean.
 */
export function forcedRemoveTarget(tokens, cwd) {
  const inv = removeInvocation(tokens);
  if (!inv) return null;
  let force = false;
  let target = null;
  let ended = false;
  for (const a of inv.args) {
    if (!ended && a === "--") ended = true;
    else if (!ended && a.startsWith("-") && a.length > 1) force = true;
    else target ??= a;
  }
  if (!force || target === null) return null;
  let base = cwd;
  for (const d of inv.dirs) base = base === null ? null : resolveDestination(d, base);
  return { target: resolveDestination(target, base) ?? UNRESOLVED, base };
}

const realGit = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/**
 * The main checkout owning `dir`: the parent of the git COMMON dir (shared by every linked
 * worktree), or null when git cannot say (not a repo, a bare repo).
 */
export function mainCheckout(dir, git = realGit) {
  if (!dir) return null;
  try {
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], dir);
    const c = resolveDestination(common, dir);
    return c && /\/\.git$/i.test(c) ? c.slice(0, -5) : null;
  } catch {
    return null;
  }
}

function reason(target) {
  const shown = target === UNRESOLVED ? "a target this gate cannot resolve" : target;
  return [
    `BLOCKED (worktree-remove-gate): a forced \`git worktree remove\` of ${shown}, a worktree`,
    "  nested in the main checkout. On Windows a forced remove follows a directory junction inside",
    "  the worktree back into the main tree: it once deleted 1016 tracked files.",
    "  Safe path: `node .playdreams/scripts/worktree-hygiene.mjs --apply` (merged worktrees, never",
    "  forced), or `git worktree remove <path>` without --force. If git refuses, delete the junction",
    "  itself first (`cmd /c rmdir <link>` removes the link, not its target) or ask the director,",
    "  who can run the forced form with the `!` prefix.",
  ].join("\n");
}

/**
 * The PROTECTED trees come from the session's project dir and from git (the main checkout of the
 * repository the command runs in), never from payload.cwd alone: a drifted cwd would otherwise make
 * the gate guard the wrong tree. cwd only resolves relative paths. Neither knowable: cwd, fail closed.
 */
export function decide(
  payload,
  { git = realGit, projectDir = process.env.HARNESS_PROJECT_DIR ?? null } = {},
) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !/worktree/.test(cmd) || !/remove/.test(cmd))
    return { block: false };
  const start = resolveDestination(payload?.cwd ?? projectDir ?? process.cwd(), null);
  const project = projectDir ? resolveDestination(projectDir, null) : null;
  let cwd = start;
  for (const seg of lex(cmd)) {
    if (seg[0] === "cd" || /^(?:set-location|sl|pushd|push-location)$/i.test(seg[0] ?? "")) {
      cwd = cwd === null ? null : resolveDestination(seg.at(-1), cwd);
      continue;
    }
    const r = forcedRemoveTarget(seg, cwd);
    if (r === null) continue;
    if (r.target === UNRESOLVED) return { block: true, reason: reason(r.target) };
    const roots = [project, mainCheckout(r.base, git), mainCheckout(start, git)].filter(Boolean);
    if (!roots.length && start) roots.push(start);
    if (!roots.length || roots.some((root) => isInside(r.target, root)))
      return { block: true, reason: reason(r.target) };
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
