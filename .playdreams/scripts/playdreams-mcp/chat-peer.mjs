// The agent mailbox (plan 4.11, behind studio.agentMailbox): notes between sessions of one project,
// e.g. the orchestrator and the dedicated Jen, which Claude Code's own cross-session messages hold
// back when their permission classes differ. A note is a chat-store message with origin "agent":
//   - agent_send {to, text, reply_to?}: `to` is a verified role ("jen", "orchestrator") or a link
//     id; no live recipient → refused at once (no queue, no fallback). 8 KB UTF-8 per note; a
//     secret shape is redacted and flagged (a known key value is refused by the sink guard);
//     reply_to names a note between the same two links.
//   - Delivery goes straight to the recipient (never the router): a channel link gets a kind=agent
//     frame, a pull link finds it in chat_read's `peer[]` (never `messages[]`). Reading one taints
//     the reader (chat-provenance.mjs).
//   - Restore: an unread note goes back only to a link with its recipient's id and claude process;
//     when that process is gone it expires (audited "undelivered: recipient closed").
import { randomBytes } from "node:crypto";
import { containsSecretShape, redactSecrets } from "../lib/redact-secrets.mjs";
import { fail } from "./chat-input.mjs";
import { isLinkId } from "./link-hub.mjs";

export const MAX_NOTE_BYTES = 8 * 1024;
export const PEER_READ_LIMIT = 10;
export const READ_MAX_BYTES = 64 * 1024;
const ROLES = new Set(["jen", "orchestrator"]);

/** The peer[] row: who sent it and when; the text is data, marked as not the user's. */
export const peerRow = (m) => ({
  chat_id: m.chatId,
  from: m.from?.role ?? m.from?.linkId ?? "agent",
  text: m.text,
  at: m.at,
  ...(m.replyTo ? { reply_to: m.replyTo } : {}),
  ...(m.redacted ? { redacted: true } : {}),
});

/** Cap a read: artist rows first (as given), then peer rows, `READ_MAX_BYTES` of text in all. */
export function capRead(messages, peer) {
  let left = READ_MAX_BYTES;
  const fit = (rows) =>
    rows.filter((r) => {
      const n = Buffer.byteLength(String(r.text ?? ""));
      if (n > left) return false;
      left -= n;
      return true;
    });
  const m = fit(messages);
  return { messages: m, peer: fit(peer.slice(0, PEER_READ_LIMIT)) };
}

/**
 * createPeer({ hub, msgs, now, iso, linkInfo, dispatch, setState, say, isAlive }) → { send, isPeer,
 * routeRestored }. `dispatch(m, target, event)` is the router's delivery.
 */
export function createPeer({ hub, msgs, now, iso, linkInfo, dispatch, setState, say, isAlive }) {
  const ident = (linkId) => {
    const l = linkInfo(linkId);
    return l ? { linkId, role: l.role ?? null, claudePid: l.claudePid ?? null } : null;
  };
  function recipient(to, from) {
    let id = null;
    if (ROLES.has(to)) id = hub.list().find((l) => l.role === to)?.linkId ?? null;
    else if (typeof to === "string" && isLinkId(to) && hub.has(to)) id = to;
    if (!id) throw fail(404, "NO_RECIPIENT", `no live session for "${to}": nothing was sent`);
    if (id === from) throw fail(400, "SELF", "a note to yourself is not sent");
    return ident(id);
  }
  return {
    send(linkId, { to, text, replyTo } = {}) {
      if (typeof text !== "string" || !text.trim())
        throw fail(400, "BAD_NOTE", "a note needs text");
      if (Buffer.byteLength(text) > MAX_NOTE_BYTES)
        throw fail(413, "NOTE_TOO_LARGE", `a note is at most ${MAX_NOTE_BYTES} bytes`);
      const from = ident(linkId);
      if (!from) throw fail(404, "UNKNOWN_LINK", "register the link first");
      const dest = recipient(to, linkId);
      if (replyTo !== undefined) {
        const r = msgs.get(replyTo);
        const pair = [r?.from?.linkId, r?.to?.linkId].sort().join();
        if (r?.origin !== "agent" || pair !== [linkId, dest.linkId].sort().join())
          throw fail(
            400,
            "BAD_REPLY_TO",
            "reply_to must name a note between the same two sessions",
          );
      }
      const clean = redactSecrets(text);
      const redacted = clean !== text || containsSecretShape(clean);
      const m = {
        chatId: `peer_${now().toString(36)}_${randomBytes(4).toString("hex")}`,
        tabId: null,
        text: redacted ? clean : text,
        sender: `agent:${from.role ?? linkId}`,
        at: iso(),
        state: "new",
        origin: "agent",
        from,
        to: dest,
        targetLinkId: null,
        former: new Set(),
        ...(replyTo ? { replyTo } : {}),
        ...(redacted ? { redacted: true } : {}),
      };
      msgs.set(m.chatId, m);
      say({
        kind: "peer",
        chatId: m.chatId,
        from: m.sender,
        to: dest.role ?? dest.linkId,
        text: m.text,
        at: m.at,
      });
      dispatch(m, dest.linkId, "sent");
      return {
        chatId: m.chatId,
        to: dest.role ?? dest.linkId,
        state: m.state,
        ...(redacted ? { redacted: true } : {}),
      };
    },
    /** A restored, queued note: back to its exact recipient, or expired once that process is gone. */
    routeRestored(m) {
      const want = m.to ?? {};
      const back = m.held?.linkId ?? want.linkId;
      if (back && hub.has(back) && (linkInfo(back)?.claudePid ?? null) === (want.claudePid ?? null))
        return dispatch(m, back, "resumed");
      if (want.claudePid && isAlive(want.claudePid) && now() < (m.held?.until ?? 0)) return;
      m.held = null;
      setState(m, "expired", "undelivered: recipient closed");
      say({
        kind: "peer-expired",
        chatId: m.chatId,
        text: "undelivered: recipient closed",
        at: iso(),
      });
    },
  };
}
