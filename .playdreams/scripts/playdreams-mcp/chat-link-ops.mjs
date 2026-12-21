// The chat store's per-link operations (chat-store.mjs owns the state; this file only moves it):
// touch, chat_read, chat_reply and chat_ask. Only an artist message is answerable (chat-provenance.mjs);
// the first answer wins and a retry posts nothing (chat-answer.mjs); a claim moves the peer taint.
import { randomBytes } from "node:crypto";
import { answerCheck, recordAnswer } from "./chat-answer.mjs";
import { nonEmpty, readRow } from "./chat-index.mjs";
import { askInput, replyImages, replyInput } from "./chat-input.mjs";
import { capRead, peerRow } from "./chat-peer.mjs";
import { isArtistChat, requireArtist } from "./chat-provenance.mjs";

export const READ_LIMIT = 20;
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UNREAD = new Set(["pushed", "claimable"]);

/** createLinkOps(store internals) → { touch, read, reply, ask }. */
export function createLinkOps(c) {
  const { msgs, asks, bindings, proven, taint, setState, say, owned, sync, iso, own } = c;
  const { imageExists, claudePidOf, active } = c;
  // The first answer moves it to answered (one snapshot carries the answerer); a retry posts nothing.
  function answering(linkId, chatId, kind, text) {
    const m = owned(linkId, chatId);
    requireArtist(m);
    const { duplicate } = answerCheck(m, linkId, kind, text);
    if (!duplicate && recordAnswer(m, linkId, kind, text, iso()))
      setState(m, "answered", "answered");
    active(linkId);
    return { m, duplicate };
  }
  // A claim moves the link's taint: a peer note sets it, an artist message clears it.
  const claimedBy = (linkId, m) =>
    isArtistChat(m) ? taint.clear(linkId) : taint.mark(linkId, claudePidOf(linkId));
  /** A tool call carrying `chat_id` from `linkId`: confirms or claims it when it owns it. */
  function touch(linkId, chatId) {
    const m = msgs.get(chatId);
    if (!m) return { status: "unknown" };
    if (m.targetLinkId !== linkId)
      return { status: m.former.has(linkId) ? "reassigned" : "not_owner" };
    if (m.state === "pushed") {
      setState(m, "confirmed", "confirmed");
      proven.add(linkId);
    } else if (m.state === "claimable") setState(m, "claimed", "claimed");
    claimedBy(linkId, m);
    active(linkId);
    sync();
    return { status: "ok", state: m.state };
  }
  /** chat_read: unread artist messages (`messages`, ≤ 20) and peer notes (`peer`, ≤ 10), claimed. */
  function read(linkId, { session, peer = true } = {}) {
    if (typeof session === "string" && SESSION_RE.test(session)) {
      for (const [k, v] of bindings) if (v === session && k !== linkId) bindings.delete(k);
      bindings.set(linkId, session);
    }
    const unread = [...msgs.values()].filter(
      (m) => m.targetLinkId === linkId && UNREAD.has(m.state),
    );
    const art = unread
      .filter(isArtistChat)
      .slice(0, READ_LIMIT)
      .map((m) => ({ m, row: readRow(m) }));
    const notes = (peer ? unread.filter((m) => m.origin === "agent") : []).map((m) => ({
      m,
      row: peerRow(m),
    }));
    const out = capRead(
      art.map((x) => x.row),
      notes.map((x) => x.row),
    );
    const taken = new Set([...out.messages, ...out.peer].map((r) => r.chat_id));
    // Artist first, then notes: a read that took any peer note leaves the link tainted.
    for (const { m } of [...art, ...notes]) {
      if (!taken.has(m.chatId)) continue;
      setState(m, "claimed", "read");
      claimedBy(linkId, m);
    }
    if (taken.size) active(linkId);
    sync();
    return out.peer.length ? out : { messages: out.messages };
  }
  function reply(linkId, { chatId, images, ...input } = {}) {
    const { text, artIds } = replyInput(input);
    const imgs = replyImages(images, imageExists);
    const { m, duplicate } = answering(linkId, chatId, "reply", text);
    if (duplicate) return { ok: true, chatId, duplicate: true };
    const cards = nonEmpty({ artIds, images: imgs });
    say({ kind: "reply", chatId, linkId, text, at: iso(), ...own(m), ...cards });
    sync();
    return { ok: true, chatId };
  }
  function ask(linkId, { chatId, ...input } = {}) {
    const { question, options } = askInput(input);
    const { m, duplicate } = answering(linkId, chatId, "ask", `${question}\n${options.join("\n")}`);
    if (duplicate) return { askId: m.lastAskId, duplicate: true };
    const askId = `ask_${randomBytes(6).toString("hex")}`;
    m.lastAskId = askId;
    asks.set(askId, { chatId, linkId, options, used: false, threadId: m.threadId ?? null });
    say({ kind: "ask", askId, chatId, linkId, question, options, at: iso(), ...own(m) });
    sync();
    return { askId };
  }
  return { touch, read, reply, ask };
}
