// One hosted upstream over MCP Streamable HTTP, with the global fetch only (no spawn, no SDK). Each
// POST carries `Authorization: Bearer <PD key>` and `Accept: application/json, text/event-stream`;
// an `Mcp-Session-Id` the upstream hands back is echoed on every later request. A reply is a JSON
// body or a single-message SSE body. Every request has a timeout. No error message, log line or
// thrown value ever carries the key: errors name only an HTTP status or a failure class.
// Destination pin (plan §10): a PD-shaped key is sent only to a canonical PlayDreams origin (else
// an `auth` error with reason `origin`, nothing sent), and no request follows a redirect.
// Auth metadata (sign-in plan §9): a 401/403 keeps an allowlisted `reason` (and trial counters)
// from a `{error: "auth", reason, trial?}` body, else none; a 2xx keeps the PD-Trial counters.
import { isPdKey } from "../lib/pd-key-file.mjs";
import { AUTH_REASONS } from "../lib/pd-key-reasons.mjs";
import { isPdOrigin } from "../lib/pd-origins.mjs";

export const PROTOCOL_VERSION = "2025-06-18";
export const DEFAULT_TIMEOUT_MS = 15_000;

/** kind: auth (401/403, no key) · unreachable (network, timeout, 5xx/429) · session (404 on a session) · rpc (JSON-RPC error) · protocol */
export class HostedError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = "HostedError";
    this.kind = kind;
    Object.assign(this, extra);
  }
}

// The data of the first SSE event that holds a JSON-RPC message (single-message bodies).
function parseSse(text) {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      return JSON.parse(data);
    } catch {}
  }
  return null;
}

const count = (v) => {
  const n = typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 ? n : null;
};
const trialOf = (t) => {
  const days = count(t?.days);
  const calls = count(t?.calls);
  return days === null || calls === null ? null : { days, calls };
};

/** `PD-Trial: days=<n>; calls=<n>` → { days, calls }, or null when absent or malformed. */
export function parseTrialHeader(value) {
  if (typeof value !== "string") return null;
  const m = /^\s*days=(\d{1,9})\s*;\s*calls=(\d{1,9})\s*$/.exec(value);
  return m ? trialOf({ days: m[1], calls: m[2] }) : null;
}

/**
 * The auth metadata of a refusal body (sign-in plan §9): `reason` only when `error` is the string
 * "auth" and `reason` is on AUTH_REASONS; `trial` only as two counts. Anything else (pd-gdk's
 * object `error`, free text, an unlisted reason) yields {} — an unknown reason.
 */
export function authMetaOf(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return {};
  }
  if (body?.error !== "auth" || !AUTH_REASONS.includes(body.reason)) return {};
  const trial = trialOf(body.trial);
  return trial ? { reason: body.reason, trial } : { reason: body.reason };
}

function parseBody(text, contentType) {
  if (/text\/event-stream/i.test(contentType ?? "")) return parseSse(text);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * createUpstreamClient({ url, getKey, fetchImpl, timeoutMs, signal }) → { request(method, params),
 * notify(method, params), resetSession(), hasSession() }. `getKey()` returns the PD key or null;
 * with none, nothing is sent and the call fails as `auth`.
 */
export function createUpstreamClient({
  url,
  getKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
}) {
  let sessionId = null;
  let initialized = false;
  let nextId = 1;
  let lastTrial = null;
  const pdOrigin = isPdOrigin(url);

  async function post(message) {
    const key = getKey();
    if (!key) throw new HostedError("auth", "no PlayDreams key resolved");
    if (!pdOrigin && isPdKey(key))
      throw new HostedError("auth", "refused: a PlayDreams key goes only to PlayDreams origins", {
        reason: "origin",
      });
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    if (initialized) headers["mcp-protocol-version"] = PROTOCOL_VERSION;
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.any(signals),
      });
    } catch (e) {
      const why = e?.name === "TimeoutError" ? "timed out" : (e?.cause?.code ?? e?.name ?? "error");
      throw new HostedError("unreachable", `hosted service unreachable (${why})`);
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    const text = await res.text().catch(() => "");
    const { status } = res;
    if (status === 401 || status === 403) {
      const extra = { status, ...authMetaOf(text) };
      const why = extra.reason ? `HTTP ${status}, ${extra.reason}` : `HTTP ${status}`;
      throw new HostedError("auth", `hosted service refused the key (${why})`, extra);
    }
    if (status >= 200 && status < 300) lastTrial = parseTrialHeader(res.headers.get("pd-trial"));
    if (status === 404 && headers["mcp-session-id"])
      throw new HostedError("session", "hosted session expired (HTTP 404)", { status });
    if (status === 429 || status >= 500)
      throw new HostedError("unreachable", `hosted service unreachable (HTTP ${status})`, {
        status,
      });
    if (status === 202 || message.id === undefined) return null;
    if (status < 200 || status >= 300)
      throw new HostedError("protocol", `hosted service answered HTTP ${status}`, { status });
    const reply = parseBody(text, res.headers.get("content-type"));
    if (!reply || typeof reply !== "object")
      throw new HostedError("protocol", "hosted service sent an unreadable reply");
    if (reply.error)
      throw new HostedError("rpc", String(reply.error.message ?? "upstream error"), {
        code: reply.error.code,
      });
    return reply.result ?? null;
  }

  return {
    async request(method, params) {
      const result = await post({ jsonrpc: "2.0", id: nextId++, method, params: params ?? {} });
      if (method === "initialize") initialized = true;
      return result;
    },
    notify: (method, params) =>
      post(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params }),
    resetSession() {
      sessionId = null;
      initialized = false;
    },
    hasSession: () => initialized,
    /** The trial counters `{days, calls}` of the last 2xx answer, or null (no PD-Trial header). */
    trial: () => lastTrial,
  };
}
