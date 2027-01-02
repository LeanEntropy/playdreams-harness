// chat_read's long poll: chat_read {wait_ms} waits up to wait_ms (at most WAIT_MAX_MS) for an artist
// message or a peer note, and answers as soon as one is there.
export const WAIT_MAX_MS = 300_000;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export const clampWait = (v) =>
  Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), WAIT_MAX_MS) : 0;

/**
 * createListen({ read, now, sleep, intervalMs }) → async ({ session, wait_ms }) → a chat_read result.
 * `read(session)` is one host read → { ok, messages, peer? } or { ok: false, result } (an error
 * result to return as is).
 */
export function createListen({ read, now = Date.now, sleep = delay, intervalMs = 1000 }) {
  return async ({ session, wait_ms } = {}) => {
    const until = now() + clampWait(wait_ms);
    for (;;) {
      const r = await read(session);
      if (!r.ok) return r.result;
      const peer = r.peer?.length ? { peer: r.peer } : {};
      if (r.messages.length || peer.peer || now() >= until)
        return { messages: r.messages, ...peer };
      await sleep(intervalMs);
    }
  };
}
