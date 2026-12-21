// PreToolUse(Task|Agent) core: one Art Studio listener at a time. A dispatch whose prompt carries a
// whole `STUDIO-LISTENER` line (outside any fence, the AUTHORED-BY discipline) is DENIED while the
// studio already has a live listener — a background Jen listener whose heartbeat is fresh, or a
// launcher session (channel push) that owns the chat (lib/studio-listener.mjs). The reason names it.
// No marker: not this gate's dispatch. Status unreadable: FAIL OPEN with an advisory saying so.
import { LISTENER_MARKER, listenerStatus } from "../scripts/lib/studio-listener.mjs";
import { unverifiable } from "../scripts/verdict.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { wholeLineMatches } from "./model-routing-gate.mjs";

const MARKER_RE = new RegExp(`^${LISTENER_MARKER}[ \\t]*$`);

export const isListenerSpawn = (ti) => wholeLineMatches(ti?.prompt, MARKER_RE).length > 0;

/** decide(payload, { root, status }) → { block, reason? } | { block: false, warn, reason }. */
export function decide(payload, { root, status = listenerStatus } = {}) {
  if (!isDispatchTool(payload?.tool_name) || !isListenerSpawn(payload?.tool_input))
    return { block: false };
  let s;
  try {
    s = status(root ?? (process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd()));
  } catch {
    s = null;
  }
  if (!s || typeof s.listener !== "string") {
    // An unreadable status is the third state, never a pass and never a deny: allow and say so.
    const v = unverifiable("the listener status could not be read");
    return {
      block: false,
      warn: true,
      verdict: v.status,
      reason: `studio-listener-gate: ${v.reason}; allowing this STUDIO-LISTENER spawn (fail open)`,
    };
  }
  if (s.listener !== "alive") return { block: false };
  const who =
    s.kind === "launcher"
      ? "a launcher session (studio-launch.mjs, channel push) owns the studio chat"
      : `Jen listener ${s.id} is live (${s.state ?? "waiting"}, pid ${s.pid})`;
  return {
    block: true,
    reason: `BLOCKED (studio-listener): ${who}. One listener per studio: do not spawn another. Check with: node .playdreams/scripts/studio-listener.mjs status`,
  };
}
