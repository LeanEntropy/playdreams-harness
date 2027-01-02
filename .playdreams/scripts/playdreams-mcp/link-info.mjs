// What a studio link tells the host about itself when it registers (studio-runtime.mjs): its id
// and pid, the MCP client's name, the checked-out branch and its session.
// Reads .git files, never spawns git.
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

function readText(p) {
  try {
    return readFileSync(p, "utf8").trim();
  } catch {
    return null;
  }
}

/** The checked-out branch from .git files (no git spawn), or null. */
export function readBranch(root) {
  let gitDir = join(root, ".git");
  const pointer = readText(gitDir);
  if (pointer?.startsWith("gitdir:")) {
    const p = pointer.slice(7).trim();
    gitDir = isAbsolute(p) ? p : resolve(dirname(join(root, ".git")), p);
  }
  const head = readText(join(gitDir, "HEAD"));
  if (!head) return null;
  return head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 12);
}

/** The link's info builder → `() => { linkId, pid, client, branch, startedAt, session }`. */
export function linkInfoOf({ linkId, pid, root, startedAt, env, getClient }) {
  return () => ({
    linkId,
    pid,
    client: getClient()?.clientInfo?.name ?? null,
    branch: readBranch(root),
    startedAt,
    session: env.CODEX_THREAD_ID ?? null,
  });
}
