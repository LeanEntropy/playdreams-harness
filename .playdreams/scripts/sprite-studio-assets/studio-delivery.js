// The hint on a studio message that waits to be read, and the name of the session behind a link.
// Nothing pushes a message into a session: it reads the chat when the artist writes there. Pure:
// loaded by the browser and by node:test.
const clientOf = (link) => (typeof link?.client === "string" ? link.client.trim().slice(0, 40) : "");

/** The display name of the agent behind a link: Codex, else the client's own name. */
export function agentName(link) {
  const client = clientOf(link);
  return /codex/i.test(client) ? "Codex" : client || "your session";
}

/** The hint text (with its leading separator) for the link a message targets. */
export function pullHint(link) {
  const client = clientOf(link);
  return ` · ask ${client ? `your ${agentName(link)}` : "that"} session to check the studio`;
}
