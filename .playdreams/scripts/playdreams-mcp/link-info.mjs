// What a studio link tells the host about itself when it registers (studio-runtime.mjs): its id
// and pid, the Claude Code pid it runs under (claudePid: stable across /clear, while the session
// changes), the MCP client's name, the checked-out branch, its session and its channel state.
// Reads .git files, never spawns git.
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { claudePidOf } from "../lib/claude-pid.mjs";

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

/**
 * The link's info builder → `() => { linkId, pid, claudePid, client, branch, startedAt, session,
 * channel }`. claudePid: env CLAUDE_PID, else this server's parent (Claude Code starts it directly).
 */
export function linkInfoOf({ linkId, pid, root, startedAt, env, getClient, getChannel, ppid }) {
  const claudePid = claudePidOf({ env, ppid: ppid ?? process.ppid, server: true });
  return () => ({
    linkId,
    pid,
    claudePid,
    client: getClient()?.clientInfo?.name ?? null,
    branch: readBranch(root),
    startedAt,
    session: env.CLAUDE_CODE_SESSION_ID ?? null,
    channel: getChannel() === true,
    // The dedicated Jen session's launch credential, when this server runs in it: the host hashes
    // it against its own state to grant the "jen" role (link-roles.mjs) and keeps nothing.
    ...(env.PLAYDREAMS_STUDIO_LAUNCH ? { launch: String(env.PLAYDREAMS_STUDIO_LAUNCH) } : {}),
  });
}
