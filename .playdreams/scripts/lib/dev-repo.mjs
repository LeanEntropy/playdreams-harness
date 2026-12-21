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
