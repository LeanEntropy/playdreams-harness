// WHICH PROJECT A RECORD CAME FROM — one identity, stable across a reinstall or a clone.
//
// The harness already tags every insight with `project` = the directory's basename, which is the
// right thing to SHOW and the wrong thing to COUNT: the recurrence rule that promotes a lesson to
// harness doctrine ("seen in ≥2 distinct projects") reads a project cloned to `game-2/`, or
// reinstalled beside its old copy, as two projects and promotes on one project's evidence. So a
// second, deliberately more stable field rides alongside it.
//
// The order below is "most stable that actually exists on every install", not "most precise":
//   1. `scope-state.project.name` — written by /new-game and /setup-game, the ledger the doctrine
//      requires on every install, and IDENTICAL in every clone and reinstall of the same game.
//      It is the project's own name for itself, which is exactly the identity being counted.
//   2. the `origin` git remote — as stable, but a project with no remote (or no git) has none, so
//      it cannot be first; normalized so ssh and https forms of one repo collapse together.
//   3. the directory basename — always available, never stable. Last, and only as a fallback, so
//      an identity is never absent; `config.gameDir` is deliberately NOT used, since it names the
//      subdirectory the engine project sits in ("Game"), which is the same on most projects.
import nodeFs from "node:fs";
import { basename, join, resolve } from "node:path";
import { readScopeState } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";

// The placeholder /new-game writes before the game is named — not an identity.
export const UNNAMED = "untitled";

export const slugifyIdentity = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");

/** `git@host:owner/repo.git` and `https://host/owner/repo` collapse to one `host-owner-repo`. */
export function normalizeRemote(url) {
  const s = String(url ?? "")
    .trim()
    .replace(/\.git$/i, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "");
  return slugifyIdentity(s);
}

/** The origin remote, or "" — a missing git, a missing repo and a missing remote all read alike. */
export function gitRemote(root = ".", exec = execFileSync) {
  try {
    return String(
      exec("git", ["-C", root, "config", "--get", "remote.origin.url"], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    ).trim();
  } catch {
    return "";
  }
}

// Resolution spawns git in the worst case, and appendInsight runs per write; one answer per root
// per process is plenty, and a test clears it.
const cache = new Map();
export function clearIdentityCache() {
  cache.clear();
}

/** `{ identity, source }` — source is one of scope-state | git-remote | directory. */
export function resolveProjectIdentity(root = ".", { fsLike = nodeFs, exec = execFileSync } = {}) {
  const key = resolve(root);
  if (cache.has(key)) return cache.get(key);
  const name = slugifyIdentity(readScopeState(root, fsLike.readFileSync)?.project?.name ?? "");
  let out;
  if (name && name !== UNNAMED) out = { identity: name, source: "scope-state" };
  else {
    // Only ask git where a repo actually is: the spawn is the expensive part of this function,
    // and "no .git here" is the common case for a temp tree or an un-versioned project.
    let hasGit = false;
    try {
      hasGit = fsLike.existsSync(join(key, ".git"));
    } catch {
      hasGit = false;
    }
    const remote = hasGit ? normalizeRemote(gitRemote(root, exec)) : "";
    out = remote
      ? { identity: remote, source: "git-remote" }
      : { identity: slugifyIdentity(basename(key)), source: "directory" };
  }
  cache.set(key, out);
  return out;
}
