// The commit checked out at a directory, read from git's files — no process spawn, so a hook or a
// verify-record writer can call it on its hot path. Handles a plain repo, a worktree (`.git` is a
// `gitdir:` file pointing at <common>/worktrees/<name>, whose `commondir` names the shared dir), a
// detached HEAD, loose refs and packed-refs. Anything unreadable -> null, never a guess.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

function gitDirs(dir) {
  const dotGit = join(dir, ".git");
  if (!existsSync(dotGit)) return null;
  let gitDir = dotGit;
  if (statSync(dotGit).isFile()) {
    const raw = read(dotGit) ?? "";
    if (!raw.startsWith("gitdir:")) return null;
    const p = raw.slice(7).trim();
    gitDir = isAbsolute(p) ? p : resolve(dir, p);
  }
  const common = read(join(gitDir, "commondir"))?.trim();
  return { gitDir, commonDir: common ? resolve(gitDir, common) : gitDir };
}

/** The full sha HEAD resolves to at `dir`, or null. */
export function gitHeadSha(dir) {
  try {
    const dirs = gitDirs(dir);
    if (!dirs) return null;
    const head = read(join(dirs.gitDir, "HEAD"))?.trim() ?? "";
    if (/^[0-9a-f]{40,64}$/.test(head)) return head;
    if (!head.startsWith("ref: ")) return null;
    const ref = head.slice(5).trim();
    for (const d of [dirs.gitDir, dirs.commonDir]) {
      const loose = read(join(d, ref))?.trim();
      if (loose && /^[0-9a-f]{40,64}$/.test(loose)) return loose;
    }
    const packed = read(join(dirs.commonDir, "packed-refs")) ?? "";
    for (const line of packed.split(/\r?\n/)) {
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
    }
    return null;
  } catch {
    return null;
  }
}
