// Which studio links have a live rewake waiter (hooks/studio-rewake.mjs), so the page can say
// "Jen is listening" or "Jen is away". Read on the host worker's 1 s tick only, never on a request:
// one readdir of the small rewake dir plus the pidfiles in it. Display only, never delivery.
// Waiter files: claude-<claudePid>.pid = JSON { pid, claudePid, session, since }; an earlier
// version's <session>.pid = a plain pid. Never throws.
import nodeFs from "node:fs";
import { join } from "node:path";
import { REWAKE_REL } from "../lib/studio-host-live.mjs";
import { readListener, recordAlive } from "../lib/studio-listener.mjs";
import { pidAlive } from "./studio-host.mjs";

const PROC = /^claude-(\d{1,10})\.pid$/;
const LEGACY = /^([A-Za-z0-9_-]{1,128})\.pid$/;

function readLock(fs, file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Number.isSafeInteger(v)) return { pid: v };
    return v && Number.isSafeInteger(v.pid) ? v : null;
  } catch {
    return null;
  }
}

/** The live waiters in `dir` → [{ claudePid?, session? }]. */
export function liveWaiters(dir, { isAlive = pidAlive, fs = nodeFs } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const proc = PROC.exec(name);
    const legacy = proc ? null : LEGACY.exec(name);
    if (!proc && !legacy) continue;
    const lock = readLock(fs, join(dir, name));
    if (!lock || !isAlive(lock.pid)) continue;
    if (proc) out.push({ claudePid: Number(proc[1]), session: lock.session ?? null });
    else out.push({ session: legacy[1] });
  }
  return out;
}

/**
 * The link ids that a message reaches without the artist typing in a terminal, in `root` (the
 * studio home the host serves): a live waiter in the rewake dir, matched by claudePid first (a link
 * whose stored session went stale after /clear still matches), then by session (the link's own or
 * its chat_read binding); a link whose channel push is proven (`proven`, link ids); or the link of
 * the Claude Code process whose background Jen listener is live (lib/studio-listener.mjs).
 */
export function listeningOf(
  root,
  links,
  { isAlive, fs, sessionOf = () => null, proven = null, listenerOf = readListenerAlive } = {},
) {
  const waiters = liveWaiters(join(root, REWAKE_REL), { isAlive, fs });
  let listener = null;
  try {
    listener = listenerOf(root, { isAlive });
  } catch {}
  const out = new Set();
  for (const l of links) {
    const sessions = [l.session, sessionOf(l.linkId)].filter(Boolean);
    const hit = waiters.some((w) =>
      w.claudePid && l.claudePid ? w.claudePid === l.claudePid : sessions.includes(w.session),
    );
    const pushed = l.channel === true && proven?.has?.(l.linkId) === true;
    const heard = listener?.claudePid && listener.claudePid === l.claudePid;
    if (hit || pushed || heard) out.add(l.linkId);
  }
  return out;
}

/** The live background listener record, or null. */
function readListenerAlive(root, { isAlive } = {}) {
  const rec = readListener(root);
  return recordAlive(rec, isAlive ? { isAlive } : {}) ? rec : null;
}
