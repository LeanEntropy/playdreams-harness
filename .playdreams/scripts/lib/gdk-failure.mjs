// classifyGdkFailure — the pd-game-design-knowledge failure table as code (doctrine: agent-extensions/
// _game-design-knowledge.md § Failures). Input: whether the design-knowledge tools (gdk_* or legacy) are loaded, the
// `pd-key.mjs status --json` answer (only needed when they are not), and the actual tool result or
// HTTP status. Output: {kind, action, retry: 0|1, waitSec?, fix?, line}. A tool error whose text is
// not JSON (an old server) is matched on its text; nothing here throws.
import { fixLine } from "./pd-key-reasons.mjs";

export const KEY_REASONS = [
  "missing",
  "rotated",
  "revoked",
  "suspended",
  "untrusted-folder",
  "unknown",
];
export const RATE_WAIT_MAX_SEC = 60;
const NOT_FOUND = /Genre not found|Missing required parameter|Unknown/;

const out = (kind, action, retry, line, extra = {}) => ({ kind, action, retry, ...extra, line });
const ask = (kind, why, fix) =>
  out(
    kind,
    "ask-before-continuing",
    0,
    `[MCP] unavailable: pd-game-design-knowledge (${why}). Fix: ${fix}`,
    { fix },
  );
const internal = (kind, err, thing) =>
  out(
    kind,
    "retry-once-then-internal",
    1,
    `[MCP] unavailable: pd-game-design-knowledge (${err}). Proceeding with internal knowledge for ${thing}.`,
  );

function resultText(result) {
  const parts = Array.isArray(result?.content) ? result.content : [];
  return parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

function typedError(text) {
  try {
    const e = JSON.parse(text);
    return e && typeof e === "object" && typeof e.error === "string" ? e : null;
  } catch {
    return null;
  }
}

export function classifyGdkFailure({
  toolsPresent = true,
  status,
  result,
  httpStatus,
  thing = "this step",
} = {}) {
  if (toolsPresent === false) {
    const reason = typeof status?.reason === "string" ? status.reason : null;
    if (reason === "ok") {
      const fix = fixLine("untrusted-folder");
      return out(
        "reconnect",
        "ask-before-continuing",
        0,
        `[MCP] unavailable: pd-game-design-knowledge (tools not loaded). Fix: ${fix}`,
        {
          fix,
        },
      );
    }
    if (reason === "unreachable") return internal("transient", "unreachable", thing);
    if (!reason)
      return ask(
        "key",
        "key not checked",
        "Run: node .playdreams/scripts/pd-key.mjs status --json",
      );
    // KEY_REASONS, and any other pd-key reason (fixLine falls back to `unknown`'s line).
    return ask("key", reason, fixLine(reason));
  }
  if (Number.isInteger(httpStatus) && httpStatus >= 500)
    return internal("transient", `http-${httpStatus}`, thing);
  if (!result?.isError) return out("ok", "continue", 0, "");

  const text = resultText(result);
  const e = typedError(text);
  if (e) {
    if (e.error === "scope_forbidden")
      return ask("scope", "scope_forbidden", fixLine("scope-forbidden", { service: "pd-gdk" }));
    if (e.error === "quota_exhausted")
      return out(
        "quota",
        "ask-before-continuing",
        0,
        "[MCP] unavailable: pd-game-design-knowledge (daily quota reached).",
        {
          fix: fixLine("quota-exhausted"),
        },
      );
    if (e.error === "rate_limited") {
      const sec = Number(e.retryAfterSec);
      if (Number.isFinite(sec) && sec >= 0 && sec <= RATE_WAIT_MAX_SEC)
        return out(
          "rate",
          "wait-and-retry",
          1,
          `[MCP] pd-game-design-knowledge rate limited. Retrying once in ${sec} s.`,
          {
            waitSec: sec,
          },
        );
      return internal("transient", "rate_limited", thing);
    }
    if (e.error === "content_unavailable")
      return internal("transient", "content_unavailable", thing);
    return internal("unknown-error", "tool error", thing);
  }
  if (NOT_FOUND.test(text)) {
    const first = text.split(/\r?\n/)[0].trim().replace(/\.$/, "");
    return out(
      "not-found",
      "search-then-valid-id",
      0,
      `[MCP] pd-game-design-knowledge: ${first}. Run search_genres, then call with a returned genre_id.`,
    );
  }
  return internal("unknown-error", "tool error", thing);
}
