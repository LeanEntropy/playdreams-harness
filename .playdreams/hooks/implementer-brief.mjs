// PreToolUse(Task|Agent) core: hand an IMPLEMENTER dispatch its brief (plan 4.3; ON by default since
// plan 4.6 — env HARNESS_IMPLEMENTER_BRIEF=0 or config `implementerBrief.enabled: false` is the
// emergency off switch, scripts/lib/implementer-brief.mjs). NEVER blocks and NEVER rewrites the tool
// input: the brief rides the dispatch's pending entry (dispatch-tool-checks.mjs collects
// `subagentContext`, memory-replay-start.mjs recordPending stores it) and reaches the subagent as its
// SubagentStart `additionalContext` — an `updatedInput` rewrite tripped Claude Code's auto-mode
// classifier before.
//
// WHO GETS WHAT (whole lines outside any fence, upper case, like AUTHORED-BY: and HANDBACK:):
//   ROLE: impl           -> the implementer brief (+ the engine's standards digest), unless the
//                           dispatch is review-shaped (reviewers carry ROLE: impl too)
//   BRIEF: implementer   -> the same, explicitly (still honoured; the 4.5 bench's brief arm uses it)
//   BRIEF: reviewer      -> the reviewer brief (diff + feature contract, never the author's conclusion)
//   subagent_type pd-implementer | pd-reviewer -> nothing: the agent file carries the fixed rules
//   BRIEF: none          -> nothing (per-dispatch opt-out; wins over every other marker)
//
// A REVIEW DISPATCH NEVER GETS THE IMPLEMENTER BRIEF: a prompt with an `AUTHORED-BY:` line, or a
// dispatch labelled as a review (model-routing-gate isReviewDispatch), gets nothing — plus an
// advisory when it asked with `BRIEF: implementer`. Both kinds at once: nothing (ambiguous). A prompt
// that already carries the brief's open sentinel (pasted CLI output, the Codex path) gets nothing.
import { isImplRole, wholeLineMatches } from "../scripts/lib/dispatch-class.mjs";
import {
  BRIEF_KINDS,
  briefFlagOn,
  briefOpen,
  buildBrief,
  WORKER_AGENTS,
} from "../scripts/lib/implementer-brief.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { isReviewShaped } from "./model-routing-gate.mjs";

const MARKER_RE = /^[ \t]*BRIEF:[ \t]*([a-z]+)[ \t]*$/;
const OPT_OUT = "none";

/** The distinct brief kinds (plus `none`) a prompt's whole-line markers name; unknown ones ignored. */
export function markedKinds(prompt) {
  if (typeof prompt !== "string" || !prompt.includes("BRIEF:")) return new Set();
  const kinds = wholeLineMatches(prompt, MARKER_RE).map((m) => m[1]);
  return new Set(kinds.filter((k) => k === OPT_OUT || BRIEF_KINDS.includes(k)));
}

// A review dispatch, by its declaration lines or its label — the ONE shared predicate.
export { isImplRole, isReviewShaped };

/** -> { block: false, subagentContext?, brief?, warn?, reason? }. Never throws. */
export function decide(payload, { env = process.env, root = HARNESS_ROOT } = {}) {
  try {
    if (!isDispatchTool(payload?.tool_name)) return { block: false };
    const ti = payload?.tool_input ?? {};
    if (WORKER_AGENTS.has(ti.subagent_type)) return { block: false }; // its agent file has the rules
    const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
    const kinds = markedKinds(prompt);
    if (kinds.has(OPT_OUT)) return { block: false };
    const implicit = !kinds.size;
    if (implicit && (!isImplRole(prompt) || isReviewShaped(ti))) return { block: false };
    if (!briefFlagOn({ env, root })) return { block: false };
    if (kinds.size > 1)
      return {
        block: false,
        warn: true,
        reason:
          "[implementer-brief] this dispatch declares both BRIEF: implementer and BRIEF: reviewer; no brief was queued. Keep one.",
      };
    const kind = implicit ? "implementer" : [...kinds][0];
    if (kind === "implementer" && isReviewShaped(ti))
      return {
        block: false,
        warn: true,
        reason:
          "[implementer-brief] a review dispatch never gets the implementer brief; none was queued. Use BRIEF: reviewer.",
      };
    if (prompt.includes(briefOpen(kind))) return { block: false };
    const text = buildBrief(kind, { root });
    return text ? { block: false, subagentContext: text, brief: kind } : { block: false };
  } catch {
    return { block: false };
  }
}
