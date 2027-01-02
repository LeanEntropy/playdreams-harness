// PreToolUse(Task) core: THE REVIEWER FLOOR, enforced in code instead of prose.
//
// Doctrine spends ~8 paragraphs telling the orchestrator to resolve every dispatch's model through
// model-router.mjs; one project measured 19 violations against it. Non-negotiable #8 says a rule
// with a decidable answer belongs in a hook. This is that hook — for the ONE part of the routing
// rule that is genuinely decidable from a Task payload.
//
// WHAT IS NOT DECIDABLE. A Task payload carries `subagent_type`, `model`, `description`, `prompt`
// and NOTHING that names a router task type. "This is an `implement` dispatch" cannot be recovered
// from free text, and guessing it from prompt keywords would false-block legitimate work — far
// worse than missing a violation. So the `implement` → opus and `research` → sonnet rules stay
// prose; only the floor is gated here.
//
// WHAT IS. The reviewer floor needs exactly two facts, both of which a dispatch can state
// unambiguously: the AUTHOR'S TIER and the REVIEWER'S TIER. The reviewer's tier is `tool_input.model`
// verbatim. The author's tier is read from a DELIBERATE declaration: the line
//
//     AUTHORED-BY: opus
//
// alone on its own line of the dispatch text, outside any fenced code block. A declaration is a
// machine token, not a guess: no declaration, no gate.
//
// WHY A LINE, AND WHY NOT `authoredBy`. This first read `authoredBy <tier>` as a SUBSTRING of the
// whole prompt — the router's own CLI vocabulary. But the doctrine's § Model routing literally
// contains `model-router.mjs review --authoredBy opus`, so a review dispatch that QUOTED the
// doctrine (reviewing the routing docs themselves) while legitimately running sonnet over
// sonnet-authored text was DENIED, and the documented escape was to edit the source material.
// A false block on real work is worse than a missed violation. The line form fixes it structurally:
// prose cannot satisfy it by accident, because a declaration must be the ENTIRE line — an example
// mid-sentence, an inline-backticked `AUTHORED-BY: <tier>`, and anything inside a ``` fence all
// declare nothing. `AUTHORED-BY` (upper case, hyphenated) is deliberately NOT the router's flag
// spelling, so quoting the CLI can never produce one. Docs write it with the `<tier>` placeholder;
// only a dispatch writes it with a real tier.
//
// PRECISION OVER RECALL, everywhere. Every ambiguity resolves to ALLOW:
//   - not a Task call, or no `model:` (inherit) ................................ allow
//   - `model:` is not a router tier alias (a full model id, "inherit", junk) ... allow
//   - no `AUTHORED-BY:` line in prompt/description ............................. allow
//   - the token appears mid-sentence, backticked, or inside a code fence ....... allow
//   - the declared value is not a known tier (`AUTHORED-BY: <tier>`) ........... allow
//   - TWO DIFFERENT tiers declared (a doc quoting several examples) ............ allow
//   - no review intent (label, `BRIEF: reviewer` line or `AUTHORED-BY:` line) .. allow
//   - anything throws ......................................................... allow
// Review intent is deliberately NOT read from the prompt body's prose: a harness-dev dispatch ABOUT
// the reviewer floor mentions "review" a hundred times, and reading it there would turn every such
// dispatch into a candidate. `description` and `subagent_type` say what the dispatch IS, and so do
// the two deliberate whole lines `AUTHORED-BY: <tier>` and `BRIEF: reviewer`. ONE predicate,
// isReviewShaped, decides it for this gate, the implementer brief and feature-dispatch-gate (whose
// ENFORCEMENT keys on the declared half only, isDeclaredReview — review fixes #7 and #9).
//
// The deny names the router-resolved tier so the orchestrator can re-dispatch without looking
// anything up, and names the one-line escape for the false-positive case (drop the declaration).
//
// NAMESPACE import + feature detection, never a named import: a project that edited model-router.mjs
// beyond its table keeps its file, so an updated harness can land beside an older copy.
// A named import of an export that copy lacks is a load-time SyntaxError that takes the whole
// PreToolUse dispatcher down — and a crashed dispatcher gates NOTHING. Where the router predates the
// reviewer floor, this gate simply does not exist: it could not name a correct tier anyway.
import {
  declaredAuthorTier,
  dispatchClass,
  isKnownModel,
  isReviewDispatch,
  isTier,
  projectRouting,
  routerApi,
} from "../scripts/lib/dispatch-class.mjs";
import * as profiles from "../scripts/lib/model-profiles.mjs";
import { notCheckedNote, RANK_NOT_CHECKED, rankIn } from "../scripts/lib/routing-config.mjs";
import { absent, unverifiable, verdict } from "../scripts/verdict.mjs";
import { isDispatchTool } from "./hook-io.mjs";

