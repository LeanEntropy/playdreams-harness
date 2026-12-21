// PreToolUse(Task) core: an opus-tier dispatch must carry the router's concise directive.
//
// The tier "opus" runs a model whose profile (model-router.mjs MODEL_PROFILES) owns a concise
// response-structure directive. Asking the orchestrator to remember to paste it is prose; this is the
// code (Non-negotiable #8). The harness's PreToolUse contract is allow/deny only, and rewriting the
// Task input is not an option (the dispatcher ignores `updatedInput`), so the enforcement is DENY and
// NAME THE COMMAND: the reason carries the exact `model-router.mjs concise <model>` call to paste.
//
// WHICH DISPATCHES. `tool_input.model` is resolved through the router's TIER_MODELS map (a tier
// alias -> the concrete model it currently runs), or read as a concrete model id; if that model has
// a profile with a directive, the dispatch is gated. sonnet/haiku/fable have no bound profile, so
// they are never gated. An id the router does not know (`inherit`, an external reviewer) passes.
//
// OMITTED MODEL. The subagent inherits the PARENT's model, and a Task payload does not say what that
// is — undecidable, so never a deny (a false block on a sonnet-parent session is worse than a miss).
// But not silent either: a missing directive there is UNVERIFIABLE and warns through the
// dispatcher's advisory channel, naming the same fix. The directive present -> silent.
//
// THE MARKER. The directive's FIRST LINE (CONCISE_MARKER), as a whole line of the PROMPT, outside
// any ``` / ~~~ fence — the same deliberate-token discipline as model-routing-gate's AUTHORED-BY.
// Quoted mid-sentence, backticked, or fenced, it counts for nothing, so a dispatch ABOUT this gate
// cannot satisfy it by accident; the pasted CLI output always satisfies it.
//
// NO MASKING. The dispatcher is first-block-wins. This gate denies only an opus-bound model, and
// opus is the top rank, so the reviewer floor can never deny the same payload: the deny sets are
// disjoint and gate order cannot hide one denial behind the other (tested).
//
// Pure: no filesystem. Namespace import + feature detection, as in model-routing-gate.mjs: a
// project's older router copy lacking these exports disables the gate instead of crashing the
// dispatcher. Anything that throws -> allow.
import * as router from "../scripts/model-router.mjs";
import { absent, unverifiable, verdict } from "../scripts/verdict.mjs";
import { isDispatchTool } from "./hook-io.mjs";

function routerApi() {
  const { currentModelFor, conciseDirective } = router;
  if (typeof currentModelFor !== "function" || typeof conciseDirective !== "function") return null;
  return { currentModelFor, conciseDirective };
}

const FENCE_RE = /^[ \t]*(?:```|~~~)/;

// True when `marker` is a whole line of `text` (surrounding whitespace aside) outside any fence.
export function hasDirective(text, marker) {
  if (typeof text !== "string" || typeof marker !== "string" || !text.includes(marker))
    return false;
  let fenced = false;
  for (const raw of text.split("\n")) {
    if (FENCE_RE.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && raw.trim() === marker) return true;
  }
  return false;
}

function fix(model) {
  return [
    `  Fix: run  node .playdreams/scripts/model-router.mjs concise ${model}`,
    "  and paste its output into the prompt verbatim; its first line must stand alone on its own line,",
    "  outside any code fence. Quoting it inline or in a fence does not count.",
  ];
}

export function reason(model, tier) {
  return [
    `BLOCKED (concise-directive): this dispatch names model "${tier}", which runs ${model}, but its prompt lacks the router's concise directive.`,
    ...fix(model),
  ].join("\n");
}

export function inheritNote(model) {
  return [
    `UNVERIFIABLE (concise-directive): no model: given, so the subagent inherits the parent model (currently ${model} for the opus tier) and the prompt lacks its concise directive.`,
    ...fix(model),
    "  Proceeding: an omitted model is not blocked. Pass model: explicitly to have the rule enforced.",
  ].join("\n");
}

/**
 * The rule as a VERDICT (verdict.mjs), so its states stay distinct:
 *   pass          the dispatch's model has a directive and the prompt carries its marker
 *   fail          a NAMED model has a directive and the prompt lacks it           -> deny
 *   unverifiable  model omitted (inherits the parent) and the prompt lacks it     -> warn
 *   absent        no subject: not a Task, no router API, or a model with no directive
 */
export function conciseVerdict(payload, api = routerApi()) {
  const na = (why) => absent(why, { of: 0, unit: "opus-bound dispatch(es)" });
  if (!isDispatchTool(payload?.tool_name)) return na("not a Task/Agent dispatch");
  if (!api) return na("the installed router exposes no tier-model API");
  const ti = payload.tool_input ?? {};
  const named = typeof ti.model === "string" ? ti.model.trim() : "";
  const model = named ? (api.currentModelFor(named) ?? named) : api.currentModelFor("opus");
  const directive = model ? api.conciseDirective(model) : null;
  if (!directive) return na(`model "${named || "(inherit)"}" carries no concise directive`);
  const unit = "opus-bound dispatch(es) checked for the concise directive";
  if (hasDirective(typeof ti.prompt === "string" ? ti.prompt : "", directive.split("\n")[0]))
    return verdict({ status: "pass", checked: 1, of: 1, unit });
  if (!named) return unverifiable(inheritNote(model), { of: 1, unit });
  return verdict({ status: "fail", checked: 1, of: 1, unit, reason: reason(model, named) });
}

// `api` is injectable so the stale-router degradation is testable; production uses the default.
export function decide(payload, api = routerApi()) {
  try {
    const v = conciseVerdict(payload, api);
    if (v.status === "fail") return { block: true, reason: v.reason, verdict: v };
    if (v.status === "unverifiable")
      return { block: false, warn: true, reason: v.reason, verdict: v };
    return { block: false, verdict: v };
  } catch {
    return { block: false }; // a routing gate must never be the reason a dispatch cannot happen
  }
}
