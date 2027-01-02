// Who an art action ran for, as the art registry records it (art-registry-record-build pickActor).
//   - A page button (via "ui"): human:studio-ui.
//   - A tool call (via "mcp"): the agent class the art-actor-gate hook stamped onto the tool input
//     (`pd_actor`: agent:<type>, persona:<track> or orchestrator), else agent:unknown. With a live
//     `chat_id` (a message this link owns) the call answers the artist: via "chat", by <login>.
// The login is the PD key file's identity (lib/pd-key-file.mjs); only `identity.login` is read out,
// never the key. A guardrail, like the hook: a client that skips the hook can name another agent
// class, never a human (`human:*` is refused here).
import { keyFilePath, readKeyFile } from "../lib/pd-key-file.mjs";

export const STAMP_FIELD = "pd_actor";
const CLASS_RE = /^(?:(?:agent|persona):[A-Za-z0-9_.-]{1,48}|orchestrator)$/;
const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
export const STUDIO_UI_ACTOR = Object.freeze({
  type: "human",
  name: "studio-ui",
  via: "studio-ui",
});

/** The GitHub login of the PD key file's identity, else "unknown". Never throws. */
export function loginFromKeyFile({ path, read = readKeyFile } = {}) {
  try {
    const login = read(path ?? keyFilePath())?.identity?.login;
    return typeof login === "string" && LOGIN_RE.test(login) ? login : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The actor for one invoke. `meta` is invoke's public meta ({ via, chatId, linkId, actor });
 * `chat.owns(linkId, chatId)` says whether the chat_id is a live message of the calling link;
 * `login()` the artist's login.
 */
export function actorFor(meta = {}, { chat, login = loginFromKeyFile } = {}) {
  if (meta.via !== "mcp") return { ...STUDIO_UI_ACTOR };
  const cls = typeof meta.actor === "string" && CLASS_RE.test(meta.actor) ? meta.actor : null;
  const [type, name = null] = (cls ?? "agent:unknown").split(":");
  let live = false;
  try {
    live = Boolean(meta.chatId && chat?.owns?.(meta.linkId, meta.chatId));
  } catch {}
  if (!live) return { type, name, via: "mcp" };
  return { type, name, via: "chat", by: login() };
}

/** "agent:jen via chat by octo", "agent:jen via mcp", "human:studio-ui". */
export function actorLabel(a) {
  const who = a?.name ? `${a.type}:${a.name}` : String(a?.type ?? "unknown");
  if (!a?.via || a.via === "studio-ui" || a.via === "cli") return who;
  return `${who} via ${a.via}${a.by ? ` by ${a.by}` : ""}`;
}

/** The jen-generate child's env for an actor: PD_ART_ACTOR plus PD_ART_VIA / PD_ART_BY. */
export function actorEnv(a) {
  if (!a || a.via === "studio-ui") return undefined;
  return {
    PD_ART_ACTOR: a.name ? `${a.type}:${a.name}` : a.type,
    PD_ART_VIA: a.via,
    ...(a.by ? { PD_ART_BY: a.by } : {}),
  };
}
