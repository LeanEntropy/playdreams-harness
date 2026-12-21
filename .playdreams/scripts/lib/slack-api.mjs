// The Slack side of `slack-deliver.mjs`: the Web API call, the error translations, and the
// pre-flight checks that refuse an artifact, a channel or a token BEFORE any bytes move. Split out
// of the CLI so both files stay under the 300-line cap; the CLI owns argv, state and the flow.
//
// EVERY NETWORK CALL HERE IS BOUNDED. An unbounded `fetch` against Slack is how a delivery becomes
// a hung agent turn: no default timeout exists in undici, so a black-holed connection waits
// forever. Each call carries an AbortSignal and, when it fires, surfaces a message that SAYS it
// timed out — a bare `AbortError` reads like a bug in this tool rather than a stalled network.
import { existsSync, statSync } from "node:fs";

export const TAG = "[slack-deliver]";

/** Every Slack Web API call is bounded by this. Slack answers well under a second when healthy. */
export const API_TIMEOUT_MS = 30_000;

// Slack's per-file ceiling on a standard workspace. Checked locally so a 20-minute upload does not
// end in a terse API error.
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

export const mb = (bytes) => (bytes / 1048576).toFixed(1);

/**
 * The byte POST is bounded BY SIZE, never by a flat number: a 300 MB build on a slow uplink is a
 * legitimately long request, and a flat 30 s would abort every real delivery. 50 bytes/ms is
 * 50 kB/s — far below any usable link, so the bound only fires on a stall, with a two-minute floor
 * for small artifacts.
 */
export const uploadTimeoutMs = (sizeBytes) => Math.max(120_000, Math.round(sizeBytes / 50));

/** `fetch` that cannot hang. On abort it throws an Error naming the operation and the bound. */
export async function fetchBounded(fetchImpl, url, opts, { timeoutMs, label }) {
  try {
    return await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const name = err?.name ?? "";
    if (name === "TimeoutError" || name === "AbortError")
      throw new Error(`slack ${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw err;
  }
}

// Slack's errors are terse and several of them describe a SETUP mistake, not a code one — the two
// that actually cost time here were an un-invited bot (the upload otherwise looks like it worked)
// and a channel NAME passed where an ID is required. Resolving a `#name` would need the
// `channels:read` scope, which the harness deliberately does not request: a delivery tool has no
// business enumerating a workspace's channels. So we explain the ID instead of widening the app.
export function explainSlackError(error, method = "") {
  const hints = {
    not_in_channel:
      "the bot is not a member of that channel — open it in Slack and run: /invite @YourBot",
    channel_not_found:
      "no channel with that ID — in Slack: click the channel name → About → the ID (C…) is at the bottom",
    invalid_auth: "SLACK_BOT_TOKEN is wrong, revoked, or from a different workspace",
    token_expired: "SLACK_BOT_TOKEN has expired — reinstall the app and copy the new bot token",
    account_inactive: "the token's app was uninstalled or disabled in this workspace",
    missing_scope:
      "the Slack app lacks a scope — it needs files:write and chat:write; add them under OAuth & Permissions, then REINSTALL the app (a scope added without reinstalling does nothing)",
    not_allowed_token_type:
      "that is a user token — SLACK_BOT_TOKEN must be the BOT token, which starts with xoxb-",
    ratelimited: "Slack is rate-limiting this app — wait a minute and run it again",
    file_not_found: "that file id no longer exists in Slack (already deleted?)",
    cant_delete_file: "the app may not delete that file — only files it uploaded itself",
    method_not_supported_for_channel_type:
      "that conversation type cannot receive a file this way — use a normal channel",
  };
  const hint = hints[error];
  return `slack ${method || "API"} failed: ${error}${hint ? `\n${" ".repeat(TAG.length + 1)}${hint}` : ""}`;
}

export class SlackError extends Error {
  constructor(error, method) {
    super(explainSlackError(error, method));
    this.slackError = error;
    this.method = method;
  }
}

/**
 * One Slack Web API call. `form: true` sends x-www-form-urlencoded (what the upload-URL endpoint
 * wants); everything else goes as JSON. Throws SlackError with a translated message on `ok: false`,
 * and a plain timeout Error if the call does not answer within API_TIMEOUT_MS.
 */
export async function slackApi(method, { token, body = {}, form = false }, deps = {}) {
  const _fetch = deps.fetch ?? fetch;
  const res = await fetchBounded(
    _fetch,
    `https://slack.com/api/${method}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": form
          ? "application/x-www-form-urlencoded"
          : "application/json; charset=utf-8",
      },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    },
    { timeoutMs: deps.timeoutMs ?? API_TIMEOUT_MS, label: method },
  );
  const out = await res
    .json()
    .catch(() => ({ ok: false, error: `non_json_response_http_${res.status}` }));
  if (!out.ok) throw new SlackError(out.error ?? "unknown_error", method);
  return out;
}

/** Reject up front what Slack would reject slowly, or after the bytes are already in flight. */
export function checkArtifact(path, { statSyncImpl = statSync, existsSyncImpl = existsSync } = {}) {
  if (!existsSyncImpl(path)) return { ok: false, reason: `no such file: ${path}` };
  const st = statSyncImpl(path);
  if (st.isDirectory())
    return { ok: false, reason: `${path} is a directory — zip it first, then deliver the zip` };
  if (st.size === 0) return { ok: false, reason: `${path} is empty (0 bytes)` };
  if (st.size > MAX_FILE_BYTES)
    return {
      ok: false,
      reason: `${path} is ${mb(st.size)} MB — over Slack's ${mb(MAX_FILE_BYTES)} MB per-file limit`,
    };
  return { ok: true, size: st.size };
}

/**
 * A channel must be an ID (C…/G…/D…), never a `#name`. Enforced BEFORE the upload: Slack's own
 * answer to a name is `channel_not_found`, which reads like the channel is missing rather than
 * like the argument is the wrong kind of thing.
 */
export function checkChannel(channel) {
  if (!channel)
    return {
      ok: false,
      reason:
        "no channel — pass --channel C… or set SLACK_DELIVERY_CHANNEL in .env (see _slack-delivery.md)",
    };
  if (channel.startsWith("#"))
    return {
      ok: false,
      reason: `channel must be an ID, not a name (${channel}). In Slack: click the channel name → About → the ID (C…) is at the bottom. Resolving names would need the channels:read scope, which this tool deliberately does not request.`,
    };
  if (!/^[CGD][A-Z0-9]{6,}$/i.test(channel))
    return {
      ok: false,
      reason: `"${channel}" does not look like a Slack channel ID (they start with C, G or D). In Slack: channel name → About → the ID is at the bottom.`,
    };
  return { ok: true };
}

export function checkToken(token) {
  if (!token)
    return {
      ok: false,
      reason: "SLACK_BOT_TOKEN is not set — add it to the project .env (see _slack-delivery.md)",
    };
  if (!token.startsWith("xoxb-"))
    return {
      ok: false,
      reason:
        "SLACK_BOT_TOKEN must be a BOT token (xoxb-…). A user token (xoxp-…) is a different app identity and will not post as the bot.",
    };
  return { ok: true };
}
