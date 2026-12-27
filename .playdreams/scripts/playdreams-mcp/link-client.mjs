// Link client: how a playdreams process (host or attached) talks to the host worker over loopback.
// Register, long-poll for its own chat, chat calls, forwarded tool actions. Of the studio files it
// reads only the session token (host.json is read by studio-host-lock.mjs attachToHost); it writes
// none. In-process `fetch` only, never a spawn. The token travels in a header and is never logged.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { GEN_HEADER, LINK_SECRET_HEADER, POLL_MAX_MS, TOKEN_HEADER } from "./live-stream.mjs";
import { studioPaths } from "./studio-paths.mjs";

/** A link process's own key: 32 random bytes, kept in process memory, sent on every register. */
export const newLinkKey = () => randomBytes(32).toString("hex");

/** The link token from its file, or null when it is absent (the host has not minted one yet). */
export function readLinkToken(root, opts) {
  try {
    const t = readFileSync(studioPaths(root, opts).linkToken, "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

class LinkError extends Error {
  constructor(status, code, error) {
    super(
      typeof error === "string" && error
        ? error
        : `link request failed: ${status} ${code ?? ""}`.trim(),
    );
    this.status = status;
    this.code = code;
  }
}

/**
 * createLinkClient({ port, token, generation, link, key, fetchImpl, pollTimeoutMs }) →
 * (`generation` is the host's nonce, sent as x-pd-generation)
 * { register(), poll(), chat(op, body), action(name, args, meta), run({ onMessages, onLost }),
 * stop() }.
 * Any non-2xx answer rejects with a LinkError carrying `status` and the server's `code`; `sent`
 * is true when no whole answer came and the host may have received the request.
 */
export function createLinkClient({
  port,
  token,
  generation,
  link,
  key = newLinkKey(),
  fetchImpl = fetch,
  pollTimeoutMs = POLL_MAX_MS,
}) {
  const base = `http://127.0.0.1:${port}`;
  const ac = new AbortController();
  let stopped = false;
  const headers = {
    [TOKEN_HEADER]: token,
    [GEN_HEADER]: String(generation),
    "content-type": "application/json",
  };
  // This link's per-link secret: from the register response, process memory only, never returned.
  let secret = null;
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: secret ? { ...headers, [LINK_SECRET_HEADER]: secret } : headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ac.signal,
      });
    } catch (e) {
      const err = new LinkError(0, e?.name === "AbortError" ? "ABORTED" : "UNREACHABLE");
      // Only a refused connection proves that the host never got the request (a paid call may run).
      err.sent = e?.cause?.code !== "ECONNREFUSED";
      throw err;
    }
    const json = await res.json().catch(() => null);
    if (!json) {
      // The host got the request, and its answer broke off: whatever it did may have happened.
      const text = `the studio's answer could not be read (HTTP ${res.status})`;
      throw Object.assign(new LinkError(res.status, "BAD_ANSWER", text), { sent: true });
    }
    if (!res.ok) throw new LinkError(res.status, json?.code, json?.error);
    return json;
  }
  const id = encodeURIComponent(link.linkId);
  const client = {
    /** Register (again, with `next` replacing the link summary when given). */
    register: async (next) => {
      if (next) link = next;
      const { secret: minted, ...rest } = await call("POST", "/api/link/register", {
        ...link,
        key,
      });
      if (typeof minted === "string") secret = minted;
      return rest;
    },
    poll: () => call("GET", `/api/link/${id}/poll?timeout=${pollTimeoutMs}`),
    /** op: read | touch | reply | ask — the host's chat store, as this link. */
    chat: (op, body) => call("POST", `/api/link/${id}/chat/${op}`, body ?? {}),
    /** A tool call forwarded to the host's action registry; resolves with the handler's result. */
    action: async (name, args, meta = {}) =>
      (
        await call("POST", `/api/link/${id}/action/${encodeURIComponent(name)}`, {
          args: args ?? {},
          chatId: meta.chatId,
        })
      ).result,
    /** Poll until stopped. `onLost(err)` fires once when the host stops answering or fences us. */
    async run({ onMessages = () => {}, onLinks = () => {}, onLost = () => {} } = {}) {
      while (!stopped) {
        try {
          const r = await client.poll();
          onLinks(r.links ?? []);
          if (r.messages?.length) onMessages(r.messages);
        } catch (e) {
          if (stopped) return;
          // 404: the host forgot us (a restarted worker); register again and carry on.
          if (e.status === 404) {
            try {
              await client.register();
              continue;
            } catch (e2) {
              if (!stopped) onLost(e2);
              return;
            }
          }
          onLost(e);
          return;
        }
      }
    },
    stop() {
      stopped = true;
      ac.abort();
    },
  };
  return client;
}
