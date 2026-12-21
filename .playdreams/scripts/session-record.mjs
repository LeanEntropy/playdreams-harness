// WHICH SESSION IS THIS ONE. Claude Code hands every hook a `session_id` on stdin; nothing was
// writing it down, so anything downstream that needed to know "am I this transcript?" had to
// GUESS — transcript-search excluded the newest transcript by mtime, which is wrong the moment a
// second session for the same project is live (the older-but-still-running caller then searched
// its own rows while hiding the other session's).
//
// One small record per session, because several sessions legitimately share a project:
// `.playdreams/var/state/sessions/session-<id>.json` holding `{ sessionId, startedAt, pid }`.
// Records older than a day are swept on write — they describe sessions that ended long ago, and
// an unbounded directory of them is its own small leak.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SESSIONS_DIR } from "./paths.mjs";

/** How long a session record survives before the next SessionStart sweeps it. */
export const SESSION_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

export const sessionRecordPath = (root, sessionId) =>
  join(root, SESSIONS_DIR, `session-${sessionId}.json`);

/**
 * Record this session. Returns the path written, or null when there is no usable id — an
 * unknown session is simply not recorded; downstream falls back to its next-best source.
 */
export function writeSessionRecord(root, { sessionId, pid = process.pid, now = Date.now } = {}) {
  const id = String(sessionId ?? "");
  if (!SAFE_ID.test(id)) return null;
  const dir = join(root, SESSIONS_DIR);
  mkdirSync(dir, { recursive: true });
  sweepSessionRecords(root, { now });
  const path = sessionRecordPath(root, id);
  writeFileSync(
    path,
    `${JSON.stringify({ sessionId: id, startedAt: new Date(now()).toISOString(), pid }, null, 2)}\n`,
  );
  return path;
}

/** Every live-looking session record, newest first. */
export function readSessionRecords(root, { now = Date.now } = {}) {
  const dir = join(root, SESSIONS_DIR);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("session-") || !name.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (!SAFE_ID.test(String(r?.sessionId ?? ""))) continue;
      const at = Date.parse(r.startedAt);
      if (!Number.isFinite(at) || now() - at > SESSION_RECORD_TTL_MS) continue;
      out.push({ ...r, startedAtMs: at });
    } catch {
      /* an unreadable record identifies nothing; the next SessionStart replaces it */
    }
  }
  return out.sort((a, b) => b.startedAtMs - a.startedAtMs);
}

/** Drop records older than the TTL. Called on write, so the directory cannot grow without end. */
export function sweepSessionRecords(root, { now = Date.now } = {}) {
  const dir = join(root, SESSIONS_DIR);
  if (!existsSync(dir)) return [];
  const dropped = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("session-") || !name.endsWith(".json")) continue;
    const p = join(dir, name);
    let at = Number.NaN;
    try {
      at = Date.parse(JSON.parse(readFileSync(p, "utf8"))?.startedAt);
    } catch {
      at = Number.NaN;
    }
    if (Number.isFinite(at) && now() - at <= SESSION_RECORD_TTL_MS) continue;
    try {
      rmSync(p, { force: true });
      dropped.push(name);
    } catch {
      /* best effort */
    }
  }
  return dropped;
}
