// The `chat` group (plan "MCP tool surface"). Each tool runs in the calling session's own process,
// so the caller's identity is its link, never an argument: the host refuses chat_reply/chat_ask for
// a chat_id another link owns. No tool can retarget a message (a page-key route only) and no tool
// result carries the link token, page key or a bootstrap code.
import { asPid } from "../lib/claude-pid.mjs";
import { WAIT_MAX_MS } from "../lib/studio-listener.mjs";
import { createListen } from "./chat-listen.mjs";

const errorResult = (text) => ({ content: [{ type: "text", text }], isError: true });

const MESSAGES = {
  REASSIGNED: "reassigned: the artist sent this message to another session",
  NOT_OWNER: "refused: this chat_id belongs to another session",
  UNKNOWN_CHAT: "unknown chat_id",
  UNKNOWN_LINK: "the studio host does not know this session yet; try again",
  BAD_REPLY: "a reply needs text",
  BAD_ASK: "chat_ask needs a question and 1-10 options",
  BAD_IMAGES: "images takes existing collection ids (i-NNN) only; registry art goes in art_ids",
};

async function hostCall(runtime, op, body) {
  try {
    return { ok: true, value: await runtime.chat(op, body) };
  } catch (e) {
    const text = MESSAGES[e?.code] ?? `the studio host is not reachable (${e?.code ?? "error"})`;
    return { ok: false, result: errorResult(text), code: e?.code };
  }
}

const CHAT_ID = { type: "string", description: "the chat_id the message arrived with" };

/**
 * chatTools({ runtime, root, listen }) — runtime.chat(op, body) is the link's call to the host chat
 * store; `root` (the project root) enables the listener heartbeat (chat-listen.mjs); `listen`
 * overrides createListen's options (tests).
 */
export function chatTools({ runtime, root = null, listen = {} }) {
  const read = createListen({
    read: async (session, { peer = true } = {}) => {
      const r = await hostCall(runtime, "read", { session, peer });
      return r.ok ? { ok: true, messages: r.value.messages ?? [], peer: r.value.peer } : r;
    },
    root,
    claudePid: asPid(process.env.CLAUDE_PID) ?? asPid(process.ppid),
    ...listen,
  });
  return [
    {
      name: "chat_reply",
      description:
        "Reply to an artist message in the studio chat, with the chat_id it arrived with. It lands in the message's image thread by itself; list collection results in `images` to show them as cards.",
      inputSchema: {
        type: "object",
        properties: {
          chat_id: CHAT_ID,
          text: { type: "string", description: "your reply, shown in every open studio tab" },
          art_ids: { type: "array", items: { type: "string" }, description: "art to show with it" },
          images: {
            type: "array",
            maxItems: 20,
            items: { type: "string", pattern: "^i-\\d{3,6}$" },
            description: "collection image ids (i-NNN) this reply made, shown as cards",
          },
        },
        required: ["chat_id", "text"],
        additionalProperties: false,
      },
      handler: async ({ chat_id, text, art_ids, images } = {}) => {
        const body = { chatId: chat_id, text, artIds: art_ids, images };
        const r = await hostCall(runtime, "reply", body);
        return r.ok ? { ok: true, chat_id } : r.result;
      },
    },
    {
      name: "chat_ask",
      description:
        "Ask the artist a multiple-choice question in the studio chat; the clicked option arrives as a new artist message.",
      inputSchema: {
        type: "object",
        properties: {
          chat_id: CHAT_ID,
          question: { type: "string" },
          options: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10 },
        },
        required: ["chat_id", "question", "options"],
        additionalProperties: false,
      },
      handler: async ({ chat_id, question, options } = {}) => {
        const r = await hostCall(runtime, "ask", { chatId: chat_id, question, options });
        return r.ok ? { ok: true, chat_id, ask_id: r.value.askId } : r.result;
      },
    },
    {
      name: "chat_read",
      description:
        "Claim this session's unread artist messages (max 20) at turn start (no channel tags); empty while a Jen listener lives. wait_ms: long-poll; listener: STUDIO-LISTENER only.",
      inputSchema: {
        type: "object",
        properties: {
          session: {
            type: "string",
            description: "your Claude Code session_id (the studio hint names it)",
          },
          wait_ms: { type: "integer", maximum: WAIT_MAX_MS },
          listener: { type: "string", pattern: "^jen(-[a-f0-9]{8})?$" },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      handler: (args = {}) => read(args),
    },
  ];
}

/**
 * Wrap a registry call: a tool called with a `chat_id` confirms (or claims) that message for this
 * link first. A message the artist moved to another session answers "reassigned" and the tool does
 * not run. chat_reply/chat_ask check ownership in the host themselves.
 */
export function withChatConfirm(call, runtime) {
  return async (name, args, ctx) => {
    const chatId = args?.chat_id;
    if (runtime && typeof chatId === "string" && name !== "chat_reply" && name !== "chat_ask") {
      const r = await hostCall(runtime, "touch", { chatId });
      if (r.ok && r.value.status === "reassigned") return errorResult(MESSAGES.REASSIGNED);
    }
    return call(name, args, ctx);
  };
}
