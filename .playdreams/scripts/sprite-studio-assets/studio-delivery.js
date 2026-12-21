// The hint on a studio message that waits to be pulled (plan Phase 4, Codex). Claude Code reads it on
// the next terminal turn (the prompt hook hints chat_read); any other client has no channel and runs
// no harness hook, so nothing pushes or hints there and the artist has to ask that session. Codex is
// named when its clientInfo.name says so. Pure: loaded by the browser and by node:test.
const CLAUDE_CODE = "claude-code";

// A Claude Code link says whether a rewake waiter listens for it (`listening`, from the host's tick):
// listening, the message wakes Jen; away, only a terminal turn reads it.
/** The hint text (with its leading separator) for the link a message targets. */
export function pullHint(link) {
  const client = typeof link?.client === "string" ? link.client.trim().slice(0, 40) : "";
  if (client === CLAUDE_CODE && link.listening === true) return " · Jen is listening";
  if (client === CLAUDE_CODE && link.listening === false)
    return " · Jen is away: type anything in her terminal";
  if (client === CLAUDE_CODE) return " · Jen reads messages on your next terminal turn";
  if (/codex/i.test(client)) return " · ask your Codex session to check the studio";
  if (client) return ` · ask your ${client} session to check the studio`;
  return " · ask that session to check the studio";
}

/** The display name of the agent behind a link: Jen in Claude Code, else the client's own name. */
export function agentName(link) {
  const client = typeof link?.client === "string" ? link.client.trim().slice(0, 40) : "";
  if (client === CLAUDE_CODE) return "Jen";
  if (/codex/i.test(client)) return "Codex";
  return client || "your session";
}
