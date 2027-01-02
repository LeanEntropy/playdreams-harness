// THE ANSWER POINT of domain-routing detection (agents KB §9), plus the Stop surfacing line —
// one call in stop-dispatch.mjs. ADVISORY: it never blocks and never throws.
//
// A miss: the main session's final text classifies to exactly one domain (art|design|growth), the
// actor (main, or the adopted persona) is not that domain's owner, and the turn since the last user
// message holds no Task/Agent dispatch to the owner. Silent on an explicit override in the last user
// message, on a multi-domain answer, and when the transcript tail cannot be read (no proof of "no
// dispatch"). The transcript is read only when the text already classifies to one domain.
//
// Surfacing: the write and answer points count per session per domain (lib/domain-route.mjs); the
// Stop hook folds at most one line per session per domain into its systemMessage, and only when it
// can show one (no gate blocked, no stand-down) — otherwise the line waits for a later Stop.
import { resolveActor } from "./actor.mjs";
import { classifyDomain, OVERRIDE_RE } from "./domain-classifier.mjs";
import { DOMAIN_OWNER, recordRoute, sessionLines } from "./domain-route.mjs";
import { readTurn } from "./turn-tail.mjs";

const hookRoot = (payload) => process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();

/** The `domain-route` fields for a main-session answer that bypassed the owner, or null. */
export function checkAnswer(payload, { root = hookRoot(payload), track, turn } = {}) {
  try {
    let t = turn;
    const load = () => {
      t ??= readTurn(payload?.transcript_path);
      return t;
    };
    const last = payload?.last_assistant_message;
    const text = typeof last === "string" && last ? last : load().text;
    const c = classifyDomain(text);
    if (!c.domain) return null;
    const owner = DOMAIN_OWNER[c.domain];
    const { actor } = resolveActor(payload ?? {}, { root, track });
    if (actor === owner) return null;
    const tail = load();
    if (!tail.ok) return null;
    if ((tail.dispatches ?? []).includes(owner)) return null;
    if (OVERRIDE_RE.test(tail.userText ?? "")) return null;
    return { point: "answer", domain: c.domain, owner, actor };
  } catch {
    return null;
  }
}

/**
 * Stop: record an answer miss, then return the session's pending routing lines ("" when none, or
 * when `canShow` is false — they stay pending). Never throws.
 */
export function onStopRoute(payload, { root = hookRoot(payload), canShow = true, ...opts } = {}) {
  try {
    const session = String(payload?.session_id ?? "");
    const fields = checkAnswer(payload, { root, track: opts.track, turn: opts.turn });
    if (fields)
      recordRoute(fields, { root, session, ...(opts.append ? { append: opts.append } : {}) });
    if (!canShow) return "";
    return sessionLines(root, session, { commit: true }).join("\n");
  } catch {
    return "";
  }
}
