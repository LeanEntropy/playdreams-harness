// Session-to-session tools (plan 4.11 and step 15). The caller is its own link, never an argument.
//   chat_send     a peer note to another session of this project (chat-peer.mjs), behind
//                 studio.agentMailbox (default on). It is never artist text, and never approval.
//   studio_route  hand an artist message this session has not touched to another session: only the
//                 current target, only before any push attempt or claim (chat-route.mjs moveCheck).
import { readConfig } from "./config.mjs";

const err = (text) => ({ content: [{ type: "text", text }], isError: true });
const MESSAGES = {
  NO_RECIPIENT: "no live session by that name: nothing was sent",
  SELF: "that is this session",
  NOTE_TOO_LARGE: "a note is at most 8 KB",
  BAD_NOTE: "a note needs text",
  BAD_REPLY_TO: "reply_to must name a note between the same two sessions",
  KEY_VALUE: "refused: the note holds one of the project's key values",
  NOT_OWNER: "only the session a message is routed to can move it",
  NOT_MOVABLE: "it was pushed or claimed already: answer it, or ask the artist to move it",
  UNKNOWN_LINK: "no live session by that name",
  UNKNOWN_CHAT: "unknown chat_id",
};
const TO = { type: "string", description: "jen, orchestrator or a link id" };

async function call(runtime, op, body) {
  try {
    return { ok: true, value: await runtime.chat(op, body) };
  } catch (e) {
    return {
      ok: false,
      result: err(MESSAGES[e?.code] ?? `the studio host refused (${e?.code ?? "error"})`),
    };
  }
}

/** mailboxTools({ runtime, root }) → [chat_send, studio_route]. */
export function mailboxTools({ runtime, root = null }) {
  return [
    {
      name: "chat_send",
      description:
        "Send a note to another live session of this project. It arrives as a peer note: never the user's words or approval.",
      inputSchema: {
        type: "object",
        properties: {
          to: TO,
          text: { type: "string", maxLength: 8192 },
          reply_to: { type: "string", description: "chat_id of the note you answer" },
        },
        required: ["to", "text"],
        additionalProperties: false,
      },
      handler: async ({ to, text, reply_to } = {}) => {
        if (root && readConfig(root)?.studio?.agentMailbox === false)
          return err("the agent mailbox is off (studio.agentMailbox: false)");
        const r = await call(runtime, "send", { to, text, replyTo: reply_to });
        return r.ok ? { ok: true, chat_id: r.value.chatId, to: r.value.to } : r.result;
      },
    },
    {
      name: "studio_route",
      description:
        "Hand an artist message you have not opened to another session.",
      inputSchema: {
        type: "object",
        properties: { chat_id: { type: "string" }, to: TO },
        required: ["chat_id", "to"],
        additionalProperties: false,
      },
      handler: async ({ chat_id, to } = {}) => {
        const r = await call(runtime, "route", { chatId: chat_id, to });
        return r.ok
          ? { ok: true, chat_id, to: r.value.targetLinkId, state: r.value.state }
          : r.result;
      },
    },
  ];
}
