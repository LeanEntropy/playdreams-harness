// Studio chat routing (chat-store.mjs keeps the state): which link a message goes to, and how it
// is handed over (claimable at once: a session collects it with chat_read).
import { fail } from "./chat-input.mjs";

/**
 * createChatRouter({ hub, hostLinkId, linkInfo, setState, isAlive, now, lastActive }) →
 * { pickTarget(pin), dispatch(m, target, event), routeQueued(m), resolve(to), moveCheck(m, by) }.
 * `lastActive()` reads the store's most recently active link.
 */
export function createChatRouter({
  hub,
  hostLinkId,
  linkInfo,
  setState,
  isAlive,
  now,
  lastActive,
}) {
  // The tab's pin, else the link that most recently claimed a message, else the host's own.
  function pickTarget(pin) {
    if (pin && hub.has(pin)) return pin;
    const active = lastActive();
    if (active && hub.has(active)) return active;
    if (hub.has(hostLinkId)) return hostLinkId;
    return hub.list().at(-1)?.linkId ?? null;
  }
  function dispatch(m, target, event) {
    m.targetLinkId = target;
    m.targetPid = target ? (linkInfo(target)?.pid ?? null) : null;
    setState(m, target ? "claimable" : "queued", event);
  }
  // A queued message restored after a takeover waits for its old target while that pid lives.
  function routeQueued(m) {
    const h = m.held;
    if (h && hub.has(h.linkId)) return dispatch(m, h.linkId, "resumed");
    if (h?.pid && isAlive(h.pid) && now() < h.until) return;
    const target = pickTarget(null);
    if (!target) return; // still no link: stays queued, nothing to log
    m.held = null;
    dispatch(m, target, "routed");
  }
  /** A move target: a registered link id. */
  function resolve(to) {
    if (!to || !hub.has(to)) throw fail(404, "UNKNOWN_LINK", `no live session for "${to}"`);
    return to;
  }
  /** studio_route: only the current target, only before a claim. */
  function moveCheck(m, by) {
    if (m.targetLinkId !== by)
      throw fail(403, "NOT_OWNER", "only the session it is routed to can move it");
    if (!(m.state === "claimable" || m.state === "queued"))
      throw fail(
        409,
        "NOT_MOVABLE",
        "it was claimed already: answer it, or ask the artist to move it",
      );
  }
  return { pickTarget, dispatch, routeQueued, resolve, moveCheck };
}
