// Who ASKED for a budget change and who FILED it, from evidence the harness holds, never from what
// the agent writes in --reason. A LABEL only (deciding needs the human's own action), kept truthful:
//   - by "human" (you, studio chat): the tool call answers a live ARTIST message (chat-provenance
//     origin "artist", the art actor's `via: "chat"`); that chat_id is recorded as the trigger;
//   - by "session" (asked in your terminal session): the main session (not a dispatched subagent,
//     not Jen's studio session) filed it in a turn a recorded human prompt started;
//   - by "unverified": budget.mjs run outside Claude Code on a TTY (a pty is not proof of a person);
// everything else, a missing CLAUDECODE included (`env -u CLAUDECODE`), is the agent on its own. Filed-by is the harness-stamped actor (art-actor-gate
// prefixes PD_ART_ACTOR onto a `budget.mjs` command; budget-guard denies one that sets or unsets
// PD_ART_ACTOR, CLAUDECODE or CLAUDE_PID).
import { notHumanTerminal } from "./art-gen-consent.mjs";
import { actorFromEnv } from "./art-registry-record-build.mjs";
import { asPid } from "./lib/claude-pid.mjs";
import { promptAt } from "./lib/permission-mode.mjs";

/** budget.mjs request → { requester, filedVia, askedBy, trigger }. `stdio` = { stdin, stdout }. */
export function cliProvenance(env, root, stdio = {}) {
  const a = actorFromEnv(env);
  const jen = Boolean(env?.PLAYDREAMS_STUDIO_LAUNCH);
  const requester = jen ? "agent:jen" : a.name ? `${a.type}:${a.name}` : a.type;
  if (env?.CLAUDECODE !== "1") {
    // A TTY is not proof of a person (an agent can allocate a pty): at most "unverified".
    const tty = notHumanTerminal({ env: env ?? {}, ...stdio }) === null;
    const askedBy = tty ? { by: "unverified", surface: "cli" } : { by: "agent", agent: requester };
    return { requester, filedVia: "cli", askedBy, trigger: null };
  }
  const pid = asPid(env?.CLAUDE_PID);
  const at = pid ? promptAt(root, pid) : null;
  const main = a.type === "orchestrator" || a.type === "persona";
  const human = main && !jen && Number.isFinite(at);
  return {
    requester,
    filedVia: jen ? "jen-session" : "terminal",
    // "Asked in your terminal session": a turn the human's prompt started, not proof of this raise.
    askedBy: human ? { by: "session", surface: "terminal" } : { by: "agent", agent: requester },
    trigger: pid
      ? { kind: "prompt", pid, promptAt: Number.isFinite(at) ? new Date(at).toISOString() : null }
      : null,
  };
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