export {
  declaredAuthorTier,
  isDeclaredReview,
  isReviewDispatch,
  isTier,
  wholeLineMatches,
} from "../scripts/lib/dispatch-class.mjs";

/** THE shared review predicate: declared, or labelled a review by description/subagent_type. */
export function isReviewShaped(toolInput, routing = undefined) {
  return dispatchClass(toolInput, routing) === "review" || isReviewDispatch(toolInput);
}

// The router tier a reviewer model ranks as: a tier alias as-is, or the FAMILY of a full id of a known
// family (claude-opus-5-6 -> opus, via lib/model-profiles.mjs). Null for anything else (an unknown
// family, inherit, junk) — those still cannot be floor-checked.
function reviewerTier(model, api) {
  if (isTier(model, api)) return model;
  const family = typeof profiles.familyOf === "function" ? profiles.familyOf(model) : null;
  return family && isTier(family, api) ? family : null;
}

/**
 * The floor itself, for a caller that ADMITS a review (feature-dispatch-gate): -> { ok, reason }.
 * A full id of a KNOWN family ranks as that family (owner decision 2026-12-22, superseding the
 * tier-names-only rule of 95e2987f): it passes when the family meets the floor and is denied when the
 * family is below the author. An unknown-family string, no router API, or a tier below the author:
 * not ok — a model string the router cannot place proves nothing.
 * THE ONE EXCEPTION is a name the project's own `routing` setting uses: with no known rank on either
 * side the review goes ahead as { ok: true, rankChecked: false }, with a reason to show and record.
 */
export function floorCheck(model, authoredBy, api = routerApi(), routing = projectRouting()) {
  if (!api) return { ok: false, reason: "the installed router exposes no floor API" };
  if (!isKnownModel(authoredBy, api, routing))
    return { ok: false, reason: `AUTHORED-BY: ${authoredBy} is not a router tier` };
  const rank = (m) => rankIn(m, { ranks: api.TIER_RANK, rankOf: api.rankOf, routing });
  const tier = reviewerTier(model, api);
  const placed = tier !== null || isKnownModel(model, api, routing);
  if (placed && (rank(tier ?? model) === null || rank(authoredBy) === null))
    return { ok: true, rankChecked: false, reason: notCheckedNote(model, authoredBy) };
  const correct = correctTier(authoredBy, api, rank);
  if (!tier)
    return {
      ok: false,
      reason: `model "${model ?? ""}" is not a router tier, so the floor cannot be checked — pass model: "${correct}"`,
    };
  if (rank(tier) >= rank(authoredBy)) return { ok: true, rankChecked: true, reason: null };
  return { ok: false, reason: reason({ authoredBy, model, correct }) };
}

/**
 * The floor for a child start, as this project's program gives it. On Codex the translator
 * (codex-hook.mjs) says what is known of the child's model: `rank` "same" (the session's own, which also
 * wrote the work), "unknown", or the tier of its family. Codex's calls have no `rank`.
 */
export function floorOf(ti, authoredBy, api = routerApi(), routing = projectRouting()) {
  const model = typeof ti?.model === "string" ? ti.model.trim() : "";
  const rank = ti?.rank;
  if (!rank) return floorCheck(model, authoredBy, api, routing);
  if (rank === "same") return { ok: true, rankChecked: true, reason: null };
  if (rank === "unknown")
    return {
      ok: true,
      rankChecked: false,
      reason: `${RANK_NOT_CHECKED}: "${model}" is a model of no known family`,
    };
  const floor = floorCheck(rank, authoredBy, api, routing);
  if (floor.ok) return floor;
  const reason =
    `BLOCKED (model-routing): the reviewer's model ${model} (${rank}) is weaker than the author's (${authoredBy}). ` +
    "Start the reviewer without naming a model: it then has this session's own.";
  return { ...floor, reason };
}

// The tier to name in a refusal. A full id that only the setting names is asked about as the tier of
// its rank; an author with no rank gets the strongest tier.
function correctTier(authoredBy, api, rank) {
  const tier = isTier(authoredBy, api)
    ? authoredBy
    : Object.keys(api.TIER_RANK).find((t) => api.TIER_RANK[t] === rank(authoredBy));
  return api.modelFor("review", { authoredBy: tier ?? "opus", routing: {} });
}

export function reason({ authoredBy, model, correct }) {
  return [
    `BLOCKED (model-routing): reviewer floor — this review dispatch declares AUTHORED-BY: ${authoredBy} but names model "${model}".`,
    "  A reviewer is NEVER weaker than the model that authored the work (haiku < sonnet < opus = fable; opus and fable are peers).",
    `  Correct tier: ${correct}  —  node .playdreams/scripts/model-router.mjs review --authoredBy ${authoredBy}`,
    `  Fix: re-dispatch with model: "${correct}".`,
    "  If this is NOT a review dispatch, remove the `AUTHORED-BY: <tier>` line from the prompt and re-send.",
  ].join("\n");
}

