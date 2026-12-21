// Studio chat store (plan contract "Channel bridge and chat delivery"). Every message has one
// target link and one state; the host worker is the only writer, so every transition is atomic.
//
//   queued    → pushed | claimable   (no live link yet / routed)
//   pushed    → confirmed, or claimable after 60 s (same target: a timeout never redelivers)
//   claimable → claimed              (chat_read or a tool call with its chat_id, target link only)
//   claimed | confirmed → answered   (the first chat_reply / chat_ask, chat-answer.mjs)
//   a peer note (origin "agent", chat-peer.mjs) → expired when its recipient process is gone
//
// A message is pushed only to a link that registered `channel: true`; every other message is
// claimable at once. Only an artist message (chat-provenance.mjs) is answerable or attributable.
import { randomBytes } from "node:crypto";
import { activityLabel } from "./chat-activity.mjs";
import { release, strandedBy } from "./chat-answer.mjs";
import { restoreMessages, snapshotOf } from "./chat-files.mjs";
import { activityTarget, linkRows, unreadIndex } from "./chat-index.mjs";
import { fail } from "./chat-input.mjs";
import { createLinkOps, READ_LIMIT } from "./chat-link-ops.mjs";
import { createPeer } from "./chat-peer.mjs";
import { createTaint, isArtistChat } from "./chat-provenance.mjs";
import { createChatRouter } from "./chat-route.mjs";
import { createThreads, stampIdentity } from "./chat-threads.mjs";
import { pidAlive } from "./studio-host.mjs";

export const CONFIRM_TIMEOUT_MS = 60_000;
export { READ_LIMIT };

const UNREAD = new Set(["pushed", "claimable"]);
const READING = new Set(["claimed", "confirmed"]);
const DONE = new Set(["answered", "expired"]);
const PAYLOAD = ["chatId", "tabId", "text", "sender", "at", "origin"];
const pick = (m, keys) => Object.fromEntries(keys.map((k) => [k, m[k]]));

/**
 * createChatStore({ hub, hostLinkId, now, files, isAlive, timeoutMs, threads, imageExists, listening,
 * promptAt }) — `listening(links, sessionOf)` → the link ids with a live rewake waiter, read on
 * tick() only; `files` a createChatFiles() handle or null (memory only); `threads` a createThreads()
 * store; `imageExists(i-NNN)` checks a reply's `images`; `promptAt(claudePid)` the newest recorded
 * user prompt (clears peer taint). Call `linksChanged()` on every hub change and `tick()` each second.
 */
