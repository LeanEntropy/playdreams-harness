// The chat routes' body and query shaping (live-stream.mjs runs auth, generation and the fence
// first). Pure over the chat store: each returns the JSON answer or throws a { status, code }.
//   POST /api/chat                       { tabId, text, linkId?, askId?, threadId?, imageId? }
//   GET  /api/chat/history               the global recent window
//   GET  /api/chat/history?thread=<id>   one image thread, &before=<cursor>&limit=<n>
//   POST /api/link/<id>/chat/<op>        a session's read / touch / reply / ask / send / route
// The thread and image of a message are stamped by the store; a client imageId only ever gets a
// message REFUSED (it conflicts, or it came without a thread), never adopted.
import { containsSecretShape, redactSecrets } from "../lib/redact-secrets.mjs";
import { fail } from "./chat-input.mjs";
import { THREAD_ID_RE } from "./chat-threads.mjs";
import { isLinkId } from "./link-hub.mjs";

const MAX_TEXT = 16_000;
const str = (v) => (typeof v === "string" ? v : undefined);
const ASK_ID_RE = /^ask_[A-Za-z0-9_-]{1,64}$/;
// Each optional id, when sent, in its own format (Keys plan G4): a free-text id is never stored.
const ID_CHECKS = [
  ["linkId", isLinkId],
  ["askId", (v) => ASK_ID_RE.test(v)],
  ["threadId", (v) => THREAD_ID_RE.test(v)],
];

/**
 * POST /api/chat → the store's accept result. The one choke point before the chat store and every
 * fan-out (chat_read, the channel push, the chat log): secret-shaped text never passes as typed. A
 * first send is refused with SECRET_SHAPE (nothing stored, nothing echoed) so the page can say
 * "Put this on the Keys page"; a resend with `secretOk: true` is stored redacted and flagged. Text
 * carrying one of the owner's actual key values (the sink's `guardText`, chat-value-guard.mjs) is
 * refused with KEY_VALUE whatever `secretOk` says, and never stored.
 */
export function chatPost(b, chatSink) {
  const { tabId, text } = b;
  if (typeof tabId !== "string" || tabId.length > 128 || typeof text !== "string" || !text)
    throw fail(400, "BAD_CHAT", "a chat needs { tabId, text }");
  for (const k of ["threadId", "imageId"])
    if (b[k] !== undefined && (typeof b[k] !== "string" || b[k].length > 64))
      throw fail(400, "BAD_CHAT", `${k} must be a short string`);
  for (const [k, ok] of ID_CHECKS)
    if (b[k] !== undefined && (typeof b[k] !== "string" || !ok(b[k])))
      throw fail(400, "BAD_CHAT", `${k} is not a valid id`);
  const capped = text.slice(0, MAX_TEXT);
  chatSink.guardText?.(capped);
  const clean = redactSecrets(capped);
  const redacted = clean !== capped || containsSecretShape(clean);
  if (redacted && b.secretOk !== true)
    throw fail(409, "SECRET_SHAPE", "this looks like a key or token: put it on the Keys page");
  const out = chatSink.accept({
    tabId,
    text: redacted ? clean : capped,
    linkId: str(b.linkId),
    askId: str(b.askId),
    threadId: str(b.threadId),
    imageId: str(b.imageId),
  });
  return redacted ? { ...out, redacted: true } : out;
}

/** GET /api/chat/history[?thread=…&before=…&limit=…]. */
export function chatHistory(url, chatSink) {
  const q = new URL(url ?? "", "http://x").searchParams;
  const thread = q.get("thread");
  if (thread === null) return chatSink.history();
  if (!THREAD_ID_RE.test(thread)) throw fail(400, "BAD_THREAD", "thread must be a thread id");
  for (const k of ["before", "limit"]) {
    const v = q.get(k);
    if (v !== null && !/^\d{1,9}$/.test(v)) throw fail(400, "BAD_CURSOR", `${k} must be a number`);
  }
  return chatSink.threadHistory(thread, {
    before: q.get("before") ?? undefined,
    limit: q.get("limit") ?? undefined,
  });
}

/** A link's chat op: the caller's identity is the linkId in the path, proven by its secret. */
export function linkChatOp(linkId, op, b, chatSink) {
  const chatId = str(b.chatId);
  if (op === "read") return chatSink.read(linkId, { session: b.session, peer: b.peer !== false });
  if (op === "touch") return chatSink.touch(linkId, chatId);
  if (op === "send")
    return chatSink.send(linkId, { to: str(b.to), text: b.text, replyTo: str(b.replyTo) });
  if (op === "route") return chatSink.retarget(chatId, str(b.to), linkId);
  if (op === "reply")
    return chatSink.reply(linkId, { chatId, text: b.text, artIds: b.artIds, images: b.images });
  return chatSink.ask(linkId, { chatId, question: b.question, options: b.options });
}
