// INSTALLATION COHERENCE — the precondition every Stop block must satisfy.
//
// A Stop gate may issue a block ONLY when the hook executable, the gate implementation, the config
// root, and the analysed tree have a proven common installation identity. Claude Code resolves the
// Stop command from the settings it loaded at session start, so a session that started in one
// checkout and now runs against another (a git worktree, a moved clone, a tree mid-update) executes
// OLD hook code against a NEW tree: the gate logic is statically imported RELATIVE TO THE HOOK FILE
// while the analysed root comes from the runtime. That split brain is what produced a projection
// drift block the project's own `projection-build.mjs --check` could not reproduce (it exited 0) —
// six to fifteen times in a row, with no escape but abandoning the worktree.
//
// A mismatch is an INFRASTRUCTURE FAULT, not drift. We refuse to block on it, and say so loudly:
// silent fail-open would only trade a false block for an invisibly disabled gate.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHarnessVersion } from "../scripts/harness-status.mjs";

// The installation THIS hook file was loaded from (…/.playdreams/hooks/x.mjs -> project root).
export function hookRootOf(metaUrl) {
  return nodePath.resolve(nodePath.dirname(fileURLToPath(metaUrl)), "..", "..");
}

// The tree to analyse, preferring the root the runtime PASSED IN (the Stop payload's `cwd`) over
// ambient process.cwd(). Falls back whenever the payload omits it or names a path that isn't there.
// The payload cwd is the SESSION's cwd, which a `cd` moves into a subfolder; it is lifted to the
// nearest ancestor holding an installation (`.playdreams/hooks/`), so a write rooted here never plants
// a stray `.playdreams/var/` beside the game's files (insights A11). No installation above: as given.
export function analysedRoot(payload, fallback = process.cwd(), fsLike = nodeFs) {
  const p = payload?.cwd;
  if (typeof p !== "string" || p === "") return installRootOf(fallback, fsLike);
  try {
    return fsLike.existsSync(p) ? installRootOf(p, fsLike) : installRootOf(fallback, fsLike);
  } catch {
    return fallback;
  }
}

// The search honours GIT_CEILING_DIRECTORIES the way git does: it never steps into a ceiling. The
// suite runner keeps TEMP under <repo>/.tmp/ and sets that ceiling, so a fixture project there stays
// its own root instead of being lifted into the checkout around it (A20).
export function installRootOf(dir, fsLike = nodeFs, env = process.env) {
  const key = (p) => {
    const r = nodePath.resolve(p);
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  const ceilings = new Set(
    (env.GIT_CEILING_DIRECTORIES ?? "").split(nodePath.delimiter).filter(Boolean).map(key),
  );
  let cur = dir;
  for (;;) {
    try {
      if (fsLike.existsSync(nodePath.join(cur, ".playdreams", "hooks"))) return cur;
    } catch {
      return dir;
    }
    const up = nodePath.dirname(cur);
    if (up === cur || ceilings.has(key(up))) return dir;
    cur = up;
  }
}

// Realpath (symlinked worktrees, Windows junctions, 8.3 names) with a plain resolve() fallback for
// a path that does not exist — never throws.
export function realRoot(p, fsLike = nodeFs) {
  try {
    const rp = fsLike.realpathSync?.native ?? fsLike.realpathSync;
    return rp(p);
  } catch {
    return nodePath.resolve(p);
  }
}

// Slash direction and trailing separators never matter; case matters everywhere but Windows.
export function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    const s = String(p).replaceAll("\\", "/").replace(/\/+$/, "");
    return platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

// { coherent, hookRoot, projectRoot, hookVersion, projectVersion, reason }.
//
// Same realpath => same installation, full stop. Different roots are still coherent when BOTH
// resolve to the SAME harness version (a legitimate copy or worktree of one install). An
// UNRESOLVED version is never proof: "unknown === unknown" is precisely the state we must not
// trust, so it reads as a mismatch and the gate stands down instead of guessing.
export function checkCoherence({
  hookRoot,
  projectRoot,
  realpath = realRoot,
  versionOf = resolveHarnessVersion,
} = {}) {
  const hook = realpath(hookRoot);
  const project = realpath(projectRoot);
  const hookVersion = versionOf(hookRoot) ?? null;
  if (samePath(hook, project))
    return {
      coherent: true,
      hookRoot: hook,
      projectRoot: project,
      hookVersion,
      projectVersion: hookVersion,
      reason: "hook and project resolve to the same installation root",
    };
  const projectVersion = versionOf(projectRoot) ?? null;
  const coherent = hookVersion !== null && hookVersion === projectVersion;
  return {
    coherent,
    hookRoot: hook,
    projectRoot: project,
    hookVersion,
    projectVersion,
    reason: coherent
      ? "different roots, identical harness version"
      : hookVersion === projectVersion
        ? "different roots and the harness version resolves on neither — identity unprovable"
        : "different roots running different harness versions",
  };
}

const shown = (x) => x ?? "unresolved";

// The operator-visible fault report. Deliberately NOT shaped like a drift block: no fix-the-files
// instruction, because there is nothing wrong with the files.
export function incoherenceDiagnostic(c, gates) {
  return `${[
    `[stop-gate] INFRASTRUCTURE FAULT (not projection drift): the ${gates} gate(s) were NOT EVALUATED — this turn ends UNGATED by them.`,
    `[stop-gate]   hook executable root : ${c.hookRoot} (harness ${shown(c.hookVersion)})`,
    `[stop-gate]   analysed project root: ${c.projectRoot} (harness ${shown(c.projectVersion)})`,
    `[stop-gate]   ${c.reason}. This session is running STALE hook wiring — the Stop hook was loaded from a different harness installation than the tree it is checking, so any verdict it produced would be old logic judging a new tree.`,
    "[stop-gate]   Fix: restart Claude Code in this project root so it reloads the hooks from this installation. Do NOT edit files to satisfy this — it is not a block, and nothing here says your tree is wrong.",
  ].join("\n")}\n`;
}

// The loop-guard stand-down note, shared by all three Stop entrypoints. A Stop hook cannot force
// remediation by refusing to stop: block once with evidence, and if the very continuation that
// block caused still fails, ALLOW the stop and record the unresolved condition.
export function standDownNote(prefix, gate, detail = "") {
  return `${prefix} ${gate} gate would block, but stop_hook_active=true (already continuing from a Stop hook) — standing down to avoid a loop. Unresolved: ${gate}${detail ? ` (${detail})` : ""}.\n`;
}
