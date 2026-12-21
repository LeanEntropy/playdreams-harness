// chat_read's long-poll and listener mode (lib/studio-listener.mjs holds the status rules).
//   chat_read {wait_ms}               waits up to wait_ms (capped at WAIT_MAX_MS) for an artist
//                                     message, returning early on the first; idle = one call per window.
//   chat_read {listener: "jen"}       claims the studio's one listener slot → listener_id jen-xxxxxxxx;
//   chat_read {listener: <that id>}   every later call passes it. Each call beats the heartbeat record.
// A listener call answers `stop: true` with a `reason` when the listener must exit: studio-closed,
// launcher-session (a channel-push session owns the chat), duplicate (another live listener), idle-cap.
// A plain chat_read from the same MCP process while its listener is alive reads nothing: the listener
// owns this session's studio chat, so the main session never races it for a message.

import { pidAlive } from "../lib/studio-host-live.mjs";
import {
  clearListener,
  HANDLING_TTL_MS,
  IDLE_CAP_MS,
  isListenerId,
  LISTENER_SLACK_MS,
  listenerStatus,
  newListenerId,
  readListener,
  recordAlive,
  WAIT_MAX_MS,
  writeBeat,
} from "../lib/studio-listener.mjs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const CHECK_MS = 15_000;

export const clampWait = (v) =>
  Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), WAIT_MAX_MS) : 0;

/**
 * createListen({ read, root, now, sleep, isAlive, pid, claudePid, intervalMs }) → async ({ session,
 * listener, wait_ms }) → a chat_read result. `read(session, { peer })` is one host read → { ok, messages, peer? } or
 * { ok: false, result } (an error result to return as is).
 */
export function createListen({
  read,
  root,
  now = Date.now,
  sleep = delay,
  isAlive = pidAlive,
  pid = process.pid,
  claudePid = null,
  intervalMs = 1000,
}) {
  const iso = () => new Date(now()).toISOString();
  const status = () => listenerStatus(root, { now, isAlive });
  const stop = (reason, extra = {}) => ({ messages: [], stop: true, reason, ...extra });

  // `peer`: also claim peer notes (chat-peer.mjs); a listener never does (they wait for the session).
  async function poll(session, waitMs, onCheck, peer = true) {
    const start = now();
    let checked = start;
    for (;;) {
      const r = await read(session, { peer });
      if (!r.ok) return r;
      const notes = r.peer?.length ? { peer: r.peer } : {};
      if (r.messages.length || notes.peer || now() - start >= waitMs)
        return { ok: true, messages: r.messages, ...notes };
      if (onCheck && now() - checked >= CHECK_MS) {
        checked = now();
        const halt = onCheck();
        if (halt) return { ok: true, halt };
      }
      await sleep(intervalMs);
    }
  }

  async function asListener(session, listener, waitMs) {
    if (!root) return stop("no-root");
    const id = listener === "jen" ? newListenerId() : listener;
    const s = status();
    if (s.studio === "closed") {
      clearListener(root, id);
      return stop("studio-closed", { listener_id: id });
    }
    if (s.kind === "launcher") {
      clearListener(root, id);
      return stop("launcher-session", { listener_id: id });
    }
    const rec = readListener(root);
    if (rec && rec.id !== id && recordAlive(rec, { now, isAlive }))
      return stop("duplicate", { live_listener: rec.id });
    const mine = rec?.id === id ? rec : null;
    const idleSince = mine?.idleSince ?? iso();
    if (now() - Date.parse(idleSince) >= IDLE_CAP_MS) {
      clearListener(root, id);
      return stop("idle-cap", { listener_id: id });
    }
    const base = {
      id,
      role: "jen",
      pid,
      claudePid,
      startedAt: mine?.startedAt ?? iso(),
      idleSince,
    };
    const beat = (state, ttlMs, extra = {}) =>
      writeBeat(root, { ...base, state, ttlMs, ...extra }, now);
    beat("waiting", waitMs + LISTENER_SLACK_MS);
    const r = await poll(
      session,
      waitMs,
      () => {
        const c = status();
        if (c.studio === "closed") return "studio-closed";
        if (c.kind === "launcher") return "launcher-session";
        return null;
      },
      false,
    );
    if (r.halt) {
      clearListener(root, id);
      return stop(r.halt, { listener_id: id });
    }
    if (!r.ok) return r.result;
    if (r.messages.length) {
      beat("handling", HANDLING_TTL_MS, { idleSince: iso() });
      return { messages: r.messages, listener_id: id };
    }
    beat("waiting", waitMs + LISTENER_SLACK_MS);
    return { messages: [], listener_id: id, waited_ms: waitMs };
  }

  return async ({ session, listener, wait_ms } = {}) => {
    if (listener !== undefined) {
      if (listener !== "jen" && !isListenerId(listener))
        return stop("bad-listener", {
          hint: 'pass listener: "jen" first, then the listener_id it returns',
        });
      return asListener(session, listener, clampWait(wait_ms ?? WAIT_MAX_MS));
    }
    if (root) {
      const rec = readListener(root);
      if (rec && rec.pid === pid && recordAlive(rec, { now, isAlive }))
        return {
          messages: [],
          listener: rec.id,
          note: `the background Jen listener ${rec.id} handles this session's studio chat; do not read`,
        };
    }
    const r = await poll(session, clampWait(wait_ms));
    return r.ok ? { messages: r.messages, ...(r.peer ? { peer: r.peer } : {}) } : r.result;
  };
}

/**
 * Wrap a tool call: a successful studio_open answers the listener status too (`listener`: the
 * lib/studio-listener.mjs status, `spawn` its decision), so every open checks before it spawns.
 */
export function withListenerStatus(call, root, opts = {}) {
  return async (name, args, ctx) => {
    const res = await call(name, args, ctx);
    const sc = res?.structuredContent;
    if (name !== "studio_open" || !root || res?.isError || !sc?.opened) return res;
    const { studio, listener, kind, id, state, spawn, line } = listenerStatus(root, opts);
    const out = { ...sc, listener: { studio, listener, kind, id, state, spawn, line } };
    return {
      ...res,
      structuredContent: out,
      content: [{ type: "text", text: JSON.stringify(out) }],
    };
  };
}
