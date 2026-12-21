// Pure read-outs of the chat store's state (chat-store.mjs keeps every write): the inbox index the
// UserPromptSubmit hook reads, the link picker rows a history answer carries, and which message
// an action call's step line belongs to.

/**
 * The inbox index: claimable messages with their target session and target Claude Code pid (it
 * outlives a /clear, the session does not), bound and push-proven sessions.
 */
export function unreadIndex({ msgs, bindings, proven, hub, sessionOf, claudePidOf = () => null }) {
  const claimable = [...msgs.values()]
    .filter((m) => m.state === "claimable")
    .map((m) => ({
      chatId: m.chatId,
      targetLinkId: m.targetLinkId,
      targetSession: sessionOf(m.targetLinkId),
      targetClaudePid: claudePidOf(m.targetLinkId),
    }));
  const bound = new Set(bindings.values());
  for (const l of hub.list()) if (l.session) bound.add(l.session);
  const pushProven = new Set();
  for (const id of proven) if (hub.has(id) && sessionOf(id)) pushProven.add(sessionOf(id));
  // Live links started by the studio launcher with channel push: a routed session owns the chat, so
  // no background Jen listener is spawned beside it (lib/studio-listener.mjs).
  const channelLinks = hub
    .list()
    .filter((l) => l.channel === true)
    .map((l) => ({
      session: sessionOf(l.linkId) ?? null,
      claudePid: claudePidOf(l.linkId) ?? null,
    }));
  return {
    claimable,
    boundSessions: [...bound].sort(),
    pushProven: [...pushProven].sort(),
    channelLinks,
  };
}

/**
 * The page's session picker rows: never a secret, only what the picker shows. `listening`: the link
 * ids with a live rewake waiter (chat-listening.mjs), as cached on the host tick.
 */
export const linkRows = (hub, listening = new Set()) =>
  hub.list().map((l) => ({
    linkId: l.linkId,
    client: l.client,
    branch: l.branch,
    startedAt: l.startedAt,
    channel: l.channel === true,
    listening: listening.has(l.linkId),
  }));

/** One chat_read message: what the session needs, plus its thread and image when it has one. */
export const readRow = (m) => ({
  chat_id: m.chatId,
  tab_id: m.tabId,
  sender: m.sender,
  text: m.text,
  at: m.at,
  ...(m.threadId ? { thread_id: m.threadId, image_id: m.imageId } : {}),
});

/** Only the non-empty lists of `fields` (a reply's artIds / images). */
export const nonEmpty = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => Array.isArray(v) && v.length));

/**
 * The message a step line from `linkId` belongs to: the named chat_id when that link holds it
 * (read or unread), else the link's newest message it is reading. null when there is none.
 */
export function activityTarget(msgs, linkId, chatId, { reading, unread }) {
  const mine = (m, states) => m?.targetLinkId === linkId && states.has(m.state);
  const named = msgs.get(chatId);
  if (mine(named, reading) || mine(named, unread)) return named;
  return [...msgs.values()].findLast((x) => mine(x, reading)) ?? null;
}
