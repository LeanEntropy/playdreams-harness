// Who the human is, for labels and records: the GitHub login of the PD key file's identity
// (playdreams-mcp/art-actor.mjs loginFromKeyFile reads `identity.login` only, never the key, with no
// network call). Known: the label is the login and records say `github:<login>`. Unknown (not signed
// in): the label is "You" and records keep the route's generic human actor.
import { loginFromKeyFile } from "../playdreams-mcp/art-actor.mjs";

const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/** The signed-in GitHub login, or null. Never throws. `read` is the key-file reader seam. */
export function ownerLogin({ path, read } = {}) {
  const l = loginFromKeyFile({ path, ...(read ? { read } : {}) });
  return typeof l === "string" && l !== "unknown" && LOGIN_RE.test(l) ? l : null;
}

/** The record actor: `github:<login>`, else `fallback` (e.g. "human:studio-ui"). */
export const humanActorId = (login, fallback = "human") =>
  typeof login === "string" && LOGIN_RE.test(login) ? `github:${login}` : fallback;

/** The on-page label: the login, else "You". Callers still escape it where they embed it. */
export const humanLabel = (login) =>
  typeof login === "string" && LOGIN_RE.test(login) ? login : "You";
