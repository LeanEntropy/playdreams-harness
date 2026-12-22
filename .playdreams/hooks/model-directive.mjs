// PreToolUse(Task|Agent) core: hand a sonnet/haiku/fable dispatch its model's prompt directive
// (Task 8). Each model gets the guidance its vendor documents, as data in the router's profiles and
// delivered by code, not pasted by the orchestrator (Non-negotiable #8).
//
// NEVER blocks and NEVER rewrites the tool input. Like implementer-brief.mjs, it returns
// `{ subagentContext }`; dispatch-tool-checks.mjs collects it into the dispatch's pending entry and
// memory-replay-start.mjs delivers it as the subagent's SubagentStart `additionalContext`.
//
// WHO GETS WHAT. `tool_input.model` resolves through the router's promptDirectiveFor (a tier alias via
// PROMPT_MODELS, or a concrete model id). Nothing is added for:
//   - an opus-tier model: concise-directive-gate.mjs owns opus (advisory + paste), unchanged;
//   - an omitted model (the inherited parent model is undecidable) or one with no profile;
//   - a whole `BRIEF: none` line (the per-dispatch opt-out, shared with the implementer brief);
//   - sonnet/haiku with a whole `ROLE: impl` line: the implementer brief already scopes that work,
//     and the keep-working snippet overlaps it. Fable keeps its stand-alone-report directive there;
//   - a prompt that already carries the directive (pasted);
//   - a payload with no session_id (no pending entry can carry it).
//
// Namespace import + feature detection, as in concise-directive-gate.mjs: a project's older
// (project-owned) router lacking these exports disables this core instead of crashing the dispatcher.
import * as router from "../scripts/model-router.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { isImplRole, markedKinds } from "./implementer-brief.mjs";

const IMPL_SCOPED_TIERS = new Set(["sonnet", "haiku"]);

function routerApi() {
  const { promptDirectiveFor, profileFor, PROMPT_MODELS } = router;
  if (typeof promptDirectiveFor !== "function" || typeof profileFor !== "function") return null;
  return { promptDirectiveFor, profileFor, PROMPT_MODELS: PROMPT_MODELS ?? {} };
}

// The profile tier behind a tier alias or a concrete id, or null.
function tierOf(model, api) {
  const id = Object.hasOwn(api.PROMPT_MODELS, model) ? api.PROMPT_MODELS[model] : model;
  return api.profileFor(id)?.tier ?? null;
}

/** -> { block: false, subagentContext? }. Never throws. `api` is injectable for the stale-router case. */
export function decide(payload, api = routerApi()) {
  try {
    if (!api || !isDispatchTool(payload?.tool_name)) return { block: false };
    // No session_id: nothing can be queued for SubagentStart, and the directive is advisory, so
    // stay silent rather than trip the pending entry's "contract NOT queued" warning.
    if (!payload?.session_id) return { block: false };
    const ti = payload?.tool_input ?? {};
    const model = typeof ti.model === "string" ? ti.model.trim() : "";
    if (!model) return { block: false };
    const text = api.promptDirectiveFor(model);
    if (!text) return { block: false };
    const tier = tierOf(model, api);
    if (tier === "opus") return { block: false };
    const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
    if (markedKinds(prompt).has("none")) return { block: false };
    if (IMPL_SCOPED_TIERS.has(tier) && isImplRole(prompt)) return { block: false };
    if (prompt.includes(text)) return { block: false };
    return { block: false, subagentContext: text };
  } catch {
    return { block: false };
  }
}