// THE UNDECLARED CASE, WHICH USED TO BE INDISTINGUISHABLE FROM AN ENFORCED PASS.
//
// Doctrine says the reviewer floor is "hook-enforced, not remembered". It was enforced only when a
// dispatch VOLUNTEERED `AUTHORED-BY:`, and silence — the default — returned the same `{block:false}`
// as a dispatch that declared and cleared the floor. A review dispatch that never declared read, on
// every surface, exactly like one the floor had checked.
//
// The remedy is NOT to block on silence. This file's header argues at length that a false block on
// real work is worse than a missed violation, and blocking every undeclared review dispatch is the
// "passing-vacuously becomes failing-always" trade that gets a gate switched off. The remedy is that
// the third state stops being silent: an undeclared review dispatch is UNVERIFIABLE, it proceeds,
// and it says so through the dispatcher's non-blocking advisory channel (`warn`). See verdict.mjs —
// an absent input is unverifiable, never a pass.
export function undeclaredNote(model) {
  return [
    `UNVERIFIABLE (model-routing): this dispatch labels itself a review and names model "${model}", but declares no author tier — the reviewer floor was NOT checked.`,
    "  The floor is decidable only from a declaration. Add the line `AUTHORED-BY: <tier>` (upper case, alone on its own line, outside any code fence)",
    "  to the review prompt and re-send, and the gate compares it against `model:` for real.",
    "  Proceeding: an undeclared dispatch is not blocked. This note exists so 'not checked' stops looking like 'checked and clean'.",
  ].join("\n");
}

/**
 * The floor as a VERDICT rather than a boolean, so the states stay distinguishable:
 *   pass          a declaration existed and the reviewer tier cleared it
 *   fail          a declaration existed and the reviewer tier is below it
 *   unverifiable  this IS a review dispatch with a comparable model, and nothing was declared; or
 *                 one side is a model only the project's `routing` setting names (rank not checked)
 *   absent        nothing here to decide (not a Task, no tier, not a review, no router)
 * `absent` is the honest code for "the floor has no subject in this payload": it is not a state the
 * gate could have decided and failed to, and collapsing it into `unverifiable` would flood every
 * non-review Task with a note about a rule that does not apply to it.
 */
export function floorVerdict(payload, api = routerApi(), routing = projectRouting()) {
  const na = (why) => absent(why, { of: 0, unit: "review dispatch(es)" });
  if (!isDispatchTool(payload?.tool_name)) return na("not a Task/Agent dispatch");
  if (!api) return na("the installed router exposes no floor API — see this file's header");
  const ti = payload.tool_input ?? {};
  const model = typeof ti.model === "string" ? ti.model.trim() : "";
  // inherit / a full model id / absent -> there is no reviewer tier to compare.
  if (!ti.rank && !isKnownModel(model, api, routing))
    return na(`model "${model || "(absent)"}" is not a router tier alias`);
  if (!isReviewShaped(ti, routing))
    return na("the dispatch does not label or declare itself a review");
  const authoredBy = declaredAuthorTier(
    `${ti.prompt ?? ""}\n${ti.description ?? ""}`,
    api,
    routing,
  );
  if (!authoredBy)
    return unverifiable(undeclaredNote(model), {
      of: 1,
      unit: "review dispatch(es) with a declared author tier",
    });
  const floor = floorOf(ti, authoredBy, api, routing);
  if (floor.ok && !floor.rankChecked)
    return unverifiable(`UNVERIFIABLE (model-routing): ${floor.reason}`, {
      of: 1,
      unit: "review dispatch(es) with a known rank on both sides",
    });
  if (floor.ok)
    return verdict({
      status: "pass",
      checked: 1,
      of: 1,
      unit: "review dispatch(es) floor-checked",
      detail: `AUTHORED-BY: ${authoredBy} vs model "${model}"`,
    });
  return verdict({
    status: "fail",
    checked: 1,
    of: 1,
    unit: "review dispatch(es) floor-checked",
    reason: floor.reason,
  });
}

// `api` is injectable so the stale-router degradation is testable; production always uses the default.
export function decide(payload, api = routerApi(), routing = undefined) {
  try {
    const v = floorVerdict(payload, api, routing);
    if (v.status === "fail") return { block: true, reason: v.reason, verdict: v };
    // An undeclared review dispatch PROCEEDS, and is visible: the dispatcher prints `warn` notes on
    // allow. `absent` — the floor has no subject here — stays silent, as it always did.
    if (v.status === "unverifiable")
      return { block: false, warn: true, reason: v.reason, verdict: v };
    return { block: false, verdict: v };
  } catch {
    return { block: false }; // a routing gate must never be the reason a dispatch cannot happen
  }
}
