// The PD key failure reasons and their one fix line each (pd-gdk plan §9.4), plus the hosted
// services' auth refusal reasons (sign-in plan §9) and the fixed sentence the agent relays for
// each. Pure data plus small helpers, no imports: the pd-auth Worker bundles this file and
// pd-key.mjs reuses it.

export const REASONS = Object.freeze([
  "not-allowlisted",
  "missing-github",
  "no-ssh-key-on-github",
  "ssh-sign-failed",
  "identity-mismatch",
  "device-code-expired",
  "rotated",
  "revoked",
  "suspended",
  "unknown",
  "untrusted-folder",
  "unreachable",
  "missing",
  "scope-forbidden",
  "quota-exhausted",
  "quota-unavailable",
  "device-flow-unavailable",
  "verifier-mismatch",
  "access-denied",
  "trial-ended",
  "trial-daily-limit",
]);

const ACCESS_REMOVED = "Access removed. Ask the owner (pd-admin users list)";

export const FIX_LINES = Object.freeze({
  "not-allowlisted":
    "Sign-up is paused right now (abuse protection). Retry later, or use an invite: pd-key.mjs login --github <login> --invite <code>",
  "missing-github": "Add --github <your-github-username>",
  "no-ssh-key-on-github":
    "No SSH key is published on your GitHub account. Add one at github.com/settings/keys, or use browser approval",
  "ssh-sign-failed":
    "Could not sign with your SSH key (passphrase without ssh-agent?). Run ssh-add, or use browser approval",
  "identity-mismatch": "The proof was for <x>, not <y>. Re-run: pd-key.mjs login --github <x>",
  "device-code-expired": "Code expired. Re-run: pd-key.mjs login --github <user> --start",
  rotated: "Your key was rotated. Re-run: pd-key.mjs login --github <user>",
  revoked: ACCESS_REMOVED,
  suspended: ACCESS_REMOVED,
  unknown:
    "pd-auth does not know this key. Remove it from .env, or re-run: pd-key.mjs login --github <user>",
  "untrusted-folder": "Accept the folder trust prompt in Claude Code, then reconnect MCP servers",
  unreachable: "pd-auth unreachable. Retry later; check pd-admin health (owner)",
  missing: "No PD key. Sign in free with Google or GitHub: pd-key.mjs connect (or the Keys page)",
  "scope-forbidden": "Ask the owner to grant <service>: pd-admin users scopes <login> <scopes>",
  "quota-exhausted":
    "Daily quota reached (resets 00:00 UTC). Ask the owner: pd-admin users limit <login> <n>",
  "quota-unavailable": "pd-auth accounting is unavailable. Retry in a minute",
  "device-flow-unavailable":
    "Browser approval is not enabled yet. Add an SSH key at github.com/settings/keys and re-run",
  "verifier-mismatch":
    "This approval belongs to another session. Re-run: pd-key.mjs login --github <user> --start",
  "access-denied": "The browser approval was declined. Re-run: pd-key.mjs login --github <user>",
  "trial-ended":
    "Your PlayDreams trial has ended. Sign in free with Google or GitHub: pd-key.mjs connect",
  "trial-daily-limit":
    "Trial daily limit reached (resets 00:00 UTC). Sign in free with Google or GitHub: pd-key.mjs connect",
});

/** The reasons a hosted service may put in an auth refusal body `{error: "auth", reason}`. */
export const AUTH_REASONS = Object.freeze([
  "no-key",
  "unknown-key",
  "rotated",
  "revoked",
  "suspended",
  "trial-ended",
  "trial-daily-limit",
  "quota",
  "out-of-scope",
]);

const OFFER = "Want me to sign you in? It's free with Google or GitHub and usually one click.";
const AGAIN =
  "Want me to sign you in again? It's free with Google or GitHub and usually one click.";

/** One fixed sentence per auth reason, relayed to the user verbatim (at most once per session). */
export const AGENT_SENTENCES = Object.freeze({
  "no-key": `PlayDreams hosted services need a free sign-in on this machine, so I'm using the offline copies. ${OFFER}`,
  "unknown-key": `PlayDreams doesn't recognise this machine's key, so I'm using the offline copies. ${AGAIN}`,
  rotated: `This PlayDreams key was replaced by a newer one, so I'm using the offline copies. ${AGAIN}`,
  revoked: `This PlayDreams key was revoked, so I'm using the offline copies. ${AGAIN}`,
  suspended:
    "This PlayDreams account is suspended, so I'm using the offline copies. Ask the PlayDreams owner to restore it.",
  "trial-ended": `Your PlayDreams trial has ended, so I'm using the offline copies. ${OFFER}`,
  "trial-daily-limit": `Today's PlayDreams trial calls are used up (they reset at 00:00 UTC), so I'm using the offline copies. ${OFFER}`,
  quota:
    "Today's PlayDreams quota is used up (it resets at 00:00 UTC), so I'm using the offline copies.",
  "out-of-scope": `This PlayDreams tool isn't part of your current access, so I'm using the offline copies. ${OFFER}`,
});

export const agentSentence = (reason) =>
  Object.hasOwn(AGENT_SENTENCES, reason) ? AGENT_SENTENCES[reason] : null;

/** The trial warning line, shown from 2 days left (at most once per session). */
export function trialWarningLine(days) {
  const when = days >= 2 ? `in ${days} days` : days === 1 ? "in 1 day" : "today";
  return `[PlayDreams] Trial ends ${when}. Sign in free with Google or GitHub to keep the hosted services: say "sign me in" or open the Keys page.`;
}

export function fixLine(reason, vars = {}) {
  const line = Object.hasOwn(FIX_LINES, reason) ? FIX_LINES[reason] : FIX_LINES.unknown;
  const login = vars.login || "<your-github-username>";
  // Function replacers: a value is inserted literally (a `$&` in a login is never a pattern).
  let out = line.replaceAll("<login>", () => login).replaceAll("<user>", () => login);
  if (vars.proven) out = out.replaceAll("<x>", () => vars.proven);
  if (vars.typed) out = out.replaceAll("<y>", () => vars.typed);
  if (vars.service) out = out.replaceAll("<service>", () => vars.service);
  return out;
}
