// The `gh` CLI sign-in (sign-in plan §6). After the user's consent, `gh auth token` is read once
// (10 s, GH_PROMPT_DISABLED=1, never in argv), held in memory only, and sent to the fixed
// GH_LOGIN_URL with redirects refused (GH_CONSENT says so, including the one retry below). That URL is a constant: no environment variable, config
// file or test flag changes it; tests inject the transport (fetchFn) and the token reader (run).
// The new device key is the caller's `newKey` (already saved as the pending candidate), else made
// here; only its hash is sent. A network failure resends the same request once; nothing else ever
// resends the token. When no answer settles it (lost, or 5xx) the result is `indeterminate`: the key
// may be installed, and only a whoami with it can tell. PLAYDREAMS_SIGNIN_GH=off skips this path. No
// result, note or error text ever carries the token or the key, except the success result's `key`.
import { spawnSyncCmd } from "./env-child.mjs";
import { generatePdKey, keyHash, keyIdOf } from "./pd-key-file.mjs";
import { assertPdOrigin, PD_USERS_HOST, PD_USERS_ORIGIN } from "./pd-origins.mjs";

export const GH_LOGIN_URL = `${PD_USERS_ORIGIN}/v1/login/gh`;
export const GH_CONSENT = `Sign in with your GitHub CLI login: sends your GitHub CLI token to ${PD_USERS_HOST} to confirm who you are (retried once if the connection drops); it is not stored.`;
const TIMEOUT_MS = 10000;
const TOKEN_RE = /^[A-Za-z0-9_]{20,255}$/;
const TERMINAL = new Set(["not-allowlisted", "identity-mismatch", "revoked", "suspended", "busy"]);

const defaultRun = (cmd, args, opts) => spawnSyncCmd(cmd, args, opts);
const ghOpts = (env) => ({
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
  timeout: TIMEOUT_MS,
  env: { ...env, GH_PROMPT_DISABLED: "1" },
});
const call = (run, args, env) => {
  try {
    return run("gh", args, ghOpts(env)) ?? {};
  } catch {
    return {};
  }
};

export const ghDisabled = (env = process.env) =>
  String(env.PLAYDREAMS_SIGNIN_GH ?? "").toLowerCase() === "off";

/** Local probe, sends nothing and never reads the token: is `gh` installed and logged in? */
export function ghLoggedIn({ run = defaultRun, env = process.env } = {}) {
  if (ghDisabled(env)) return false;
  return call(run, ["auth", "status", "--hostname", "github.com"], env).status === 0;
}

function readToken(run, env) {
  const r = call(run, ["auth", "token", "--hostname", "github.com"], env);
  const t = r.status === 0 ? String(r.stdout ?? "").trim() : "";
  return TOKEN_RE.test(t) ? t : null;
}

const skip = (reason, detail) => ({
  ok: false,
  reason,
  note: `[pd-key] note: gh sign-in skipped: ${detail}`,
});

async function post(fetchFn, body, trialKey) {
  assertPdOrigin(GH_LOGIN_URL);
  const headers = {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": "pd-key",
  };
  if (trialKey) headers.authorization = `Bearer ${trialKey}`;
  try {
    const res = await fetchFn(GH_LOGIN_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let parsed = {};
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      parsed = {};
    }
    return { status: res.status, body: parsed && typeof parsed === "object" ? parsed : {} };
  } catch {
    return { status: 0, body: {} };
  }
}

/**
 * ghMethod({ install_id, label, trialKey, newKey, env, run, fetchFn }) →
 *   { ok: true, key, key_id, account, provider: "github", login } |
 *   { ok: false, reason, note, indeterminate? } (fall through, unless indeterminate) |
 *   { ok: false, reason, terminal: true } (the refusal names the person: stop).
 */
export async function ghMethod({
  install_id,
  label,
  trialKey,
  newKey,
  env = process.env,
  run = defaultRun,
  fetchFn = fetch,
} = {}) {
  if (ghDisabled(env)) return skip("gh-off", "PLAYDREAMS_SIGNIN_GH=off");
  // The real gh token is never read under a test runner (node --test sets NODE_TEST_CONTEXT in
  // each test process; harness test children set PLAYDREAMS_TEST_CHILD): tests inject `run`.
  const testing = [env, process.env].some(
    (e) => e.PLAYDREAMS_TEST_CHILD === "1" || e.NODE_TEST_CONTEXT,
  );
  if (run === defaultRun && testing) return skip("gh-unavailable", "never read under a test");
  let token = readToken(run, env);
  if (!token) return skip("gh-unavailable", "the GitHub CLI is not installed or not logged in");
  const key = newKey ?? generatePdKey();
  const body = { token, install_id, new_key_hash: keyHash(key), label };
  let r = await post(fetchFn, body, trialKey);
  const lost = r.status === 0;
  if (lost) r = await post(fetchFn, body, trialKey);
  token = null;
  body.token = null;
  const b = r.body;
  if (r.status === 200) {
    const key_id = typeof b.key_id === "string" ? b.key_id : keyIdOf(key);
    return {
      ok: true,
      key,
      key_id,
      account: b.account ?? b.login,
      provider: "github",
      login: b.login,
    };
  }
  const reason =
    typeof (b.reason ?? b.error) === "string" ? (b.reason ?? b.error) : `http-${r.status}`;
  // A lost first answer makes any later refusal ambiguous too (it may refuse a replay of a commit).
  if (lost || r.status === 0 || r.status >= 500) {
    const why = r.status === 0 ? "did not answer" : `answered ${r.status}`;
    return { ...skip("unreachable", `${PD_USERS_HOST} ${why}`), indeterminate: true };
  }
  if (TERMINAL.has(reason)) return { ok: false, reason, terminal: true };
  if (reason === "gh-token-invalid")
    return skip(reason, "pd-auth did not accept the GitHub CLI token");
  return skip(reason, `pd-auth answered ${r.status} ${reason}`);
}
