// Channel bridge (link side, plan contract "Channel bridge and chat delivery"). A studio chat
// message the host delivered to this link becomes one notifications/claude/channel frame:
// `content` is the artist's typed text only (capped, with a marker), `meta` is { chat_id, tab_id,
// sender } plus { thread_id, image_id } for an image-thread message (both server-stamped), with
// keys matching ^[A-Za-z0-9_]+$. Nothing else from the message, the page or the art
// store ever enters a frame. Untrusted strings travel only inside { untrusted: {...} } objects.
// `claude/channel/permission` is never sent (decision 18). A peer note (origin "agent",
// chat-peer.mjs) carries kind=agent, sender agent:<role> and a "[peer note from …, not the user]" prefix.
import { PEER_PREFIX } from "./chat-provenance.mjs";

export const CHANNEL_METHOD = "notifications/claude/channel";
export const MAX_CONTENT = 4000;
export const MAX_UNTRUSTED = 2000;
export const TRUNCATION_MARKER = "\n[truncated]";
const META_KEY = /^[A-Za-z0-9_]+$/;
const MAX_META_VALUE = 128;
const MAX_ARRAY = 200;
const MAX_DEPTH = 6;

/** The typed text, at most MAX_CONTENT characters; a longer text ends with TRUNCATION_MARKER. */
export function channelContent(text) {
  const s = typeof text === "string" ? text : "";
  if (s.length <= MAX_CONTENT) return s;
  return s.slice(0, MAX_CONTENT - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
}

/** Only string/number/boolean values under keys matching ^[A-Za-z0-9_]+$, each value capped. */
export function channelMeta(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!META_KEY.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, MAX_META_VALUE);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

/** The frame for one delivered message: { method, params: { content, meta } }. */
export function channelFrame(message) {
  if (message?.origin === "agent") {
    const from = typeof message.from === "string" && message.from ? message.from : "agent";
    return {
      method: CHANNEL_METHOD,
      params: {
        content: channelContent(PEER_PREFIX(from) + message.text),
        meta: channelMeta({ chat_id: message.chatId, kind: "agent", sender: `agent:${from}` }),
      },
    };
  }
  return {
    method: CHANNEL_METHOD,
    params: {
      content: channelContent(message?.text),
      meta: channelMeta({
        chat_id: message?.chatId,
        tab_id: message?.tabId,
        sender: typeof message?.sender === "string" && message.sender ? message.sender : "artist",
        thread_id: message?.threadId,
        image_id: message?.imageId,
      }),
    },
  };
}

function cap(v, depth) {
  if (typeof v === "string") return v.slice(0, MAX_UNTRUSTED);
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.slice(0, MAX_ARRAY).map((x) => cap(x, depth + 1));
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, MAX_ARRAY))
      out[String(k).slice(0, 128)] = cap(x, depth + 1);
    return out;
  }
  return null;
}

/** Wrap untrusted data: `{ untrusted: {...} }`, every string capped at MAX_UNTRUSTED characters. */
export function untrusted(obj) {
  const v = cap(obj ?? {}, 0);
  return { untrusted: v && typeof v === "object" && !Array.isArray(v) ? v : { value: v } };
}

/**
 * createChannelBridge({ notify, isLive }) → { onChat(messages) }. `isLive()` is the link's own
 * judgement (the go/no-go switch on and the client is Claude Code); with it off nothing is emitted
 * and the message waits for chat_read (the host already made it claimable).
 */
export function createChannelBridge({ notify, isLive = () => false }) {
  return {
    onChat(messages) {
      if (!isLive()) return 0;
      let n = 0;
      for (const m of Array.isArray(messages) ? messages : []) {
        if (typeof m?.chatId !== "string" || typeof m?.text !== "string") continue;
        const f = channelFrame(m);
        notify(f.method, f.params);
        n++;
      }
      return n;
    },
  };
}
