// Which session this studio tab talks to. studio_open records the session that opened the tab
// (its link id comes back from POST /api/bootstrap as openerLinkId); the shell keeps it in
// sessionStorage ("ssOpener") so it survives Gallery/Images/Sprites navigation and a reload, and
// every POST /api/chat carries it as `linkId` (the host's pin). "Send to another session" moves it.
// It is routing data, not a secret: approvals, moves and settings stay on the page key.
// Pure: loaded by the browser and by node:test.
import { agentName } from "./studio-delivery.js";

export const OPENER_KEY = "ssOpener";
const LINK_ID = /^lnk_[A-Za-z0-9_-]{1,64}$/;
const store = (s) => s ?? globalThis.sessionStorage;

/** This tab's opener link id, or null. */
export function openerOf(storage) {
  try {
    const v = store(storage)?.getItem(OPENER_KEY);
    return typeof v === "string" && LINK_ID.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Pin this tab to `linkId` (null clears it). */
export function setOpener(linkId, storage) {
  try {
    if (typeof linkId === "string" && LINK_ID.test(linkId)) store(storage)?.setItem(OPENER_KEY, linkId);
    else store(storage)?.removeItem(OPENER_KEY);
  } catch {
    /* storage blocked: the host's fallback order routes the message */
  }
}

/** A chat POST body with this tab's pin, when it has one. */
export const pinned = (body, storage) => {
  const o = openerOf(storage);
  return o ? { ...body, linkId: o } : body;
};

const hhmm = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The link the tab talks to: its opener while connected, else the only link. */
export function targetLink(links, openerId) {
  const list = Array.isArray(links) ? links : [];
  return list.find((l) => l.linkId === openerId) ?? (list.length === 1 ? list[0] : null);
}

/** A Claude Code link's rewake state: "listening", "away", or null (unknown / another client). */
export function heardOf(link) {
  if (link?.client !== "claude-code" || typeof link.listening !== "boolean") return null;
  return link.listening ? "listening" : "away";
}

/** "Talking to Jen · main · started 14:05 · listening", or null without a target. */
export function targetLabel(link) {
  if (!link) return null;
  const started = link.startedAt ? hhmm(link.startedAt) : null;
  const heard = heardOf(link);
  return [`Talking to ${agentName(link)}`, link.branch, started && `started ${started}`, heard].filter(Boolean).join(" · ");
}