export function createChatStore({
  hub,
  hostLinkId,
  now = Date.now,
  files = null,
  isAlive = pidAlive,
  timeoutMs = CONFIRM_TIMEOUT_MS,
  threads = createThreads({ now }),
  imageExists = () => false,
  listening = null,
  promptAt = () => null,
}) {
  const msgs = new Map();
  const asks = new Map();
  const bindings = new Map(); // linkId → session, from chat_read {session}
  const proven = new Set(); // links that confirmed a pushed message: channel push reaches them
  const taint = createTaint({ now, promptAt });
  let lastActive = null;
  let lastIndex = null;
  let heard = new Set(); // link ids with a live waiter, as of the last tick
  let lastRows = null;
  const rows = () => linkRows(hub, heard);
  const iso = () => new Date(now()).toISOString();
  const linkInfo = (id) => hub.list().find((l) => l.linkId === id) ?? null;
  const sessionOf = (id) => bindings.get(id) ?? linkInfo(id)?.session ?? null;
  const DELIVERY = { queued: "queued", pushed: "push", confirmed: "push" };
  const result = (m) => {
    const { chatId, targetLinkId, state } = m;
    return { chatId, targetLinkId, state, delivery: DELIVERY[state] ?? "pull" };
  };
  // A thread message's identity travels with it: set by the server, never by the client.
  const own = (m) => (m.threadId ? { threadId: m.threadId, imageId: m.imageId } : {});
  const peerOf = (m) => (m.origin === "agent" ? { from: m.from?.role ?? m.from?.linkId } : {});
  const payload = (m) => ({ ...pick(m, PAYLOAD), ...own(m), ...peerOf(m) });

  const claudePidOf = (id) => linkInfo(id)?.claudePid ?? null;
  const index = () => unreadIndex({ msgs, bindings, proven, hub, sessionOf, claudePidOf });
  function sync() {
    if (!files) return;
    const idx = index();
    const text = JSON.stringify(idx);
    if (text === lastIndex) return;
    lastIndex = files.writeIndex(idx) === false ? null : text;
  }
  const say = (entry) => {
    files?.appendTranscript(entry);
    if (entry.threadId) threads.append(entry.threadId, entry);
    hub.broadcast("chat", entry);
  };
  function setState(m, state, event) {
    m.state = state;
    if (state === "pushed") m.pushedAt = now();
    files?.appendMessage(snapshotOf(m, event, iso()));
    hub.broadcast("chat", { kind: "state", ...result(m) });
  }

  const router = createChatRouter({
    ...{ hub, hostLinkId, linkInfo, setState, payload, isAlive, now },
    lastActive: () => lastActive,
  });
  const { pickTarget, dispatch, routeQueued } = router;
  const peer = createPeer({ hub, msgs, now, iso, linkInfo, dispatch, setState, say, isAlive });
  function owned(linkId, chatId) {
    const m = typeof chatId === "string" ? msgs.get(chatId) : undefined;
    if (!m) throw fail(404, "UNKNOWN_CHAT", "unknown chat_id");
    if (m.targetLinkId !== linkId)
      throw m.former.has(linkId)
        ? fail(409, "REASSIGNED", "reassigned: the artist sent this message to another session")
        : fail(403, "NOT_OWNER", "this chat_id belongs to another session");
    return m;
  }
  const ops = createLinkOps({
    ...{ msgs, asks, bindings, proven, taint, setState, say, owned, sync, iso, own, imageExists },
    claudePidOf,
    active: (id) => {
      lastActive = id;
    },
  });
  function strand(m, event) {
    release(m);
    setState(m, "queued", event);
    say({
      kind: "notice",
      chatId: m.chatId,
      text: "re-routed: the session that took it closed",
      at: iso(),
    });
  }
  function gone(linkId) {
    for (const m of msgs.values())
      if (m.targetLinkId === linkId && UNREAD.has(m.state)) {
        m.targetLinkId = null;
        setState(m, "queued", "link-gone");
      } else if (isArtistChat(m) && strandedBy(m, linkId)) strand(m, "owner-gone");
    if (lastActive === linkId) lastActive = null;
    bindings.delete(linkId);
    proven.delete(linkId);
    hub.unregister(linkId);
  }

  const openOf = (pred) =>
    [...msgs.values()].filter((m) => !DONE.has(m.state) && pred(m)).map(result);
  const store = {
    /** POST /api/chat (the page: origin artist). `askId` answers a chat_ask: one of its options. */
    accept({ tabId, text, linkId, askId, sender, threadId, imageId }) {
      let pin = linkId;
      const a = askId === undefined ? null : asks.get(askId);
      if (askId !== undefined && (!a || a.used || !a.options.includes(text)))
        throw fail(400, "BAD_ASK", "that answer does not match an open question");
      // An answer's thread comes from its question; a message's image from its thread.
      const ident = stampIdentity(threads, { ask: a, threadId, imageId });
      if (a) {
        Object.assign(a, { used: true, answer: text }); // a page answer (askAnswer)
        pin = a.linkId;
      }
      const at = iso();
      const m = {
        chatId: `chat_${now().toString(36)}_${randomBytes(4).toString("hex")}`,
        ...{ tabId, text, sender: typeof sender === "string" && sender ? sender : "artist", at },
        ...{ state: "new", origin: "artist", targetLinkId: null, former: new Set(), ...ident },
      };
      msgs.set(m.chatId, m);
      say({ kind: "message", chatId: m.chatId, tabId, sender: m.sender, text, at, ...ident });
      dispatch(m, pickTarget(pin), "accepted");
      sync();
      return result(m);
    },
    /** Read-only: is `chatId` an ARTIST message targeted at `linkId` (the art actor's live chat)? */
    owns: (linkId, chatId) => {
      const m = msgs.get(chatId);
      return m?.targetLinkId === linkId && isArtistChat(m);
    },
    /** Is any open message targeted at, or held for, `linkId` (its key binding stays)? */
    openFor: (linkId) =>
      [...msgs.values()].some(
        (m) => !DONE.has(m.state) && (m.targetLinkId === linkId || m.held?.linkId === linkId),
      ),
    /** Is `linkId` peer-tainted (no auto-approve cap; chat-provenance.mjs)? */
    tainted: (linkId) => taint.has(linkId),
    touch: ops.touch,
    /** An action call from `linkId`: a step line on the artist message it works on (name only). */
    activity(linkId, name, chatId) {
      if (typeof linkId !== "string") return; // a host's own call (the studio CLI) has no session
      const m = activityTarget(msgs, linkId, chatId, { reading: READING, unread: UNREAD });
      const label = activityLabel(name);
      if (m && label && isArtistChat(m))
        hub.broadcast("chat", { kind: "activity", chatId: m.chatId, linkId, label, at: iso() });
    },
    read: ops.read,
    reply: ops.reply,
    ask: ops.ask,
    /** agent_send: a peer note from `linkId` (chat-peer.mjs). */
    send(linkId, body) {
      const r = peer.send(linkId, body);
      sync();
      return r;
    },
    /** An ask's answer: only accept() (POST /api/chat, the page) sets it, so `via` is "page". */
    askAnswer(askId) {
      const a = asks.get(askId);
      const answer = a?.answer === undefined ? null : { answer: a.answer, via: "page" };
      return a ? { linkId: a.linkId, chatId: a.chatId, answer } : null;
    },
    /** "Send to another session" (a page-key route) and studio_route (chat-route.mjs moveCheck). */
    retarget(chatId, linkId, by = null) {
      const m = msgs.get(chatId);
      if (!m) throw fail(404, "UNKNOWN_CHAT", "unknown chat_id");
      if (by) router.moveCheck(m, by);
      else if (!UNREAD.has(m.state) && m.state !== "queued")
        throw fail(409, "NOT_MOVABLE", "only an unread message can move");
      if (!isArtistChat(m))
        throw fail(409, "NOT_MOVABLE", "a peer note goes only to its recipient");
      linkId = router.resolve(linkId);
      const old = m.targetLinkId;
      if (old && old !== linkId) {
        m.former.add(old);
        hub.withdraw?.(old, (x) => x.chatId === chatId);
      }
      m.former.delete(linkId);
      dispatch(m, linkId, by ? "routed-by-session" : "retargeted");
      sync();
      return result(m);
    },
    linksChanged() {
      for (const m of msgs.values())
        if (m.state === "queued") (m.origin === "agent" ? peer.routeRestored : routeQueued)(m);
      sync();
      const r = rows();
      const text = JSON.stringify(r);
      if (text !== lastRows) hub.broadcast("links", { links: r });
      lastRows = text;
    },
    /** The page's link rows from the cached listening set (a live stream's first `links` frame). */
    linkRows: rows,
    tick() {
      const t = now();
      for (const m of msgs.values())
        if (m.state === "pushed" && t - m.pushedAt >= timeoutMs)
          setState(m, "claimable", "timeout");
      for (const l of hub.list())
        if (l.pid && !hub.polling?.(l.linkId) && !isAlive(l.pid)) gone(l.linkId);
      if (listening) heard = listening(hub.list(), sessionOf, proven);
      store.linksChanged();
    },
    /** The page's history view: recent transcript entries, open message states, the link picker. */
    history: (n = 100) => ({
      entries: files?.tail(n) ?? [],
      states: openOf(() => true),
      links: rows(),
    }),
    /** "Work on this": the image's one thread, made on first use → { thread, created }. */
    openThread: (imageId) => threads.open(imageId),
    /** One thread's own history page (chat-threads page), its open states and the links. */
    threadHistory(threadId, opts) {
      const page = threads.page(threadId, opts);
      return { ...page, states: openOf((m) => m.threadId === threadId), links: rows() };
    },
    get(chatId) {
      const m = msgs.get(chatId);
      if (!m) return null;
      const { former: _f, ...rest } = m;
      return { ...rest };
    },
    index,
  };
  // A takeover: rebuild from the message log (a quarantined record is never routed), free claims
  // whose process died with the old host, carry open messages across rotations, and replace the
  // previous host's inbox index (its claimable entries belonged to links not registered here).
  for (const m of restoreMessages(files?.loadMessages?.() ?? [], {
    now: now(),
    holdMs: timeoutMs,
  })) {
    msgs.set(m.chatId, m);
    if (isArtistChat(m) && READING.has(m.state) && m.targetPid && !isAlive(m.targetPid))
      strand(m, "owner-gone");
  }
  files?.setLive?.(() =>
    [...msgs.values()]
      .filter((m) => !DONE.has(m.state))
      .map((m) => snapshotOf(m, "carried", iso())),
  );
  sync();
  return store;
}
