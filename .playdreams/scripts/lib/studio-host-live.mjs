// Is a studio host live in this project? A synchronous, read-only view of the host's record
// (`host.json`, written by the host-lock holder: playdreams-mcp/studio-host-lock.mjs). Node builtins
// only: the studio rewake Stop hook calls it at every turn end, so it stays one small read plus a
// pid probe. Never throws.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The host dir, relative to the studio home (studio-paths.mjs STUDIO_REL). */
export const STUDIO_DIR_REL = ".playdreams/var/state/studio";
/** The studio-rewake waiters' files (hooks/studio-rewake.mjs), under the studio home. */
export const REWAKE_REL = `${STUDIO_DIR_REL}/rewake`;
/** The host record's protocol (studio-host-lock.mjs PROTOCOL). */
export const HOST_PROTOCOL = 2;
/** Files of the generation election before protocol 2; the lock holder removes them. */
export const HOST_NAME_RE = /^\.?host\.gen-([1-9]\d{0,15})\..*(lock|json|tmp)$/;

/**
 * The studio home for a session root (one studio per repository): the primary working tree when
 * `root/.git` is a linked worktree's pointer file, else `root`. Read from git's metadata files only
 * (`.git` → its admin dir → `commondir`), no spawn, never walking up. Anything unreadable, a
 * vanished worktree included, leaves `root`, which then holds no host.
 */
export function studioHomeOf(root) {
  try {
    const dotGit = join(root, ".git");
    if (statSync(dotGit).isDirectory()) return root;
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
    if (!gitdir) return root;
    const admin = resolve(root, gitdir);
    const common = resolve(admin, readFileSync(join(admin, "commondir"), "utf8").trim());
    if (basename(common) === ".git") return dirname(common);
    // A worktree of a submodule: the common dir's config names the primary checkout.
    const wt = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(readFileSync(join(common, "config"), "utf8"));
    return wt ? resolve(common, wt[1]) : root;
  } catch {
    return root;
  }
}

/** True when `pid` names a live process (EPERM still means it exists). Spawns nothing. */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/**
 * `{ nonce, pid }` when the studio home's `.playdreams/var/state/studio/host.json` is a protocol-2
 * record whose pid is alive, else null. `root` is the session root, any checkout of the repository
 * (studioHomeOf). The holder removes the file when it exits; a crash leaves it with a dead pid.
 */
export function liveHostSync(root, { isAlive = pidAlive } = {}) {
  try {
    const file = join(studioHomeOf(root), STUDIO_DIR_REL, "host.json");
    const host = JSON.parse(readFileSync(file, "utf8"));
    if (host?.protocol !== HOST_PROTOCOL || typeof host.nonce !== "string") return null;
    return isAlive(host.pid) ? { nonce: host.nonce, pid: host.pid } : null;
  } catch {
    return null;
  }
}
