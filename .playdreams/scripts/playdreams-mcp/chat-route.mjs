// Studio chat routing (chat-store.mjs keeps the state): which link a message goes to, and how it
// is handed over. A message is pushed only to a link that registered `channel: true`; every other
// message is claimable at once.
import { fail } from "./chat-input.mjs";

const ROLES = new Set(["jen", "orchestrator"]);

/**
 * createChatRouter({ hub, hostLinkId, linkInfo, setState, payload, isAlive, now, lastActive }) →
 * { pickTarget(pin), dispatch(m, target, event), routeQueued(m), resolve(to), moveCheck(m, by) }.
 * `lastActive()` reads the store's most recently active link.
 */
export function createChatRouter({
  hub,
  hostLinkId,
  linkInfo,
  setState,
  payload,
  isAlive,
  now,
  lastActive,
}) {
  // A live dedicated Jen (a host-verified "jen" link, link-roles.mjs) takes unpinned tabs and tabs
  // pinned to the session that opened her; a tab pinned to any other session keeps its pin. Else
  // the tab's pin, else the link that most recently confirmed or claimed, else the host's own.
  function pickTarget(pin) {
    const links = hub.list();
    const jen = links.find((l) => l.role === "jen")?.linkId;
    const pinned = pin && hub.has(pin) ? links.find((l) => l.linkId === pin) : null;
    if (jen && (!pinned || pinned.role === "orchestrator")) return jen;
    if (pinned) return pin;
    const active = lastActive();
    if (active && hub.has(active)) return active;
    if (hub.has(hostLinkId)) return hostLinkId;
    return hub.list().at(-1)?.linkId ?? null;
  }
  // `pushAttempted` is set before the push and persisted with the next snapshot: a message that
  // may already sit in a session's context is never moved by studio_route.
  function dispatch(m, target, event) {
    m.targetLinkId = target;
    m.targetPid = target ? (linkInfo(target)?.pid ?? null) : null;
    if (!target) return setState(m, "queued", event);
    if (linkInfo(target)?.channel === true) {
      m.pushAttempted = true;
      setState(m, "pushed", event);
      hub.deliver(target, payload(m));
    } else setState(m, "claimable", event);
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
  /** A move target: a verified role ("jen", "orchestrator") or a registered link id. */
  function resolve(to) {
    const id = ROLES.has(to) ? hub.list().find((l) => l.role === to)?.linkId : to;
    if (!id || !hub.has(id)) throw fail(404, "UNKNOWN_LINK", `no live session for "${to}"`);
    return id;
  }
  /** studio_route: only the current target, only before any push attempt or claim. */
  function moveCheck(m, by) {
    if (m.targetLinkId !== by)
      throw fail(403, "NOT_OWNER", "only the session it is routed to can move it");
    if (m.pushAttempted || !(m.state === "claimable" || m.state === "queued"))
      throw fail(
        409,
        "NOT_MOVABLE",
        "it was pushed or claimed already: answer it, or ask the artist to move it",
      );
  }
  return { pickTarget, dispatch, routeQueued, resolve, moveCheck };
}
