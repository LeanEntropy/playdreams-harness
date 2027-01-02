import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

// A leftover .git/index.lock (a crashed or killed git command) makes every later git write fail with
// a terse "Unable to create … index.lock: File exists". The updater reports it up front: the path,
// whether a git process is running, and the safe fix. It never deletes the lock — a live git owns it.

/** The index.lock path of the repo at `root` (a worktree's `.git` FILE points at its gitdir). */
export function indexLockPath(root, { fsLike = nodeFs } = {}) {
  const dotGit = nodePath.join(root, ".git");
  let st;
  try {
    st = fsLike.statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) return nodePath.join(dotGit, "index.lock");
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(String(fsLike.readFileSync(dotGit, "utf8")));
    return m ? nodePath.join(nodePath.resolve(root, m[1].trim()), "index.lock") : null;
  } catch {
    return null;
  }
}

/** true / false when known; null when the process list cannot be read. */
export function gitProcessRunning({ platform = process.platform, exec = execFileSync } = {}) {
  try {
    if (platform === "win32") {
      const out = exec("tasklist", ["/FI", "IMAGENAME eq git.exe", "/FO", "CSV", "/NH"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return /"git\.exe"/i.test(String(out));
    }
    const out = exec("ps", ["-A", "-o", "comm="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return String(out)
      .split(/\r?\n/)
      .some((l) => nodePath.basename(l.trim()) === "git");
  } catch {
    return null;
  }
}

/** Report lines for a present index.lock ([] when there is none). Process check only when present. */
export function indexLockLines(root, { fsLike = nodeFs, running = gitProcessRunning } = {}) {
  const lock = indexLockPath(root, { fsLike });
  if (!lock || !fsLike.existsSync(lock)) return [];
  const live = running();
  if (live === true)
    return [
      `[update] note: ${lock} exists and a git process is running. If a git step below fails, wait for that process to finish (git removes its own lock); if the file is still there once no git runs, delete it.`,
    ];
  const why =
    live === false
      ? "no git process is running, so it is left over from a crashed or killed git command"
      : "the running processes could not be checked";
  return [
    `[update] WARNING: stale git lock: ${lock} — ${why}. Git writes (commit, stash, add) fail while it exists.`,
    "  Safe fix: close any editor or tool that is running git, then delete that one file. Nothing else needs to change.",
  ];
}
