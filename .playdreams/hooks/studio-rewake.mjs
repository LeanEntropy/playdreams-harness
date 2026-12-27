// Studio rewake (Stop, and SessionStart "clear|resume", each registered with "asyncRewake": true,
// OUTSIDE stop-dispatch so it never delays a turn end). Phase 0 proved an asyncRewake hook that
// exits 2 wakes an idle Claude Code session started without the dev-channels flag. So after a turn
// ends (or a /clear starts a new session) this hook waits, up to `studio.wakeHours` (default 8 h,
// studio-rewake-wait.mjs), for a studio chat message
// for THIS Claude Code process, and exits 2 (one stderr line naming chat_read with the process's
// CURRENT session, never the message text) when one arrives; otherwise it exits 0.
//
// FAST EXIT FIRST (a few fs reads, no spawn, no write): exit 0 unless the project has a LIVE studio
// host (lib/studio-host-live.mjs). Then it records the process's current session
// (claude-<claudePid>.session.json), and waits only when the project settings register this hook for
// the event that ran it only with asyncRewake (registeredAsync: a synchronous copy would hold the
// turn end; an event registered without it just records). A channel-push session waits too: a
// pushed message it never confirms turns claimable after the 60 s confirm timeout, which wakes it.
// A lost host is waited out for HOST_LOSS_MS (the next host restores the queue).
//
// OFF SWITCH: PLAYDREAMS_STUDIO_WAKE=0 in the environment = never wait. A finished `claude -p` stays
// open as long as this hook runs, and Claude Code documents no sign by which a hook could tell such a
// session from one with a user (docs checked 2026-12-25, 2.1.358). The dedicated Jen ignores it: she
// may inherit it from the session that opened her, and she exists to listen.
//
// ONE WAITER PER CLAUDE CODE PROCESS (claudePid, lib/claude-pid.mjs). /clear keeps the process and
// its MCP server but changes the session id (probe 2026-11-22, 2.1.330: a running async Stop hook
// survives /clear, so a pre-clear waiter and a new one would both wake for one message). So the
// pidfile is claude-<claudePid>.pid and the newest waiter takes it over even from a live owner
// (the old one ends "superseded"); the woke ledger claude-<claudePid>.woke.json holds every chat id
// that woke this process under any session; matching is by session OR claudePid (mineChatIds). With
// no claudePid it falls back to the session-keyed pidfile (a live owner wins) and <session>.woke.json.
// Import-light: node builtins and builtins-only libs. Never throws.
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { claudePidOf } from "../scripts/lib/claude-pid.mjs";
import {
  liveHostSync,
  pidAlive,
  REWAKE_REL,
  studioHomeOf,
} from "../scripts/lib/studio-host-live.mjs";
import {
  mineChatIds,
  readInboxIndex,
  STUDIO_PRELOAD_HINT,
} from "../scripts/lib/studio-inbox-context.mjs";
import { credentialHash, readState as readJenState } from "../scripts/lib/studio-jen-state.mjs";
import { readListener, recordAlive } from "../scripts/lib/studio-listener.mjs";
import { readConfig } from "../scripts/playdreams-mcp/config.mjs";
import {
  acquire,
  pidIn,
  procFile,
  readCurrentSession,
  readText,
  readWoke,
  release,
  takeLock,
  writeCurrentSession,
  writeWoke,
} from "./studio-rewake-lock.mjs";
import { capMsOf, intervalAt, LIVENESS_MS } from "./studio-rewake-wait.mjs";

// Under the studio HOME (the primary checkout), so the host sees every worktree session's waiter.
export { REWAKE_REL };

const rewakeDir = (root) => join(studioHomeOf(root), REWAKE_REL);
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
/** How long a waiter outlives a lost host, waiting for the next one. */
export const HOST_LOSS_MS = 15 * 60_000;

