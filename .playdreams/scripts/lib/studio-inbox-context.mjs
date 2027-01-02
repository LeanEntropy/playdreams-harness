// Read-only view of the studio chat inbox index. The host worker is its only writer (replaced
// atomically); this module reads it for the session start banner (session-dispatch.mjs). It carries
// no message text and consumes nothing: chat_read is the only consumer. Node builtins only. Never
// throws.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// The studio home of a session root: the primary working tree when `root/.git` is a linked
// worktree's pointer file, else `root`. The same metadata-only rule as studio-host-live.mjs
// studioHomeOf, kept here because this module imports node builtins only. No spawn, no walk up;
// anything unreadable (a vanished worktree included) leaves `root`.
function homeOf(root) {
  try {
    const dotGit = join(root, ".git");
    if (statSync(dotGit).isDirectory()) return root;
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
    if (!gitdir) return root;
    const admin = resolve(root, gitdir);
    const common = resolve(admin, readFileSync(join(admin, "commondir"), "utf8").trim());
    if (basename(common) === ".git") return dirname(common);
    const wt = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(readFileSync(join(common, "config"), "utf8"));
    return wt ? resolve(common, wt[1]) : root;
  } catch {
    return root;
  }
}

/** The index path, relative to the project root. The writer imports this same constant. */
export const INBOX_INDEX_REL = ".playdreams/var/state/studio/chat/inbox-index.json";

/** Every well-formed claimable message, or null when the index is absent or unreadable. */
export function readInboxIndex(root) {
  try {
    const idx = JSON.parse(readFileSync(join(homeOf(root), INBOX_INDEX_REL), "utf8"));
    if (!Array.isArray(idx?.claimable)) return null;
    return { claimable: idx.claimable.filter((m) => m && typeof m === "object") };
  } catch {
    return null;
  }
}

/** Every claimable message in the project (the banner is per project, not per session). */
export function unreadCount(root) {
  return readInboxIndex(root)?.claimable.length ?? 0;
}

/** `studio: N unread` when N > 0, else null. */
export function unreadBanner(root) {
  const n = unreadCount(root);
  return n > 0 ? `studio: ${n} unread` : null;
}
