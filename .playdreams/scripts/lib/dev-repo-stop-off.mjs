// PROJECT STOP HOOKS ARE OFF IN THE HARNESS DEV REPO. `.claude/settings.json` here is also the
// template every game project ships with, so its Stop hooks (stop-dispatch: verify-feature,
// balancing, projection-drift, skill-draft, lessons, notices; studio-rewake) fire in this repo too —
// where there is no game for them to gate. Claude Code merges hooks additively, so a local settings
// file cannot remove a shipped one, and `disableAllHooks` would also kill the PreToolUse guards.
// So each Stop entrypoint exits 0 silently here instead.
//
// Side-effect only, imported FIRST by entrypoint.mjs (after script-run.mjs), so it is evaluated
// before any of a Stop hook's own modules run. Acts only when the process entry IS one of the Stop
// hooks below (a test importing them is untouched), and only in the dev repo (inHarnessDevRepo: the
// package name, the canonical personas tree, the dev guide no install ships, and the origin remote —
// a game project cannot match it by accident). The root must agree from both sides: with
// CLAUDE_PROJECT_DIR set, it is that dir and the cwd must lie inside it (a session parked in a
// subdirectory still counts; a test spawning a hook on a fixture, from either side, does not);
// without it, the cwd. Never throws.
import { basename, dirname, relative, resolve } from "node:path";
import { inHarnessDevRepo } from "./dev-repo.mjs";
import { escapesDir } from "./win-cmd.mjs";

export const STOP_HOOKS = new Set(["stop-dispatch.mjs", "studio-rewake.mjs"]);

/** The root to test: `projectDir` when `cwd` lies inside it, `cwd` when unset, else null. */
export function stopRoot(cwd, projectDir) {
  if (!projectDir) return cwd;
  const rel = relative(resolve(projectDir), resolve(cwd));
  return rel === "" || !escapesDir(rel) ? resolve(projectDir) : null;
}

/** True when `entry` is a project Stop hook entrypoint running in the harness dev repo. */
export function stopHooksOff(entry, cwd, projectDir, fsLike) {
  try {
    if (!entry) return false;
    const abs = resolve(entry);
    if (!STOP_HOOKS.has(basename(abs)) || basename(dirname(abs)) !== "hooks") return false;
    const root = stopRoot(cwd, projectDir);
    return root !== null && inHarnessDevRepo(root, fsLike);
  } catch {
    return false;
  }
}

const { argv, env } = process; // destructured: this module is not a CLI (scripts-index keys on that token)
if (stopHooksOff(argv[1], process.cwd(), env.CLAUDE_PROJECT_DIR)) process.exit(0);
