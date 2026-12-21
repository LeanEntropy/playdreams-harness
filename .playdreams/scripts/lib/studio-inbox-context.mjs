// Read-only view of the studio chat inbox index (contract: "Prompt-hook hint"). The host worker is the
// index's only writer (Task 1.3, replaced atomically); this module only reads it, for the
// UserPromptSubmit hint (prompt-record.mjs) and the SessionStart banner (session-dispatch.mjs).
// Node builtins only: prompt-record runs on every prompt and stays import-light. Never throws.
// The hint carries no message text and consumes nothing; chat_read is the only consumer.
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

// The one ToolSearch call that loads every tool a studio chat turn uses (Claude Code defers MCP
// tools: without it a turn pays one ToolSearch round trip per tool group, ~4-5 s each). Named in this
// hint, the rewake message, the server instructions, studio_open's result and Jen's personas; a
// test pins the list to the action registry and the texts to the query.
/** The playdreams tools a chat turn reaches for: chat, every studio control but studio_open, gallery reads. */
export const STUDIO_PRELOAD_TOOLS = Object.freeze([
  "chat_read",
  "chat_reply",
  "chat_ask",
  "studio_state",
  "studio_navigate",
  "studio_select",
  "studio_filter",
  "studio_set_view",
  "studio_screenshot",
  "studio_work_on",
  "studio_sprites_open",
  "studio_sprite_open",
  "studio_sprite_adopt",
  "studio_sprite_save",
  "studio_sprite_add_state",
  "studio_sprite_resample",
  "studio_sprite_export",
  "studio_settings_get",
  "studio_settings_set",
  "art_list",
  "art_show",
]);

/** The ToolSearch query that selects them all. */
export const STUDIO_PRELOAD_QUERY = `select:${STUDIO_PRELOAD_TOOLS.map((n) => `mcp__playdreams__${n}`).join(",")}`;

/** The instruction text, worded so a session that already has the tools skips it. */
export const STUDIO_PRELOAD_HINT = `if the studio tools are not loaded yet, load them all in one call: ToolSearch {query: "${STUDIO_PRELOAD_QUERY}", max_results: ${STUDIO_PRELOAD_TOOLS.length}}`;

/** The index path, relative to the project root. The writer imports this same constant. */
export const INBOX_INDEX_REL = ".playdreams/var/state/studio/chat/inbox-index.json";

// A Claude Code session id is a UUID; anything else (spaces, newlines, huge) never reaches context.
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * `{ claimable, boundSessions, pushProven, channelLinks }` with only well-formed entries, or null when absent or
 * unreadable. `pushProven`: sessions whose link confirmed a pushed message (the rewake hook skips them).
 */
export function readInboxIndex(root) {
  try {
    const idx = JSON.parse(readFileSync(join(homeOf(root), INBOX_INDEX_REL), "utf8"));
    if (!idx || typeof idx !== "object" || !Array.isArray(idx.claimable)) return null;
    const claimable = idx.claimable.filter((m) => m && typeof m === "object");
    const strings = (a) => (Array.isArray(a) ? a.filter((s) => typeof s === "string") : []);
    return {
      claimable,
      boundSessions: strings(idx.boundSessions),
      pushProven: strings(idx.pushProven),
      channelLinks: Array.isArray(idx.channelLinks)
        ? idx.channelLinks.filter((l) => l && typeof l === "object")
        : [],
    };
  } catch {
    return null;
  }
}

const isPid = (v) => Number.isSafeInteger(v) && v > 0;

/**
 * The matching rule: the message targets this session, or this Claude Code process (`claudePid`:
 * the same process after a /clear changed its session id), or has no target while this session is
 * unbound.
 */
export function isForSession(m, sessionId, boundSessions, claudePid = null) {
  if (isPid(claudePid) && m.targetClaudePid === claudePid) return true;
  // A message aimed at another Claude Code process is never this session's, bound or not.
  if (isPid(m.targetClaudePid) && isPid(claudePid)) return false;
  return typeof m.targetSession === "string" && m.targetSession
    ? m.targetSession === sessionId
    : !boundSessions.includes(sessionId);
}

/** Chat ids of the claimable messages for this session (unreadHint's rule) in a readInboxIndex result. */
export function mineChatIds(idx, sessionId, claudePid = null) {
  if (!idx || typeof sessionId !== "string" || !SESSION_RE.test(sessionId)) return [];
  return idx.claimable
    .filter(
      (m) =>
        typeof m.chatId === "string" && isForSession(m, sessionId, idx.boundSessions, claudePid),
    )
    .map((m) => m.chatId);
}

/**
 * The one-line hint for this session, or null. It names the one ToolSearch call that loads every
 * studio tool, so a fresh session pays one deferred-tool round trip instead of one per tool group. Hinted when a claimable message targets this session,
 * or this Claude Code process (`claudePid`), or has no target session while this session is not
 * bound to another link's messages.
 */
export function unreadHint(root, sessionId, claudePid = null) {
  if (typeof sessionId !== "string" || !SESSION_RE.test(sessionId)) return null;
  const idx = readInboxIndex(root);
  if (!idx) return null;
  const mine = idx.claimable.some((m) => isForSession(m, sessionId, idx.boundSessions, claudePid));
  return mine
    ? `studio: unread artist message, call chat_read {session: ${sessionId}}; ${STUDIO_PRELOAD_HINT}`
    : null;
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
