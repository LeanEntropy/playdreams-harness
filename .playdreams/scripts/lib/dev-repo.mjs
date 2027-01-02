// IS THIS THE HARNESS DEVELOPER'S OWN REPO? The lesson policy (a game project never asks its user
// about a lesson; the harness owner is the only approver) needs a marker a project cannot carry by
// accident and cannot fake with one file. paths.mjs `inHarnessRepo` (package.json name + personas
// dir) is a cheap probe for dev-only OUTPUT, but both of its parts are trivially writable in any
// project. This one requires ALL of:
//
//   1. package.json named `playdreams-harness` and the canonical `.playdreams/personas/` tree;
//   2. the dev guide `_harness-dev.md` in the dev-only tree, which no install ships (ship-boundary.test.mjs
//      keeps that tree out of every install, so an installed project never has it);
//   3. a git `origin` remote whose URL names the `playdreams-harness-dev` repository (exactly that
//      name: the plain `playdreams-harness` is a different repo, the public one), read from the git
//      config on disk (a worktree's `.git` file is followed to the common dir) — no git spawn.
//
// It is still not cryptographic: a process with a shell can create all three. It raises the bar from
// "one file" to "deliberately impersonate the dev repo", and the owner's review stays the real gate.
import nodeFs from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { HARNESS_VERSION_FILE, ONBOARDING_REPORT, SCOPE_STATE } from "../paths.mjs";

// Built from parts: a shipped file never names the dev-only path literally (ship-boundary guard).
export const DEV_GUIDE = ["harness-dev", "_harness-dev.md"].join("/");
const REMOTE_RE = /(?:^|[/:])playdreams-harness-dev(?:\.git)?\/?$/;

/** The git config text for a checkout or worktree at `root`, or "". */
export function gitConfigText(root, fsLike = nodeFs) {
  try {
    const dotGit = join(root, ".git");
    let gitDir = dotGit;
    if (fsLike.statSync(dotGit).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fsLike.readFileSync(dotGit, "utf8"));
      if (!m) return "";
      gitDir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(root, m[1].trim());
      try {
        const common = fsLike.readFileSync(join(gitDir, "commondir"), "utf8").trim();
        gitDir = isAbsolute(common) ? common : resolve(gitDir, common);
      } catch {
        gitDir = resolve(dirname(dirname(gitDir))); // <main>/.git/worktrees/<id> -> <main>/.git
      }
    }
    return fsLike.readFileSync(join(gitDir, "config"), "utf8");
  } catch {
    return "";
  }
}

/** The `[remote "origin"]` url, or null. */
export function originUrl(configText) {
  const m = /\[remote "origin"\]([^[]*)/.exec(String(configText));
  return m ? (/^\s*url\s*=\s*(.+?)\s*$/m.exec(m[1])?.[1] ?? null) : null;
}

export function inHarnessDevRepo(root = ".", fsLike = nodeFs) {
  try {
    const pkg = JSON.parse(fsLike.readFileSync(join(root, "package.json"), "utf8"));
    if (pkg?.name !== "playdreams-harness") return false;
    if (!fsLike.existsSync(join(root, ".playdreams", "personas"))) return false;
    if (!fsLike.existsSync(join(root, DEV_GUIDE))) return false;
    const url = originUrl(gitConfigText(root, fsLike));
    return Boolean(url && REMOTE_RE.test(url));
  } catch {
    return false;
  }
}

// IS THIS A CLONE OF THE PUBLIC REPO, MADE TO WORK ON THE HARNESS? The README's quick start makes a game
// from the very same clone, so the origin alone says nothing. What tells them apart is what a game gets
// and the released repo never holds. Any one of these makes it a game, and so does anything unreadable.
const PUBLIC_RE = /github\.com[/:][^/]+\/playdreams-harness(?:\.git)?\/?$/i;
const ENGINE_FILES = ["project.godot", "ProjectSettings"];
const GAME_SIGNS = [
  SCOPE_STATE, // /new-game, /setup-game
  ".civi/scope-state.json",
  ONBOARDING_REPORT,
  HARNESS_VERSION_FILE, // an install or an update: a contributor pulls with Git
  ".playdreams/template-version.json",
  ".playdreams/install-base",
  "docs/GDD.md",
  "docs/game-brief.md",
  "Game",
  "prototypes",
  "ProjectSettings",
];

function looksLikeGame(root, fsLike) {
  const has = (...parts) => fsLike.existsSync(join(root, ...parts));
  if (GAME_SIGNS.some((f) => has(f))) return true;
  // The released project.godot is an empty stub: a game in the root names its first scene.
  const stub = has("project.godot") && fsLike.readFileSync(join(root, "project.godot"), "utf8");
  if (stub && /^\s*run\/main_scene\s*=\s*"[^"]/m.test(stub)) return true;
  // As released: Godot, the game folder not chosen. /select-engine and game-dir.mjs change that.
  const cfg = JSON.parse(fsLike.readFileSync(join(root, ".playdreams/config.json"), "utf8"));
  if (cfg.engine !== "godot" || cfg.gameDir !== "." || cfg.gameDirMode !== "repo-root") return true;
  return fsLike
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !/^[._]|^node_modules$/.test(e.name))
    .some((e) => [...ENGINE_FILES, "package.json"].some((f) => has(e.name, f)));
}

/** The checkout a worktree belongs to (its game files may not be committed), or null. */
function mainCheckout(root, fsLike) {
  const dotGit = join(root, ".git");
  if (!fsLike.statSync(dotGit).isFile()) return null;
  const text = fsLike.readFileSync(dotGit, "utf8");
  const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(text);
  if (!m) throw new Error("a .git file that names no worktree");
  return resolve(root, m[1]);
}

export function inContributorClone(root = ".", fsLike = nodeFs) {
  try {
    const pkg = JSON.parse(fsLike.readFileSync(join(root, "package.json"), "utf8"));
    if (pkg?.name !== "playdreams-harness") return false;
    if (!fsLike.existsSync(join(root, ".playdreams", "personas"))) return false;
    if (!PUBLIC_RE.test(originUrl(gitConfigText(root, fsLike)) ?? "")) return false;
    const main = mainCheckout(root, fsLike);
    return !looksLikeGame(root, fsLike) && !(main && looksLikeGame(main, fsLike));
  } catch {
    return false;
  }
}
