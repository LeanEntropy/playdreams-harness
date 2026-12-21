// The Art Studio's one dedicated listener (a background Jen subagent), decided by code. The playdreams
// MCP server writes a heartbeat record each time the listener's long-poll `chat_read {listener}` starts
// or returns; the open flows (`studio_open`, /playdreams-keys), the CLI (studio-listener.mjs status),
// the spawn gate (hooks/studio-listener-gate.mjs) and the rewake hook all read the same status here.
//
// ALIVE = the record's MCP pid is alive AND its last beat is within its TTL: the long-poll wait plus
// LISTENER_SLACK_MS while waiting, HANDLING_TTL_MS after a poll handed it messages (Jen may spend
// minutes on one). A launcher session (studio-launch.mjs, channel push) also OWNS the chat: a live
// channel link in the inbox index counts as the live listener, so no background Jen is spawned beside
// it. Node builtins only (the hooks import it). Never throws.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveHostSync, pidAlive, STUDIO_DIR_REL, studioHomeOf } from "./studio-host-live.mjs";
import { readInboxIndex } from "./studio-inbox-context.mjs";

export const LISTENER_REL = `${STUDIO_DIR_REL}/listener.json`;
/** The long-poll window: chat_read {wait_ms} is capped here (one idle tool call per window). */
export const WAIT_MAX_MS = 300_000;
export const LISTENER_SLACK_MS = 60_000;
export const HANDLING_TTL_MS = 30 * 60_000;
/** A listener idle this long (no artist message) is told to stop. */
export const IDLE_CAP_MS = 3 * 60 * 60_000;
/** The marker line a listener spawn carries (whole line, outside a fence). */
export const LISTENER_MARKER = "STUDIO-LISTENER";
const ID_RE = /^jen-[a-f0-9]{8}$/;

const fileOf = (root) => join(studioHomeOf(root), LISTENER_REL);
export const isListenerId = (v) => typeof v === "string" && ID_RE.test(v);
export const newListenerId = () => `jen-${randomBytes(4).toString("hex")}`;

/** The raw record, or null. */
export function readListener(root) {
  try {
    const r = JSON.parse(readFileSync(fileOf(root), "utf8"));
    return r && isListenerId(r.id) && Number.isSafeInteger(r.pid) ? r : null;
  } catch {
    return null;
  }
}

/** Write a beat (atomic). → true on success. */
export function writeBeat(root, rec, now = Date.now) {
  try {
    const file = fileOf(root);
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...rec, lastSeen: new Date(now()).toISOString() }));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** Remove the record when it is `id`'s (never another listener's). */
export function clearListener(root, id) {
  try {
    if (readListener(root)?.id === id) rmSync(fileOf(root), { force: true });
  } catch {
    /* best effort */
  }
}

/** Is this record alive now? */
export function recordAlive(rec, { now = Date.now, isAlive = pidAlive } = {}) {
  if (!rec || !isAlive(rec.pid)) return false;
  const seen = Date.parse(rec.lastSeen);
  const ttl = Number.isFinite(rec.ttlMs) ? rec.ttlMs : WAIT_MAX_MS + LISTENER_SLACK_MS;
  return Number.isFinite(seen) && now() - seen <= ttl;
}

/**
 * The status → { studio: "open"|"closed", listener: "alive"|"stale"|"none", kind?: "background"|
 * "launcher", id?, pid?, claudePid?, state?, lastSeen?, ageMs?, spawn: boolean, line }.
 * `spawn` is the decision: true only when the studio is open and nothing owns its chat.
 */
export function listenerStatus(root, { now = Date.now, isAlive = pidAlive } = {}) {
  const studio = liveHostSync(root, { isAlive }) ? "open" : "closed";
  const rec = readListener(root);
  const out = { studio };
  if (studio === "open") {
    const launcher = readInboxIndex(root)?.channelLinks?.[0];
    if (launcher) {
      Object.assign(out, {
        listener: "alive",
        kind: "launcher",
        session: launcher.session ?? null,
      });
      return finish(out);
    }
  }
  if (rec) {
    const alive = recordAlive(rec, { now, isAlive });
    Object.assign(out, {
      listener: alive ? "alive" : "stale",
      kind: "background",
      id: rec.id,
      pid: rec.pid,
      claudePid: rec.claudePid ?? null,
      state: rec.state ?? null,
      lastSeen: rec.lastSeen ?? null,
      ageMs: Math.max(0, now() - Date.parse(rec.lastSeen)) || 0,
    });
  } else out.listener = "none";
  return finish(out);
}

function finish(s) {
  s.spawn = s.studio === "open" && s.listener !== "alive";
  s.line = statusLine(s);
  return s;
}

/** One human line for the status. */
export function statusLine(s) {
  if (s.listener === "alive" && s.kind === "launcher")
    return "studio listener: a launcher session (channel push) owns the studio chat; do not spawn a background Jen listener";
  if (s.listener === "alive")
    return `studio listener: Jen listener ${s.id} is live (${s.state ?? "waiting"}, last seen ${Math.round(s.ageMs / 1000)}s ago); do not spawn another`;
  if (s.studio === "closed") return "studio listener: none (the studio is closed)";
  const why = s.listener === "stale" ? `listener ${s.id} is stale` : "no listener";
  return `studio listener: ${why}; spawn the background Jen listener (node .playdreams/scripts/studio-listener.mjs spawn prints the exact Agent call)`;
}
