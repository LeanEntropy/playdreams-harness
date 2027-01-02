// Who ASKED for a budget change and who FILED it, from evidence the harness holds, never from what
// the agent writes in --reason. A LABEL only (deciding needs the human's own action), kept truthful:
//   - by "human" (you, studio chat): the tool call answers a live ARTIST message (chat-provenance
//     origin "artist", the art actor's `via: "chat"`); that chat_id is recorded as the trigger;
//   - by "unverified": budget.mjs run on a TTY with no agent markers (a pty is not proof of a person);
//   - everything else is the agent on its own. Filed-by is the harness-stamped actor (budget-guard
//     denies a command that sets or unsets PD_ART_ACTOR).
import { notHumanTerminal } from "./art-gen-consent.mjs";
import { actorFromEnv } from "./art-registry-record-build.mjs";

/** budget.mjs request → { requester, filedVia, askedBy, trigger }. `stdio` = { stdin, stdout }. */
export function cliProvenance(env, stdio = {}) {
  const a = actorFromEnv(env);
  const requester = a.name ? `${a.type}:${a.name}` : a.type;
  const tty = notHumanTerminal({ env: env ?? {}, ...stdio }) === null;
  const askedBy = tty ? { by: "unverified", surface: "cli" } : { by: "agent", agent: requester };
  return { requester, filedVia: "cli", askedBy, trigger: null };
}

/** studio_settings_set (art-actor.mjs actorFor result + its label, the call's chat_id). */
export function studioProvenance(actor, label, chatId) {
  const fromArtist = actor?.via === "chat" && typeof chatId === "string";
  return {
    requester: label,
    filedVia: fromArtist ? "studio-chat" : "mcp",
    askedBy: fromArtist ? { by: "human", surface: "studio-chat" } : { by: "agent", agent: label },
    trigger: fromArtist ? { kind: "chat", chatId } : null,
  };
}