const SELF_RE = /(?:^|[\\/"'\s])studio-rewake\.mjs(?:["'\s]|$)/;

/**
 * True only when the project settings register this hook for `event`, and every registration there
 * carries `asyncRewake: true`. The payload carries no async marker, so the registration is the only
 * signal: a synchronous copy would hold the turn end for hours, so it never waits (fail closed).
 */
export function registeredAsync(root, event = "Stop") {
  const entries = [];
  for (const name of ["settings.json", "settings.local.json"]) {
    const text = readText(join(root, ".claude", name));
    if (text === null) continue;
    let groups;
    try {
      groups = JSON.parse(text)?.hooks?.[event];
    } catch {
      return false;
    }
    if (!Array.isArray(groups)) continue;
    for (const g of groups)
      for (const e of Array.isArray(g?.hooks) ? g.hooks : [])
        if (SELF_RE.test(String(e?.command ?? ""))) entries.push(e);
  }
  return entries.length > 0 && entries.every((e) => e.asyncRewake === true);
}

const EVENTS = new Set(["Stop", "SessionStart"]);

/**
 * The fast check. → `{ root, session, claudePid }` when this process should wait, else null. Exits
 * with no write unless a studio host is live; then records this process's current session first.
 */
export function shouldPoll(
  payload,
  { env = process.env, isAlive = pidAlive, now = Date.now, claudePid } = {},
) {
  try {
    const session = payload?.session_id;
    if (typeof session !== "string" || !SESSION_RE.test(session)) return null;
    const event = EVENTS.has(payload?.hook_event_name) ? payload.hook_event_name : "Stop";
    const root = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
    // The dedicated Jen session waits for a host that is not up yet (a cold start, a restart);
    // every other session exits at once with no host.
    const jen = isDedicatedJen(root, env);
    if (!liveHostSync(root, { isAlive }) && !jen) return null;
    const dir = rewakeDir(root);
    const proc = claudePid !== undefined ? claudePid : claudePidOf({ env, cacheDir: dir, isAlive });
    if (proc) writeCurrentSession(dir, proc, session, new Date(now()).toISOString(), process.pid);
    if (env.PLAYDREAMS_STUDIO_WAKE?.trim() === "0" && !jen) return null;
    if (!registeredAsync(root, event)) return null;
    // A push-proven session still waits: a push it never confirms (a busy turn, a dropped
    // notification) turns claimable after the confirm timeout, and only this waiter wakes it then.
    return { root, session, claudePid: proc ?? null, ...(jen ? { reconnect: true } : {}) };
  } catch {
    return null;
  }
}

/**
 * Wait for a message for this process (`claudePid`) or, without one, for `session`. → `{ outcome,
 * session }`: "woke" | "cap" | "busy" (another poller) | "superseded" (its pidfile was taken over) |
 * "host-gone" | "claude-gone" | "host-new" (`reconnect`: a new host came up, the dedicated Jen
 * re-registers); `session` is the one to name in the wake line (the process's current session).
 * The cap defaults to the config's `studio.wakeHours`; polls every 500 ms for 10 min, then every 2 s
 * (`intervalMs` fixes it); every 10 s a dead host or a dead Claude Code (claudePid) ends the wait.
 * `now`/`sleep` are injectable.
 */
export async function poll({
  root,
  session,
  claudePid = null,
  capMs,
  intervalMs,
  now = Date.now,
  sleep = delay,
  isAlive = pidAlive,
  pid = process.pid,
  reconnect = false,
}) {
  const dir = rewakeDir(root);
  const cap = capMs ?? capMsOf(readConfig(root));
  const since = new Date(now()).toISOString();
  const file = claudePid
    ? takeLock(dir, { claudePid, session, pid, since })
    : acquire(dir, session, pid, isAlive);
  if (!file) return { outcome: "busy", session };
  const current = () => (claudePid ? (readCurrentSession(dir, claudePid) ?? session) : session);
  try {
    const wokeFile = claudePid
      ? procFile(dir, claudePid, "woke.json")
      : join(dir, `${session}.woke.json`);
    const start = now();
    let hostAt = start;
    let hostLostAt = null;
    const firstHost = liveHostSync(root, { isAlive })?.nonce ?? null;
    for (;;) {
      if (pidIn(file) !== pid) return { outcome: "superseded", session };
      const cur = current();
      const woke = readWoke(wokeFile);
      const fresh = mineChatIds(readInboxIndex(root), cur, claudePid).filter(
        (id) => !woke.includes(id),
      );
      // A live background Jen listener for this process claims them: waking the main session too
      // would race it. Nothing is marked woke then, so a listener that dies before claiming still
      // leaves the message able to wake this session on a later round.
      if (fresh.length && !listenerOwns(root, claudePid, { now, isAlive })) {
        if (pidIn(file) !== pid) return { outcome: "superseded", session };
        writeWoke(wokeFile, [...woke, ...fresh], pid);
        return { outcome: "woke", session: cur };
      }
      const elapsed = now() - start;
      if (elapsed >= cap) return { outcome: "cap", session };
      if (now() - hostAt >= LIVENESS_MS) {
        if (claudePid && !isAlive(claudePid)) return { outcome: "claude-gone", session };
        // A host restart (a crash, an update, the host session closing) is waited out for a while:
        // the next host restores the queue, and this session stays reachable through it.
        const host = liveHostSync(root, { isAlive });
        // A host restart (or a cold start) loses this session's link: Jen re-registers by a read.
        if (reconnect && host && host.nonce !== firstHost)
          return { outcome: "host-new", session: cur };
        if (host) hostLostAt = null;
        else if (hostLostAt == null) hostLostAt = now();
        else if (now() - hostLostAt >= HOST_LOSS_MS) return { outcome: "host-gone", session };
        hostAt = now();
      }
      await sleep(intervalMs ?? intervalAt(elapsed));
    }
  } finally {
    release(file, pid);
  }
}

/**
 * Does a live background Jen listener (lib/studio-listener.mjs) own this Claude Code process's
 * studio chat? Matched by claudePid when both sides know it; either unknown → any live listener.
 */
export function listenerOwns(root, claudePid, opts = {}) {
  const rec = readListener(root);
  if (!recordAlive(rec, opts)) return false;
  return !claudePid || !rec.claudePid || rec.claudePid === claudePid;
}

/**
 * Is this the harness-launched Jen session of the current generation? Its launch credential
 * (PLAYDREAMS_STUDIO_LAUNCH) must hash to the one the wrapper recorded (lib/studio-jen-state.mjs).
 */
export function isDedicatedJen(root, env = process.env) {
  const m = String(env?.PLAYDREAMS_STUDIO_LAUNCH ?? "").match(/^(\d{1,15})\.([a-f0-9]{64})$/);
  if (!m) return false;
  const r = readJenState(root);
  const s = r.ok ? r.state : null;
  return (
    !!s?.active && s.generation === Number(m[1]) && s.active.credentialHash === credentialHash(m[2])
  );
}

/** Re-arm at the cap: the verified dedicated Jen only, unless studio.jen.rearmAtCap is false. */
export function rearmAtCap(root, env = process.env) {
  if (!isDedicatedJen(root, env)) return false;
  return readConfig(root)?.studio?.jen?.rearmAtCap !== false;
}

/** The dedicated Jen's line at the wake cap: one short turn re-arms her waiter past 12 h. */
export const REARM_LINE =
  "studio: still listening for the artist; nothing is waiting. End this turn to keep listening.\n";

/** The dedicated Jen's line when a new studio host comes up: one read re-registers her link. */
export const reconnectLine = (session) =>
  `studio: the studio host restarted; call chat_read {session: ${session}} once to reconnect, then end your turn. ${STUDIO_PRELOAD_HINT}\n`;

/** The one stderr line for a wake: the tool to call, never the message. */
export const wakeLine = (session) =>
  `studio: an artist message is waiting, call chat_read {session: ${session}}; ${STUDIO_PRELOAD_HINT}\n`;

if (isEntrypoint(import.meta.url)) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    raw += d;
  });
  process.stdin.on("end", async () => {
    let payload = {};
    try {
      payload = JSON.parse(raw || "{}");
    } catch {
      /* no payload: no session, fast exit */
    }
    const target = shouldPoll(payload);
    if (!target) process.exit(0);
    let r = { outcome: "error" };
    try {
      r = await poll(target);
    } catch {
      /* never fail a turn end */
    }
    if (r.outcome === "cap" && rearmAtCap(target.root)) {
      process.stderr.write(REARM_LINE, () => process.exit(2));
      return;
    }
    if (r.outcome === "host-new") {
      process.stderr.write(reconnectLine(r.session ?? target.session), () => process.exit(2));
      return;
    }
    if (r.outcome !== "woke") process.exit(0);
    process.stderr.write(wakeLine(r.session ?? target.session), () => process.exit(2));
  });
}
